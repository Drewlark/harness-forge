/**
 * Zero-dependency MCP client supporting legacy (2024-11-05 … 2025-11-25, `initialize`
 * handshake) and modern (2026-07-28, stateless per-request `_meta`) servers side by side.
 *
 * Era negotiation (research/03 §4.1 + spec "Versioning: Backward Compatibility"):
 *  - protocol 'auto' (default): probe with `server/discover` carrying modern `_meta`.
 *    A DiscoverResult → modern. A recognized modern error (-32020/-32021/-32022) →
 *    modern (retry with a mutually supported version from `data.supported`). Any other
 *    error, HTTP 4xx without a modern error body, a probe timeout, or the stdio process
 *    dying → legacy: (restart and) run `initialize` + `notifications/initialized`.
 *  - 'legacy' skips the probe; 'modern' requires a modern server.
 *
 * Lifecycle & features: tools/list with pagination (cached; invalidated by
 * `notifications/tools/list_changed`), tools/call (isError, structuredContent,
 * MRTR `resultType: "input_required"` via `onInputRequired`), `notifications/progress`,
 * timeouts and abort → `notifications/cancelled` (stdio, legacy HTTP) or closing the
 * request stream (modern HTTP), legacy server→client requests (ping, roots/list,
 * custom handler), legacy HTTP session expiry (404 → re-initialize once), stdio restart
 * after unexpected exit (bounded), `Mcp-Method`/`Mcp-Name`/`Mcp-Param-*` headers with
 * the base64 sentinel encoding and `x-mcp-header` validation for modern HTTP.
 *
 * Gaps (documented, not silently faked): `subscriptions/listen`, resources/prompts
 * helpers (use `request()`), the Tasks extension, sampling, OAuth discovery, and
 * `CacheableResult` ttl handling.
 */
import { McpError, McpTimeoutError, McpTransportError, MODERN_ERROR_CODES, RpcErrorCode, isNotification, isRequest, isResponse, type JsonRpcMessage, type JsonRpcNotification, type JsonRpcRequest, type McpTransport } from './jsonrpc.ts';
import { StdioTransport, type StdioServerParams } from './stdio.ts';
import { StreamableHttpTransport, type HttpServerParams } from './http.ts';

export const MODERN_PROTOCOL_VERSIONS = ['2026-07-28'] as const;
export const LEGACY_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

export type McpServerParams = StdioServerParams | HttpServerParams;

export interface McpToolDefinition {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean; [k: string]: unknown };
  _meta?: Record<string, unknown>;
  [k: string]: unknown;
}

export type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }
  | { type: 'audio'; data: string; mimeType: string }
  | { type: 'resource_link'; uri: string; name?: string; description?: string; mimeType?: string }
  | { type: 'resource'; resource: { uri: string; mimeType?: string; text?: string; blob?: string } }
  | { type: string; [k: string]: unknown };

export interface McpCallToolResult {
  content?: McpContent[];
  structuredContent?: unknown;
  isError?: boolean;
  resultType?: string;
  _meta?: Record<string, unknown>;
  [k: string]: unknown;
}

export type InputRequests = Record<string, { method: string; params?: Record<string, unknown> }>;

export interface McpClientOptions {
  /** Server label (used in tool prefixes and errors). */
  name: string;
  server: McpServerParams;
  clientInfo?: { name: string; version: string };
  protocol?: 'auto' | 'legacy' | 'modern';
  requestTimeoutMs?: number;
  connectTimeoutMs?: number;
  /** How long to wait for a stdio `server/discover` probe before assuming a legacy server. Default 3000. */
  probeTimeoutMs?: number;
  /** Reset a request's timeout when progress notifications arrive. Default true. */
  resetTimeoutOnProgress?: boolean;
  roots?: Array<{ uri: string; name?: string }>;
  /** MRTR / elicitation: return responses keyed like `inputRequests`, or null to decline. */
  onInputRequired?: (requests: InputRequests, ctx: { server: string; method: string; params: Record<string, unknown> }) => Promise<Record<string, unknown> | null>;
  /** Legacy server→client requests other than ping/roots (sampling, elicitation). Throw McpError to refuse. */
  onServerRequest?: (method: string, params: Record<string, unknown> | undefined) => Promise<unknown>;
  onNotification?: (n: JsonRpcNotification) => void;
  /** Max automatic stdio restarts after unexpected exit. Default 2. */
  maxRestarts?: number;
}

interface Pending {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  onProgress?: (p: { progress: number; total?: number; message?: string }) => void;
  touch?: () => void;
}

export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  onProgress?: (p: { progress: number; total?: number; message?: string }) => void;
  headers?: Record<string, string>;
}

const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** Encode a header value, using the `=?base64?…?=` sentinel when not plain visible ASCII. */
export function encodeHeaderValue(value: string): string {
  const plain = /^[\x20-\x7e\t]*$/.test(value) && value === value.trim() && !(value.startsWith('=?base64?') && value.endsWith('?='));
  return plain ? value : `=?base64?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

/** Collect `x-mcp-header` annotations; returns an error string if the definition is invalid. */
export function collectParamHeaders(schema: unknown): { headers: Array<{ name: string; path: string[] }>; error?: string } {
  const headers: Array<{ name: string; path: string[] }> = [];
  let error: string | undefined;
  const walk = (node: unknown, pathKeys: string[] | null) => {
    if (!node || typeof node !== 'object' || error) return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n, null);
      return;
    }
    const o = node as Record<string, unknown>;
    if ('x-mcp-header' in o) {
      const name = o['x-mcp-header'];
      if (!pathKeys || !pathKeys.length) error = 'x-mcp-header must be on a property statically reachable via "properties"';
      else if (typeof name !== 'string' || !HEADER_TOKEN.test(name)) error = `invalid x-mcp-header name ${JSON.stringify(name)}`;
      else if (!['string', 'integer', 'boolean'].includes(String(o.type))) error = `x-mcp-header "${name}" must annotate a string, integer or boolean property`;
      else if (headers.some((h) => h.name.toLowerCase() === name.toLowerCase())) error = `duplicate x-mcp-header "${name}"`;
      else headers.push({ name, path: pathKeys });
    }
    for (const [k, v] of Object.entries(o)) {
      if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) walk(pv, pathKeys ? [...pathKeys, pk] : null);
      } else if (k !== 'x-mcp-header') walk(v, null);
    }
  };
  walk(schema, []);
  return { headers, error };
}

export class McpClient {
  readonly name: string;
  readonly options: McpClientOptions;
  era: 'legacy' | 'modern' | undefined;
  protocolVersion: string | undefined;
  serverInfo: { name?: string; version?: string; [k: string]: unknown } | undefined;
  serverCapabilities: Record<string, any> = {};
  instructions: string | undefined;
  /** Incremented whenever the server reports its tool list changed. */
  toolsVersion = 0;
  readonly warnings: string[] = [];

  private transport?: McpTransport;
  private pending = new Map<string | number, Pending>();
  private nextId = 1;
  private connecting?: Promise<void>;
  private connected = false;
  private closedByUser = false;
  private restarts = 0;
  private toolsCache?: McpToolDefinition[];
  private toolListeners = new Set<() => void>();
  private notificationListeners = new Set<(n: JsonRpcNotification) => void>();

  constructor(options: McpClientOptions) {
    this.options = options;
    this.name = options.name;
  }

  private get clientInfo() {
    return this.options.clientInfo ?? { name: 'harness-forge', version: '0.1.0' };
  }

  private clientCapabilities(): Record<string, unknown> {
    const caps: Record<string, unknown> = {};
    if (this.options.roots) caps.roots = { listChanged: false };
    if (this.options.onInputRequired || this.options.onServerRequest) caps.elicitation = {};
    return caps;
  }

  isConnected(): boolean {
    return this.connected;
  }

  diagnostics(): string {
    return this.transport?.diagnostics?.() ?? '';
  }

  onToolsChanged(listener: () => void): () => void {
    this.toolListeners.add(listener);
    return () => this.toolListeners.delete(listener);
  }

  onNotification(listener: (n: JsonRpcNotification) => void): () => void {
    this.notificationListeners.add(listener);
    return () => this.notificationListeners.delete(listener);
  }

  // ----- connection ------------------------------------------------------

  connect(signal?: AbortSignal): Promise<void> {
    if (this.closedByUser) return Promise.reject(new Error(`MCP client "${this.name}" is closed`));
    if (this.connected) return Promise.resolve();
    this.connecting ??= this.doConnect(signal).then(
      () => {
        this.connected = true;
        this.connecting = undefined;
      },
      async (e) => {
        this.connecting = undefined;
        await this.transport?.close().catch(() => {});
        this.transport = undefined;
        throw e;
      },
    );
    return this.connecting;
  }

  private createTransport(): McpTransport {
    const t: McpTransport = 'url' in this.options.server ? new StreamableHttpTransport(this.options.server) : new StdioTransport(this.options.server);
    t.onmessage = (m) => this.handleMessage(t, m);
    t.onclose = (err) => this.handleClose(t, err);
    return t;
  }

  private async startTransport(): Promise<McpTransport> {
    const old = this.transport;
    this.transport = undefined;
    await old?.close().catch(() => {});
    const t = this.createTransport();
    this.transport = t;
    this.transportDead = false;
    await t.start();
    return t;
  }

  private async doConnect(signal?: AbortSignal): Promise<void> {
    await this.startTransport();
    const mode = this.options.protocol ?? 'auto';
    if (this.era === 'legacy' || mode === 'legacy') return this.initializeLegacy(signal);
    if (this.era === 'modern') return this.discover(this.protocolVersion ?? MODERN_PROTOCOL_VERSIONS[0], signal, false);
    if (mode === 'modern') return this.discover(MODERN_PROTOCOL_VERSIONS[0], signal, false);
    const outcome = await this.probe(signal);
    if (outcome === 'modern') return;
    // Some legacy servers exit (or close stdin handling) after an unexpected pre-initialize request: restart once.
    if (this.transportDead) await this.startTransport();
    try {
      await this.initializeLegacy(signal);
    } catch (e) {
      if (!this.transportDead || this.transport?.kind !== 'stdio') throw e;
      await this.startTransport();
      await this.initializeLegacy(signal);
    }
  }

  private transportDead = false;

  /** Returns 'modern' when discovery succeeded (state set), 'legacy' to fall back. */
  private async probe(signal?: AbortSignal): Promise<'modern' | 'legacy'> {
    try {
      await this.discover(MODERN_PROTOCOL_VERSIONS[0], signal, true);
      return this.era === 'modern' ? 'modern' : 'legacy';
    } catch (e) {
      if (signal?.aborted) throw e;
      if (e instanceof McpError && e.code === RpcErrorCode.UnsupportedProtocolVersion) {
        const supported = ((e.data as { supported?: string[] } | undefined)?.supported ?? []).filter((v) => typeof v === 'string');
        const modern = MODERN_PROTOCOL_VERSIONS.find((v) => supported.includes(v));
        if (modern) {
          await this.discover(modern, signal, false);
          return 'modern';
        }
        if (LEGACY_PROTOCOL_VERSIONS.some((v) => supported.includes(v))) return 'legacy';
        throw new Error(`MCP server "${this.name}" supports none of our protocol versions (server: ${supported.join(', ') || 'unknown'})`);
      }
      const rpc = e instanceof McpError ? e.code : e instanceof McpTransportError ? e.rpcError?.code : undefined;
      if (rpc !== undefined && MODERN_ERROR_CODES.has(rpc)) {
        this.warnings.push(`server/discover probe returned modern error ${rpc}: ${(e as Error).message}`);
        this.setModern(MODERN_PROTOCOL_VERSIONS[0], {});
        return 'modern';
      }
      return 'legacy';
    }
  }

  private setModern(version: string, result: Record<string, any>): void {
    this.era = 'modern';
    this.protocolVersion = version;
    this.serverCapabilities = result.capabilities ?? {};
    this.serverInfo = result._meta?.['io.modelcontextprotocol/serverInfo'] ?? result.serverInfo;
    this.instructions = typeof result.instructions === 'string' ? result.instructions : undefined;
    if (this.transport instanceof StreamableHttpTransport) this.transport.useSessions = false;
  }

  private async discover(version: string, signal: AbortSignal | undefined, probing: boolean): Promise<void> {
    const timeoutMs = probing && this.transport?.kind === 'stdio' ? (this.options.probeTimeoutMs ?? 3_000) : (this.options.connectTimeoutMs ?? 30_000);
    const result = await this.rawRequest('server/discover', {}, { signal, timeoutMs, modernVersion: version, cancelOnTimeout: !probing });
    const supported: string[] = Array.isArray(result?.supportedVersions) ? result.supportedVersions : [];
    if (!supported.length) {
      if (probing) return; // not a DiscoverResult → legacy
      throw new Error(`MCP server "${this.name}" returned an invalid server/discover result`);
    }
    const pick = supported.includes(version) ? version : MODERN_PROTOCOL_VERSIONS.find((v) => supported.includes(v));
    if (!pick) {
      if (probing && LEGACY_PROTOCOL_VERSIONS.some((v) => supported.includes(v))) return;
      throw new Error(`MCP server "${this.name}" supports ${supported.join(', ')}; this client supports ${[...MODERN_PROTOCOL_VERSIONS, ...LEGACY_PROTOCOL_VERSIONS].join(', ')}`);
    }
    this.setModern(pick, result);
  }

  private async initializeLegacy(signal?: AbortSignal): Promise<void> {
    const isHttp = this.transport?.kind === 'http';
    if (this.transport instanceof StreamableHttpTransport) {
      this.transport.useSessions = true;
      this.transport.sessionId = undefined;
    }
    const result = await this.rawRequest(
      'initialize',
      { protocolVersion: LEGACY_PROTOCOL_VERSIONS[0], capabilities: this.clientCapabilities(), clientInfo: this.clientInfo },
      { signal, timeoutMs: this.options.connectTimeoutMs ?? 30_000, legacyInit: true },
    );
    const version = String(result?.protocolVersion ?? '');
    const acceptable = isHttp ? LEGACY_PROTOCOL_VERSIONS.filter((v) => v !== '2024-11-05') : LEGACY_PROTOCOL_VERSIONS;
    if (!(acceptable as readonly string[]).includes(version)) {
      throw new Error(`MCP server "${this.name}" negotiated unsupported protocol version "${version}" (supported: ${acceptable.join(', ')})`);
    }
    this.era = 'legacy';
    this.protocolVersion = version;
    this.serverCapabilities = result.capabilities ?? {};
    this.serverInfo = result.serverInfo;
    this.instructions = typeof result.instructions === 'string' ? result.instructions : undefined;
    await this.transport!.send({ jsonrpc: '2.0', method: 'notifications/initialized' }, { headers: this.headersFor('notifications/initialized', {}) });
  }

  private async ensureConnected(signal?: AbortSignal): Promise<void> {
    if (this.connected && this.transport && !this.transportDead) return;
    if (this.closedByUser) throw new Error(`MCP client "${this.name}" is closed`);
    if (this.connected && this.transportDead) {
      if (this.restarts >= (this.options.maxRestarts ?? 2)) throw new McpTransportError(`MCP server "${this.name}" exited and the restart limit (${this.options.maxRestarts ?? 2}) was reached${this.diagnostics() ? `; stderr: ${this.diagnostics().slice(-300)}` : ''}`);
      this.restarts++;
      this.connected = false;
      this.toolsCache = undefined;
    }
    await this.connect(signal);
  }

  // ----- messaging ------------------------------------------------------

  private headersFor(method: string, params: Record<string, unknown>, extra?: Record<string, string>): Record<string, string> | undefined {
    if (this.transport?.kind !== 'http') return undefined;
    const h: Record<string, string> = {};
    if (method !== 'initialize' && this.protocolVersion) h['mcp-protocol-version'] = this.protocolVersion;
    if (this.era === 'modern' || method === 'server/discover') {
      h['mcp-method'] = method;
      const name = method === 'resources/read' ? params.uri : method === 'tools/call' || method === 'prompts/get' ? params.name : undefined;
      if (typeof name === 'string') h['mcp-name'] = encodeHeaderValue(name);
    }
    return { ...h, ...extra };
  }

  private async rawRequest(
    method: string,
    params: Record<string, unknown>,
    opts: RequestOptions & { modernVersion?: string; legacyInit?: boolean; cancelOnTimeout?: boolean } = {},
  ): Promise<any> {
    const transport = this.transport;
    if (!transport) throw new McpTransportError(`MCP client "${this.name}" is not connected`);
    const id = this.nextId++;
    const body: Record<string, unknown> = { ...params };
    const modernVersion = opts.modernVersion ?? (this.era === 'modern' ? this.protocolVersion : undefined);
    if (modernVersion) {
      body._meta = {
        ...(params._meta as Record<string, unknown> | undefined),
        'io.modelcontextprotocol/protocolVersion': modernVersion,
        'io.modelcontextprotocol/clientInfo': this.clientInfo,
        'io.modelcontextprotocol/clientCapabilities': this.clientCapabilities(),
      };
    }
    if (opts.onProgress) body._meta = { ...(body._meta as object), progressToken: id };
    const msg: JsonRpcRequest = { jsonrpc: '2.0', id, method, params: body };
    let headers = this.headersFor(method, body, opts.headers);
    if (headers && modernVersion) headers = { ...headers, 'mcp-protocol-version': modernVersion, 'mcp-method': method };
    const timeoutMs = opts.timeoutMs ?? this.options.requestTimeoutMs ?? 60_000;

    return new Promise((resolve, reject) => {
      let settled = false;
      const ac = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => fail(new McpTimeoutError(`MCP request ${method} to "${this.name}" timed out after ${timeoutMs} ms`), opts.cancelOnTimeout ?? true), timeoutMs);
      };
      const onAbort = () => fail(opts.signal?.reason instanceof Error ? opts.signal.reason : new Error(`MCP request ${method} aborted`), true);
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
      };
      const fail = (err: Error, cancel: boolean) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (cancel && method !== 'initialize') this.sendCancel(transport, id, err.message);
        ac.abort(err);
        reject(err);
      };
      if (opts.signal?.aborted) return onAbort();
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      arm();
      this.pending.set(id, {
        resolve: (v) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(v);
        },
        reject: (e) => fail(e, false),
        onProgress: opts.onProgress,
        touch: this.options.resetTimeoutOnProgress === false ? undefined : arm,
      });
      transport.send(msg, { signal: ac.signal, headers }).then(
        () => {
          if (transport.requestScoped && !settled) fail(new McpTransportError(`MCP server "${this.name}" closed the response stream for ${method} without a result`), false);
        },
        (err) => fail(err instanceof Error ? this.mapTransportError(err) : new Error(String(err)), false),
      );
    });
  }

  private mapTransportError(err: Error): Error {
    if (err instanceof McpTransportError && err.rpcError && err.status && err.status < 500) {
      const e = new McpError(err.rpcError.code, err.rpcError.message, err.rpcError.data);
      (e as McpError & { status?: number }).status = err.status;
      return e;
    }
    return err;
  }

  private sendCancel(transport: McpTransport, id: number, reason: string): void {
    if (transport.kind === 'http' && this.era === 'modern') return; // closing the stream is the signal
    if (this.era === undefined && transport.kind === 'http') return;
    transport
      .send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason } }, { headers: this.headersFor('notifications/cancelled', {}) })
      .catch(() => {});
  }

  /** Send a request (connecting first). Legacy HTTP session expiry triggers one re-initialize + retry. */
  async request<T = any>(method: string, params: Record<string, unknown> = {}, opts: RequestOptions = {}): Promise<T> {
    await this.ensureConnected(opts.signal);
    try {
      return await this.rawRequest(method, params, opts);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (this.era === 'legacy' && this.transport instanceof StreamableHttpTransport && status === 404 && this.transport.sessionId) {
        this.toolsCache = undefined;
        await this.initializeLegacy(opts.signal);
        return this.rawRequest(method, params, opts);
      }
      throw e;
    }
  }

  async notify(method: string, params?: Record<string, unknown>): Promise<void> {
    await this.ensureConnected();
    const msg: JsonRpcNotification = params ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', method };
    await this.transport!.send(msg, { headers: this.headersFor(method, params ?? {}) });
  }

  private handleMessage(transport: McpTransport, m: JsonRpcMessage): void {
    if (transport !== this.transport) return;
    if (isResponse(m)) {
      const p = m.id === null ? undefined : this.pending.get(m.id);
      if (!p) return;
      if (m.error) return p.reject(new McpError(m.error.code, m.error.message, m.error.data));
      const rt = m.result?.resultType;
      if (rt !== undefined && rt !== 'complete' && rt !== 'input_required') return p.reject(new McpError(RpcErrorCode.InternalError, `unsupported resultType "${rt}" from MCP server "${this.name}"`));
      return p.resolve(m.result ?? {});
    }
    if (isRequest(m)) {
      void this.handleServerRequest(transport, m);
      return;
    }
    if (isNotification(m)) {
      const params = m.params ?? {};
      if (m.method === 'notifications/progress') {
        const p = this.pending.get(params.progressToken as string | number);
        p?.touch?.();
        p?.onProgress?.({ progress: Number(params.progress ?? 0), total: params.total as number | undefined, message: params.message as string | undefined });
      } else if (m.method === 'notifications/tools/list_changed') {
        this.toolsCache = undefined;
        this.toolsVersion++;
        for (const l of this.toolListeners) l();
      }
      this.options.onNotification?.(m);
      for (const l of this.notificationListeners) l(m);
    }
  }

  private async handleServerRequest(transport: McpTransport, req: JsonRpcRequest): Promise<void> {
    const reply = (payload: { result?: unknown; error?: { code: number; message: string; data?: unknown } }) =>
      transport.send({ jsonrpc: '2.0', id: req.id, ...payload } as JsonRpcMessage, { headers: this.headersFor('response', {}) }).catch(() => {});
    try {
      if (req.method === 'ping') return void (await reply({ result: {} }));
      if (req.method === 'roots/list' && this.options.roots) return void (await reply({ result: { roots: this.options.roots } }));
      if (this.options.onServerRequest) return void (await reply({ result: await this.options.onServerRequest(req.method, req.params) }));
      await reply({ error: { code: RpcErrorCode.MethodNotFound, message: `Client does not support ${req.method}` } });
    } catch (e) {
      const err = e instanceof McpError ? { code: e.code, message: e.message, data: e.data } : { code: RpcErrorCode.InternalError, message: (e as Error).message };
      await reply({ error: err });
    }
  }

  private handleClose(transport: McpTransport, err?: Error): void {
    if (transport !== this.transport) return;
    this.transportDead = true;
    const e = err ?? new McpTransportError(`MCP connection to "${this.name}" closed`);
    for (const p of [...this.pending.values()]) p.reject(e);
    this.pending.clear();
  }

  // ----- tools ------------------------------------------------------

  /** List all tools (follows `nextCursor`). Cached until `list_changed` or `refresh`. */
  async listTools(opts: { signal?: AbortSignal; refresh?: boolean } = {}): Promise<McpToolDefinition[]> {
    await this.ensureConnected(opts.signal);
    if (this.toolsCache && !opts.refresh) return this.toolsCache;
    const out: McpToolDefinition[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 1000; page++) {
      const r = await this.request<{ tools?: McpToolDefinition[]; nextCursor?: string }>('tools/list', cursor ? { cursor } : {}, { signal: opts.signal });
      for (const t of r.tools ?? []) {
        if (!t || typeof t.name !== 'string' || !t.name) {
          this.warnings.push('tools/list returned a tool without a name; skipped');
          continue;
        }
        const schema = t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object' };
        if (this.era === 'modern' && this.transport?.kind === 'http') {
          const { error } = collectParamHeaders(schema);
          if (error) {
            this.warnings.push(`tool "${t.name}" rejected: ${error}`);
            continue;
          }
        }
        out.push({ ...t, inputSchema: schema });
      }
      cursor = typeof r.nextCursor === 'string' && r.nextCursor ? r.nextCursor : undefined;
      if (!cursor) break;
    }
    this.toolsCache = out;
    return out;
  }

  /** Call a tool. MRTR `input_required` rounds are resolved through `onInputRequired` (max 4 rounds). */
  async callTool(name: string, args: Record<string, unknown> = {}, opts: RequestOptions & { onInputRequired?: McpClientOptions['onInputRequired'] } = {}): Promise<McpCallToolResult> {
    await this.ensureConnected(opts.signal);
    let params: Record<string, unknown> = { name, arguments: args };
    for (let round = 0; round < 4; round++) {
      let headers: Record<string, string> | undefined;
      if (this.era === 'modern' && this.transport?.kind === 'http') {
        const def = (this.toolsCache ?? []).find((t) => t.name === name);
        headers = {};
        for (const h of def ? collectParamHeaders(def.inputSchema).headers : []) {
          let v: unknown = args;
          for (const k of h.path) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
          if (v === undefined || v === null) continue;
          headers[`mcp-param-${h.name.toLowerCase()}`] = encodeHeaderValue(typeof v === 'string' ? v : String(v));
        }
      }
      const result = await this.request<McpCallToolResult & { inputRequests?: InputRequests; requestState?: string }>('tools/call', params, { ...opts, headers });
      if (result.resultType !== 'input_required') return result;
      const handler = opts.onInputRequired ?? this.options.onInputRequired;
      const requests = result.inputRequests ?? {};
      const kinds = [...new Set(Object.values(requests).map((r) => r?.method))].join(', ');
      if (!handler) {
        return { isError: true, content: [{ type: 'text', text: `MCP server "${this.name}" needs additional input (${kinds || 'unknown'}) to run ${name}, and this harness has no input handler configured. Tell the user the tool requires interactive input.` }], inputRequired: result };
      }
      const responses = await handler(requests, { server: this.name, method: 'tools/call', params });
      if (!responses) return { isError: true, content: [{ type: 'text', text: `The requested input for ${name} (${kinds}) was declined.` }] };
      params = { name, arguments: args, inputResponses: responses, ...(result.requestState !== undefined ? { requestState: result.requestState } : {}) };
    }
    return { isError: true, content: [{ type: 'text', text: `MCP tool ${name} kept requesting input after 4 rounds; giving up.` }] };
  }

  async close(): Promise<void> {
    this.closedByUser = true;
    this.connected = false;
    const t = this.transport;
    for (const p of [...this.pending.values()]) p.reject(new Error(`MCP client "${this.name}" closed`));
    this.pending.clear();
    this.transport = undefined;
    await t?.close().catch(() => {});
  }
}
