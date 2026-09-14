/**
 * MCP Streamable HTTP transport (zero-dependency, global `fetch`).
 *
 * Spec (research/03 §4.1; streamable-http binding 2025-06-18 / 2025-11-25 / 2026-07-28):
 *  - every client message is its own POST with `Accept: application/json, text/event-stream`;
 *    notifications get `202 Accepted`; requests get either a JSON body or an SSE stream
 *    carrying request-related notifications and then the response.
 *  - legacy (≤2025-11-25): the server may mint `Mcp-Session-Id` on the initialize
 *    response; the client echoes it and sends DELETE on close; 404 → session expired.
 *    `MCP-Protocol-Version` header on requests after initialization.
 *  - modern (2026-07-28): no sessions; `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`
 *    (and `Mcp-Param-*` from `x-mcp-header`) headers on every POST; closing the SSE
 *    stream is the cancellation signal. These headers are computed by the client.
 *
 * Not implemented: the legacy standalone GET SSE stream and the modern
 * `subscriptions/listen` stream (so HTTP `list_changed` notifications only arrive if
 * the server sends them on a request's SSE stream), SSE resumption (`Last-Event-ID`),
 * the deprecated 2024-11-05 HTTP+SSE transport, and OAuth (pass `headers` with a token).
 */
import { isJsonRpcMessage, McpTransportError, type JsonRpcErrorObject, type JsonRpcMessage, type McpTransport, type TransportSendOptions } from './jsonrpc.ts';

export interface HttpServerParams {
  url: string;
  /** Static headers, e.g. `{ Authorization: 'Bearer …' }`. */
  headers?: Record<string, string>;
  fetch?: typeof fetch;
}

/** Incremental SSE parser: calls `onEvent` for each dispatched event; returning true stops reading (stream cancelled). */
export async function readSse(body: ReadableStream<Uint8Array>, onEvent: (data: string, event?: string) => boolean | void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let data: string[] = [];
  let event: string | undefined;
  let stop = false;
  const dispatch = () => {
    if (data.length && !stop && onEvent(data.join('\n'), event) === true) stop = true;
    data = [];
    event = undefined;
  };
  const processLines = (final: boolean) => {
    while (true) {
      const idx = buf.search(/\r\n|\r|\n/);
      if (idx < 0) break;
      if (!final && buf[idx] === '\r' && idx === buf.length - 1) break; // maybe CRLF split across chunks
      const nl = buf[idx] === '\r' && buf[idx + 1] === '\n' ? 2 : 1;
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + nl);
      if (line === '') dispatch();
      else if (line.startsWith(':')) continue;
      else {
        const c = line.indexOf(':');
        const field = c < 0 ? line : line.slice(0, c);
        let value = c < 0 ? '' : line.slice(c + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'data') data.push(value);
        else if (field === 'event') event = value;
      }
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      processLines(false);
      if (stop) {
        await reader.cancel().catch(() => {});
        return;
      }
    }
    buf += decoder.decode();
    processLines(true);
    if (buf) {
      buf += '\n';
      processLines(true);
    }
    dispatch();
  } finally {
    reader.releaseLock();
  }
}

function parseRpcError(body: string): JsonRpcErrorObject | undefined {
  try {
    const j = JSON.parse(body);
    const e = Array.isArray(j) ? j[0]?.error : j?.error;
    if (e && typeof e.code === 'number') return { code: e.code, message: String(e.message ?? ''), data: e.data };
  } catch {
    /* not JSON */
  }
  return undefined;
}

export class StreamableHttpTransport implements McpTransport {
  readonly kind = 'http' as const;
  readonly requestScoped = true;
  onmessage?: (message: JsonRpcMessage) => void;
  onclose?: (error?: Error) => void;
  /** Legacy session id minted by the server (never sent in modern mode). */
  sessionId?: string;
  /** When false, Mcp-Session-Id is neither captured nor sent (modern era). */
  useSessions = true;
  private params: HttpServerParams;
  private fetchImpl: typeof fetch;
  private controllers = new Set<AbortController>();
  private closed = false;

  constructor(params: HttpServerParams) {
    this.params = params;
    this.fetchImpl = params.fetch ?? fetch;
  }

  async start(): Promise<void> {
    new URL(this.params.url); // validate early
  }

  async send(message: JsonRpcMessage, opts: TransportSendOptions = {}): Promise<void> {
    if (this.closed) throw new McpTransportError('transport closed');
    const ac = new AbortController();
    this.controllers.add(ac);
    const onAbort = () => ac.abort(opts.signal?.reason);
    if (opts.signal?.aborted) ac.abort(opts.signal.reason);
    else opts.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...this.params.headers,
        ...opts.headers,
      };
      if (this.useSessions && this.sessionId) headers['mcp-session-id'] = this.sessionId;
      let res: Response;
      try {
        res = await this.fetchImpl(this.params.url, { method: 'POST', headers, body: JSON.stringify(message), signal: ac.signal });
      } catch (e) {
        if (ac.signal.aborted) throw ac.signal.reason ?? e;
        throw new McpTransportError(`HTTP request to ${this.params.url} failed: ${(e as Error).message}`);
      }
      const sid = res.headers.get('mcp-session-id');
      if (sid && this.useSessions) this.sessionId = sid;
      if (res.status === 202 || res.status === 204) {
        await res.body?.cancel().catch(() => {});
        return;
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new McpTransportError(`HTTP ${res.status} from MCP server${body ? `: ${body.slice(0, 300)}` : ''}`, { status: res.status, body, rpcError: parseRpcError(body) });
      }
      const ct = (res.headers.get('content-type') ?? '').toLowerCase();
      const requestId = 'id' in message && 'method' in message ? message.id : undefined;
      const deliver = (raw: string): boolean => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          return false;
        }
        let answered = false;
        for (const m of Array.isArray(parsed) ? parsed : [parsed]) {
          if (!isJsonRpcMessage(m)) continue;
          this.onmessage?.(m);
          if (requestId !== undefined && 'id' in m && m.id === requestId && !('method' in m)) answered = true;
        }
        return answered; // the response ends this request's stream
      };
      if (ct.includes('text/event-stream')) {
        if (!res.body) return;
        try {
          await readSse(res.body, (data) => deliver(data));
        } catch (e) {
          if (ac.signal.aborted) throw ac.signal.reason ?? e;
          throw new McpTransportError(`SSE stream from MCP server broke: ${(e as Error).message}`);
        }
      } else {
        const text = await res.text();
        if (text.trim()) deliver(text);
      }
    } finally {
      opts.signal?.removeEventListener('abort', onAbort);
      this.controllers.delete(ac);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const c of this.controllers) c.abort(new Error('transport closed'));
    if (this.useSessions && this.sessionId) {
      const headers: Record<string, string> = { ...this.params.headers, 'mcp-session-id': this.sessionId };
      await this.fetchImpl(this.params.url, { method: 'DELETE', headers, signal: AbortSignal.timeout(2_000) })
        .then((r) => r.body?.cancel())
        .catch(() => {});
    }
    this.onclose?.();
  }
}
