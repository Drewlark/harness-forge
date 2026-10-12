/**
 * A local proxy in front of OpenRouter's chat completions API, for running different harnesses
 * under identical, measured conditions:
 *
 * - Accounting: every request is recorded per run (generation id, upstream host, prompt, cached
 *   and completion tokens, cost), whatever the harness reports itself.
 * - Routing: the same OpenRouter `provider` preferences are set on every request (for example one
 *   pinned upstream with fallbacks off, so a run's prompt cache is never lost to host switching).
 * - Budget: a run whose recorded spend reaches its cap gets HTTP 402 on later requests, and so
 *   does a run that has made its maximum number of model calls (the same step limit for every
 *   harness, including ones that have no setting for it).
 * - Output cap: `max_tokens` / `max_completion_tokens` above the cap are lowered to it, the same
 *   for every harness. (Some harnesses request the model's full advertised output length, which
 *   can exceed what the pinned upstream accepts, so OpenRouter finds no endpoint.)
 * - Key isolation: the key lives only in this process. Harnesses get a base URL of the form
 *   http://127.0.0.1:<port>/run/<runId>/api/v1 and any placeholder key.
 *
 * Streaming (SSE) and non-streaming responses are both passed through unchanged; usage is read
 * from the final chunk (requests get `usage: {include: true}` added) or from the JSON body.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface ProxiedRequest {
  runId: string;
  id?: string;
  model?: string;
  provider?: string;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  costUsd: number;
  status: number;
  stream: boolean;
}

export interface ProxyOptions {
  apiKey: string;
  /** Upstream base, default https://openrouter.ai */
  upstream?: string;
  /** OpenRouter provider preferences added to every request (overrides the harness's own). */
  routing?: Record<string, unknown>;
  /** Per-run spending cap in USD; later requests of a run over its cap get HTTP 402. */
  maxRunCostUsd?: number;
  /** Per-run cap on chat completion requests; later requests get HTTP 402. */
  maxRunRequests?: number;
  /** Requested output tokens above this are lowered to it (max_tokens and max_completion_tokens). */
  maxOutputTokens?: number;
  onRequest?: (r: ProxiedRequest) => void;
}

export interface RunningProxy {
  port: number;
  baseUrl(runId: string): string;
  spent(runId: string): number;
  /** Chat completion requests forwarded for a run. */
  calls(runId: string): number;
  records(runId?: string): ProxiedRequest[];
  close(): Promise<void>;
}

function usageOf(body: any): Pick<ProxiedRequest, 'promptTokens' | 'cachedTokens' | 'completionTokens' | 'costUsd'> {
  const u = body?.usage ?? {};
  return {
    promptTokens: u.prompt_tokens ?? 0,
    cachedTokens: u.prompt_tokens_details?.cached_tokens ?? 0,
    completionTokens: u.completion_tokens ?? 0,
    costUsd: typeof u.cost === 'number' ? u.cost : 0,
  };
}

export async function startOpenRouterProxy(o: ProxyOptions): Promise<RunningProxy> {
  const upstream = (o.upstream ?? 'https://openrouter.ai').replace(/\/$/, '');
  const all: ProxiedRequest[] = [];
  const spend = new Map<string, number>();
  const count = new Map<string, number>();

  const server = http.createServer(async (req, res) => {
    const m = /^\/run\/([^/]+)(\/api\/v1\/.*)$/.exec(req.url ?? '');
    if (!m) {
      res.writeHead(404).end('expected /run/<runId>/api/v1/...');
      return;
    }
    const runId = decodeURIComponent(m[1]);
    const rest = m[2];
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let raw = Buffer.concat(chunks).toString('utf8');

    const isCompletion = req.method === 'POST' && rest.startsWith('/api/v1/chat/completions');
    let stream = false;
    if (isCompletion) {
      if (o.maxRunCostUsd !== undefined && (spend.get(runId) ?? 0) >= o.maxRunCostUsd) {
        res.writeHead(402, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: 402, message: `run ${runId} reached its $${o.maxRunCostUsd} cap` } }));
        return;
      }
      if (o.maxRunRequests !== undefined && (count.get(runId) ?? 0) >= o.maxRunRequests) {
        res.writeHead(402, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: 402, message: `run ${runId} reached its limit of ${o.maxRunRequests} model calls` } }));
        return;
      }
      count.set(runId, (count.get(runId) ?? 0) + 1);
      try {
        const body = JSON.parse(raw);
        stream = !!body.stream;
        body.usage = { ...(body.usage ?? {}), include: true };
        if (o.routing) body.provider = o.routing;
        if (o.maxOutputTokens !== undefined) {
          for (const k of ['max_tokens', 'max_completion_tokens']) if (typeof body[k] === 'number' && body[k] > o.maxOutputTokens) body[k] = o.maxOutputTokens;
        }
        raw = JSON.stringify(body);
      } catch {
        // Not JSON: forward unchanged and let OpenRouter answer.
      }
    }

    const headers: Record<string, string> = { 'content-type': req.headers['content-type'] ?? 'application/json', authorization: `Bearer ${o.apiKey}` };
    if (req.headers.accept) headers.accept = String(req.headers.accept);
    let up: Response;
    try {
      up = await fetch(`${upstream}${rest}`, { method: req.method, headers, body: req.method === 'GET' || req.method === 'HEAD' ? undefined : raw });
    } catch (e) {
      res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { code: 502, message: `proxy: ${(e as Error).message}` } }));
      return;
    }
    res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/json' });

    const record = (body: any) => {
      if (!isCompletion) return;
      const r: ProxiedRequest = { runId, id: body?.id, model: body?.model, provider: body?.provider, ...usageOf(body), status: up.status, stream };
      all.push(r);
      spend.set(runId, (spend.get(runId) ?? 0) + r.costUsd);
      o.onRequest?.(r);
    };

    if (!up.body) {
      res.end();
      return;
    }
    if (stream && up.ok) {
      // Pass SSE through as it arrives; keep the id/provider of the first chunk and the usage of the last.
      const decoder = new TextDecoder();
      let buf = '';
      const seen: any = {};
      for await (const chunk of up.body as unknown as AsyncIterable<Uint8Array>) {
        res.write(chunk);
        buf += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line.startsWith('data:') || line === 'data: [DONE]') continue;
          try {
            const ev = JSON.parse(line.slice(5));
            seen.id ??= ev.id;
            seen.model ??= ev.model;
            seen.provider ??= ev.provider;
            if (ev.usage) seen.usage = ev.usage;
          } catch {}
        }
      }
      res.end();
      record(seen);
    } else {
      const text = await up.text();
      res.end(text);
      try {
        record(JSON.parse(text));
      } catch {
        record({});
      }
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    baseUrl: (runId) => `http://127.0.0.1:${port}/run/${encodeURIComponent(runId)}/api/v1`,
    spent: (runId) => spend.get(runId) ?? 0,
    calls: (runId) => count.get(runId) ?? 0,
    records: (runId) => (runId ? all.filter((r) => r.runId === runId) : [...all]),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
