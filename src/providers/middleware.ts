/**
 * Model middleware: cross-cutting behaviors around provider calls.
 * Compose via AgentConfig.middleware (outermost first).
 */
import type { ModelMiddleware, ModelProvider, ModelRequest, ModelResponse } from '../core/types.ts';
import { sleep, stableStringify } from '../core/util.ts';

function statusOf(e: unknown): number | undefined {
  const err = e as { status?: number; statusCode?: number; response?: { status?: number } };
  return err?.status ?? err?.statusCode ?? err?.response?.status;
}

/**
 * Server-requested delay in ms from `retry-after-ms` / `retry-after` (seconds or HTTP date).
 * SDK errors expose a fetch `Headers` object; plain records are accepted too.
 */
export function retryAfterMs(e: unknown): number | undefined {
  const h = (e as { headers?: unknown })?.headers as { get?: (k: string) => string | null } & Record<string, unknown> | undefined;
  if (!h) return undefined;
  const get = (k: string): string | undefined => {
    const v = typeof h.get === 'function' ? h.get(k) : h[k];
    return v == null ? undefined : String(v);
  };
  const ms = Number(get('retry-after-ms'));
  if (Number.isFinite(ms) && ms > 0) return ms;
  const ra = get('retry-after');
  if (ra === undefined || ra.trim() === '') return undefined;
  const secs = Number(ra);
  if (Number.isFinite(secs)) return secs > 0 ? secs * 1000 : undefined;
  const at = Date.parse(ra);
  return Number.isFinite(at) && at > Date.now() ? at - Date.now() : undefined;
}

export function isRetryable(e: unknown): boolean {
  const s = statusOf(e);
  if (s === undefined) {
    const msg = String((e as Error)?.message ?? e);
    return /ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|fetch failed|network|overloaded|timed out/i.test(msg);
  }
  return s === 408 || s === 409 || s === 429 || s === 529 || s >= 500;
}

/**
 * Exponential backoff with jitter. Long-running autonomous harnesses need this
 * to be generous: overload (529) and rate limits (429) can last minutes.
 */
export function retry(opts: { maxAttempts?: number; baseDelayMs?: number; maxDelayMs?: number; onRetry?: (e: unknown, attempt: number, delayMs: number) => void } = {}): ModelMiddleware {
  const maxAttempts = opts.maxAttempts ?? 8;
  const base = opts.baseDelayMs ?? 2_000;
  const cap = opts.maxDelayMs ?? 120_000;
  return async (req, next) => {
    let attempt = 0;
    while (true) {
      try {
        return await next(req);
      } catch (e) {
        attempt++;
        if (req.signal?.aborted || attempt >= maxAttempts || !isRetryable(e)) throw e;
        const serverDelay = retryAfterMs(e);
        const delay = serverDelay !== undefined ? Math.min(cap, serverDelay) : Math.min(cap, base * 2 ** (attempt - 1)) * (0.5 + Math.random() / 2);
        opts.onRetry?.(e, attempt, delay);
        await sleep(delay, req.signal);
      }
    }
  };
}

/**
 * Fall back to other provider/model pairs when the primary fails (non-retryable
 * or retries exhausted) or refuses. Note: switching models invalidates prompt caches.
 */
export function fallback(chain: Array<{ provider: ModelProvider; model: string }>, opts: { onRefusal?: boolean } = {}): ModelMiddleware {
  return async (req, next, gen) => {
    let lastErr: unknown;
    try {
      const r = await next(req);
      if (!(opts.onRefusal && r.stopReason === 'refusal')) return r;
    } catch (e) {
      lastErr = e;
      if (req.signal?.aborted) throw e;
    }
    for (const alt of chain) {
      try {
        const r = await alt.provider.generate({ ...req, model: alt.model }, gen);
        if (opts.onRefusal && r.stopReason === 'refusal') continue;
        return r;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr ?? new Error('all fallbacks refused');
  };
}

/** Client-side token-bucket-ish limiter: at most `rpm` requests per minute across sessions sharing the middleware. */
export function rateLimit(rpm: number): ModelMiddleware {
  const stamps: number[] = [];
  return async (req, next) => {
    while (true) {
      const now = Date.now();
      while (stamps.length && now - stamps[0] > 60_000) stamps.shift();
      if (stamps.length < rpm) break;
      await sleep(60_000 - (now - stamps[0]) + 5, req.signal);
    }
    stamps.push(Date.now());
    return next(req);
  };
}

/** Record every request/response pair (for replay tests, trajectory datasets, debugging). */
export function recorder(sink: (entry: { request: ModelRequest; response?: ModelResponse; error?: unknown; ms: number }) => void): ModelMiddleware {
  return async (req, next) => {
    const t = Date.now();
    try {
      const response = await next(req);
      sink({ request: { ...req, signal: undefined }, response, ms: Date.now() - t });
      return response;
    } catch (error) {
      sink({ request: { ...req, signal: undefined }, error, ms: Date.now() - t });
      throw error;
    }
  };
}

/** Deterministic response cache keyed by the full request (useful for evals/dev loops; never for production agents). */
export function responseCache(store: Map<string, ModelResponse> = new Map()): ModelMiddleware {
  return async (req, next) => {
    const key = stableStringify({ ...req, signal: undefined });
    const hit = store.get(key);
    if (hit) return structuredClone(hit);
    const r = await next(req);
    store.set(key, structuredClone(r));
    return r;
  };
}

/** Hard wall-clock timeout per model call (streams can hang). */
export function callTimeout(ms: number): ModelMiddleware {
  return async (req, next) => {
    const ac = new AbortController();
    const onAbort = () => ac.abort(req.signal?.reason);
    req.signal?.addEventListener('abort', onAbort, { once: true });
    let timedOut = false;
    const t = setTimeout(() => {
      timedOut = true;
      ac.abort(new Error(`model call timed out after ${ms}ms`));
    }, ms);
    try {
      return await next({ ...req, signal: ac.signal });
    } catch (e) {
      // SDKs report any abort as a generic "Request was aborted."; name the timeout so logs say what happened and retry() treats it as transient.
      if (timedOut && !req.signal?.aborted) throw new Error(`model call timed out after ${ms}ms`, { cause: e });
      throw e;
    } finally {
      clearTimeout(t);
      req.signal?.removeEventListener('abort', onAbort);
    }
  };
}

/** Route requests to different models based on a predicate (e.g., cheap model for simple turns). Invalidates caches when switching. */
export function router(pick: (req: ModelRequest) => { provider?: ModelProvider; model?: string } | null): ModelMiddleware {
  return async (req, next, gen) => {
    const choice = pick(req);
    if (!choice) return next(req);
    const r2 = { ...req, model: choice.model ?? req.model };
    return choice.provider ? choice.provider.generate(r2, gen) : next(r2);
  };
}
