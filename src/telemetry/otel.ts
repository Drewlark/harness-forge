/**
 * OpenTelemetry GenAI span export — zero dependencies.
 *
 * Maps the AgentEvent stream onto the OTel GenAI semantic conventions
 * (open-telemetry/semantic-conventions-genai, Development status; research/03 §6.1):
 *
 *   invoke_agent {gen_ai.agent.name}   one per session (INTERNAL, in-process)
 *   ├─ chat {gen_ai.request.model}     one per model.response (CLIENT) + side calls
 *   └─ execute_tool {gen_ai.tool.name} one per tool.start/tool.end (INTERNAL)
 *        └─ invoke_agent {child}       subagent sessions nest under the spawning tool
 *                                      span when exactly one tool is running in the
 *                                      parent, else under the parent's agent span
 *
 * Attributes: gen_ai.operation.name, gen_ai.provider.name (inferred from the model id,
 * `_OTHER` when unknown), gen_ai.request.model, gen_ai.response.model,
 * gen_ai.response.finish_reasons, gen_ai.usage.input_tokens (TOTAL prompt tokens incl.
 * cache, per the convention's "include all input token types" guidance),
 * gen_ai.usage.output_tokens, gen_ai.usage.cache_read.input_tokens,
 * gen_ai.usage.cache_creation.input_tokens, gen_ai.usage.reasoning.output_tokens,
 * gen_ai.conversation.id, gen_ai.agent.id/name, gen_ai.tool.name/call.id/type.
 * Harness-specific data uses the `harness.*` namespace as research/03 §6.1 recommends
 * (cost, turn, status, compaction/stuck/checkpoint span events). Message content is
 * NOT captured unless `captureContent` is set (convention default: off).
 *
 * Export: `otlpHttpExporter` POSTs OTLP/HTTP JSON (`/v1/traces`, `resourceSpans`) with
 * fetch. `export()` only enqueues; batches flush on size or interval in the background,
 * failures are counted and reported via `onError`, and nothing ever throws into the
 * agent loop. OTLP JSON encoding: hex trace/span ids, enum ints, int64 as strings.
 */
import { randomBytes } from 'node:crypto';
import type { AgentEvent, AgentEventSink } from '../core/types.ts';
import { firstLine, promptTokens, safeJson } from './util.ts';

// ---------------------------------------------------------------------------
// OTLP JSON types (subset)
// ---------------------------------------------------------------------------

export type AnyValue =
  | { stringValue: string }
  | { boolValue: boolean }
  | { intValue: string }
  | { doubleValue: number }
  | { arrayValue: { values: AnyValue[] } };

export interface KeyValue {
  key: string;
  value: AnyValue;
}

export const SpanKind = { INTERNAL: 1, SERVER: 2, CLIENT: 3 } as const;
export const StatusCode = { UNSET: 0, OK: 1, ERROR: 2 } as const;

export interface OtelSpanEvent {
  timeUnixNano: string;
  name: string;
  attributes: KeyValue[];
}

export interface OtelSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: number;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: KeyValue[];
  events: OtelSpanEvent[];
  status: { code: number; message?: string };
}

export interface OtlpTraceRequest {
  resourceSpans: Array<{
    resource: { attributes: KeyValue[] };
    scopeSpans: Array<{ scope: { name: string; version?: string }; spans: OtelSpan[] }>;
  }>;
}

export function toAnyValue(v: unknown): AnyValue {
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { boolValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
  if (typeof v === 'bigint') return { intValue: v.toString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toAnyValue) } };
  return { stringValue: safeJson(v) };
}

export function attrs(record: Record<string, unknown>): KeyValue[] {
  return Object.entries(record)
    .filter(([, v]) => v !== undefined && v !== null && !(typeof v === 'number' && !Number.isFinite(v)))
    .map(([key, v]) => ({ key, value: toAnyValue(v) }));
}

export function msToUnixNano(ms: number): string {
  return (BigInt(Math.round(ms * 1000)) * 1000n).toString();
}

/** gen_ai.provider.name well-known values inferred from a model id. */
export function inferProviderName(model: string | undefined): string {
  const m = (model ?? '').toLowerCase();
  if (/claude|anthropic|fable|opus|sonnet|haiku/.test(m)) return 'anthropic';
  if (/^(gpt|o\d|chatgpt|codex)|openai/.test(m)) return 'openai';
  if (/gemini/.test(m)) return 'gcp.gemini';
  if (/mistral|codestral/.test(m)) return 'mistral_ai';
  if (/deepseek/.test(m)) return 'deepseek';
  if (/grok/.test(m)) return 'x_ai';
  return '_OTHER';
}

const FINISH_REASON: Record<string, string> = {
  end_turn: 'stop',
  stop_sequence: 'stop',
  tool_use: 'tool_call',
  max_tokens: 'length',
  refusal: 'content_filter',
  context_overflow: 'length',
  pause_turn: 'pause_turn',
  other: 'other',
};

// ---------------------------------------------------------------------------
// Span builder
// ---------------------------------------------------------------------------

export interface GenAiSpanOptions {
  /** Called when a span ends (children end before parents). */
  onSpan?: (span: OtelSpan) => void;
  /** gen_ai.provider.name, or a function of the model id. Default: inferred from the model id. */
  providerName?: string | ((model: string) => string);
  /** Record gen_ai.output.messages and tool call arguments/results (may contain sensitive data). Default false. */
  captureContent?: boolean;
  /** Max chars per captured content attribute. Default 4000. */
  maxContentChars?: number;
  /** Injectable id generator (tests). */
  ids?: { traceId(): string; spanId(): string };
  /** Extra attributes added to every invoke_agent span (e.g. harness.version, eval task id). */
  agentAttributes?: Record<string, unknown>;
}

interface OpenSpan {
  span: OtelSpan;
  startMs: number;
  sessionId: string;
}

interface SessionState {
  root: OpenSpan;
  tools: Map<string, OpenSpan>;
  agentPath: string[];
}

export class GenAiSpanBuilder {
  private readonly opts: GenAiSpanOptions;
  private readonly sessions = new Map<string, SessionState>();
  private readonly finished: OtelSpan[] = [];
  private readonly ids: { traceId(): string; spanId(): string };

  constructor(opts: GenAiSpanOptions = {}) {
    this.opts = opts;
    this.ids = opts.ids ?? { traceId: () => randomBytes(16).toString('hex'), spanId: () => randomBytes(8).toString('hex') };
  }

  /** Spans ended so far (and not yet drained). */
  drain(): OtelSpan[] {
    return this.finished.splice(0);
  }

  /** End all still-open spans at `atMs` (default now), e.g. when a process exits mid-run. */
  endOpen(atMs = Date.now()): OtelSpan[] {
    for (const [id, s] of [...this.sessions]) {
      for (const t of s.tools.values()) this.end(t, atMs, { code: StatusCode.ERROR, message: 'span not ended (run interrupted)' });
      this.end(s.root, atMs, { code: StatusCode.ERROR, message: 'session not ended (run interrupted)' });
      this.sessions.delete(id);
    }
    return this.drain();
  }

  handle(e: AgentEvent): void {
    try {
      this.apply(e);
    } catch {
      /* never throw into the loop */
    }
  }

  private provider(model: string): string {
    const p = this.opts.providerName;
    return typeof p === 'function' ? p(model) : (p ?? inferProviderName(model));
  }

  private end(o: OpenSpan, endMs: number, status?: OtelSpan['status']): void {
    o.span.endTimeUnixNano = msToUnixNano(Math.max(endMs, o.startMs));
    if (status) o.span.status = status;
    this.finished.push(o.span);
    this.opts.onSpan?.(o.span);
  }

  private newSpan(name: string, kind: number, startMs: number, traceId: string, parentSpanId: string | undefined, attributes: Record<string, unknown>): OtelSpan {
    return {
      traceId,
      spanId: this.ids.spanId(),
      ...(parentSpanId ? { parentSpanId } : {}),
      name,
      kind,
      startTimeUnixNano: msToUnixNano(startMs),
      endTimeUnixNano: msToUnixNano(startMs),
      attributes: attrs(attributes),
      events: [],
      status: { code: StatusCode.UNSET },
    };
  }

  private sessionFor(e: AgentEvent): SessionState {
    const existing = this.sessions.get(e.sessionId);
    if (existing) return existing;
    return this.startSession(e);
  }

  private startSession(e: AgentEvent): SessionState {
    const path = e.agentPath ?? [];
    const name = path[path.length - 1] ?? 'agent';
    // Parent: the most recently started open session whose path is our prefix.
    let parent: SessionState | undefined;
    if (path.length > 1) {
      const parentKey = path.slice(0, -1).join('\u0000');
      for (const s of [...this.sessions.values()].reverse()) {
        if (s.agentPath.join('\u0000') === parentKey) {
          parent = s;
          break;
        }
      }
    }
    const parentTool = parent && parent.tools.size === 1 ? [...parent.tools.values()][0] : undefined;
    const parentSpan = parentTool?.span ?? parent?.root.span;
    const traceId = parentSpan?.traceId ?? this.ids.traceId();
    const span = this.newSpan(`invoke_agent ${name}`, SpanKind.INTERNAL, e.ts, traceId, parentSpan?.spanId, {
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.agent.name': name,
      'gen_ai.agent.id': e.sessionId,
      'gen_ai.conversation.id': e.sessionId,
      'harness.agent.path': path.join('/'),
      'harness.agent.depth': Math.max(0, path.length - 1),
      ...(this.opts.agentAttributes ?? {}),
    });
    const state: SessionState = { root: { span, startMs: e.ts, sessionId: e.sessionId }, tools: new Map(), agentPath: path };
    this.sessions.set(e.sessionId, state);
    return state;
  }

  private addEvent(s: SessionState, ts: number, name: string, attributes: Record<string, unknown>): void {
    s.root.span.events.push({ timeUnixNano: msToUnixNano(ts), name, attributes: attrs(attributes) });
  }

  private apply(e: AgentEvent): void {
    if (!e || typeof e.sessionId !== 'string' || typeof e.ts !== 'number') return;
    if (e.type === 'model.delta') return;
    // Outer-loop events have no session span of their own; they are not GenAI operations.
    if (e.type === 'custom' && e.sessionId === 'outer-loop') return;
    if (e.type === 'session.start') {
      if (!this.sessions.has(e.sessionId)) this.startSession(e);
      return;
    }
    const s = this.sessionFor(e);
    const traceId = s.root.span.traceId;
    switch (e.type) {
      case 'model.response': {
        const start = e.ts - Math.max(0, e.latencyMs ?? 0);
        const u = e.usage ?? { inputTokens: 0, outputTokens: 0 };
        const span = this.newSpan(`chat ${e.model}`, SpanKind.CLIENT, start, traceId, s.root.span.spanId, {
          'gen_ai.operation.name': 'chat',
          'gen_ai.provider.name': this.provider(e.model),
          'gen_ai.request.model': e.model,
          'gen_ai.response.model': e.model,
          'gen_ai.response.finish_reasons': [FINISH_REASON[e.stopReason] ?? String(e.stopReason)],
          'gen_ai.conversation.id': e.sessionId,
          'gen_ai.usage.input_tokens': promptTokens(u),
          'gen_ai.usage.output_tokens': u.outputTokens ?? 0,
          'gen_ai.usage.cache_read.input_tokens': u.cacheReadTokens,
          'gen_ai.usage.cache_creation.input_tokens': u.cacheWriteTokens,
          'gen_ai.usage.reasoning.output_tokens': u.reasoningTokens,
          'harness.turn': e.turn,
          'harness.cost.usd': e.costUsd ?? 0,
          ...(this.opts.captureContent
            ? {
                'gen_ai.output.messages': safeJson([
                  { role: 'assistant', parts: e.text ? [{ type: 'text', content: this.clip(e.text) }] : [], finish_reason: FINISH_REASON[e.stopReason] ?? e.stopReason },
                ]),
              }
            : {}),
        });
        this.end({ span, startMs: start, sessionId: e.sessionId }, e.ts, e.stopReason === 'refusal' ? { code: StatusCode.ERROR, message: 'refusal' } : undefined);
        break;
      }
      case 'tool.start': {
        const span = this.newSpan(`execute_tool ${e.call.name}`, SpanKind.INTERNAL, e.ts, traceId, s.root.span.spanId, {
          'gen_ai.operation.name': 'execute_tool',
          'gen_ai.tool.name': e.call.name,
          'gen_ai.tool.call.id': e.call.id,
          'gen_ai.tool.type': 'function',
          ...(this.opts.captureContent ? { 'gen_ai.tool.call.arguments': this.clip(safeJson(e.call.input)) } : {}),
        });
        s.tools.set(e.call.id, { span, startMs: e.ts, sessionId: e.sessionId });
        break;
      }
      case 'tool.end': {
        let open = s.tools.get(e.call.id);
        s.tools.delete(e.call.id);
        if (!open) {
          const start = e.ts - Math.max(0, e.durationMs ?? 0);
          open = {
            span: this.newSpan(`execute_tool ${e.call.name}`, SpanKind.INTERNAL, start, traceId, s.root.span.spanId, {
              'gen_ai.operation.name': 'execute_tool',
              'gen_ai.tool.name': e.call.name,
              'gen_ai.tool.call.id': e.call.id,
              'gen_ai.tool.type': 'function',
            }),
            startMs: start,
            sessionId: e.sessionId,
          };
        }
        const content = typeof e.result?.content === 'string' ? e.result.content : safeJson(e.result?.content);
        open.span.attributes.push(
          ...attrs({
            'harness.tool.duration_ms': e.durationMs,
            'harness.tool.denied': e.denied ? true : undefined,
            'error.type': e.denied ? 'permission_denied' : e.result?.isError ? 'tool_error' : undefined,
            ...(this.opts.captureContent ? { 'gen_ai.tool.call.result': this.clip(content) } : {}),
          }),
        );
        this.end(open, e.ts, e.denied || e.result?.isError ? { code: StatusCode.ERROR, message: firstLine(content, 200) } : undefined);
        break;
      }
      case 'compact':
        this.addEvent(s, e.ts, 'harness.compaction', { 'harness.epoch': e.epoch, 'harness.tokens_before': e.tokensBefore, 'harness.tokens_after': e.tokensAfter, 'harness.reason': e.reason });
        break;
      case 'hook': {
        const o = e.outcome ?? {};
        if (o.decision === 'deny' || o.decision === 'block' || o.decision === 'defer' || o.stopSession) {
          this.addEvent(s, e.ts, 'harness.hook.decision', {
            'harness.hook.name': e.hook,
            'harness.hook.event': e.event,
            'harness.hook.decision': o.stopSession ? 'stop' : o.decision,
            'harness.hook.reason': firstLine(o.stopSession?.reason ?? o.reason ?? '', 500),
          });
        }
        break;
      }
      case 'custom': {
        if (e.name === 'side-call') {
          const d = (e.data ?? {}) as { purpose?: string; model?: string; usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }; costUsd?: number };
          const model = d.model ?? 'unknown';
          const u = d.usage ?? { inputTokens: 0, outputTokens: 0 };
          const span = this.newSpan(`chat ${model}`, SpanKind.CLIENT, e.ts, traceId, s.root.span.spanId, {
            'gen_ai.operation.name': 'chat',
            'gen_ai.provider.name': this.provider(model),
            'gen_ai.request.model': model,
            'gen_ai.response.model': model,
            'gen_ai.conversation.id': e.sessionId,
            'gen_ai.usage.input_tokens': promptTokens(u),
            'gen_ai.usage.output_tokens': u.outputTokens ?? 0,
            'gen_ai.usage.cache_read.input_tokens': u.cacheReadTokens,
            'gen_ai.usage.cache_creation.input_tokens': u.cacheWriteTokens,
            'harness.cost.usd': d.costUsd ?? 0,
            'harness.purpose': d.purpose,
            'harness.side_call': true,
          });
          this.end({ span, startMs: e.ts, sessionId: e.sessionId }, e.ts);
        } else {
          const data = e.data && typeof e.data === 'object' && !Array.isArray(e.data) ? (e.data as Record<string, unknown>) : { value: e.data };
          const flat: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(data)) flat[`harness.${k}`] = typeof v === 'object' && v !== null ? firstLine(safeJson(v), 1000) : v;
          this.addEvent(s, e.ts, `harness.${e.name}`, flat);
        }
        break;
      }
      case 'log':
        if (e.level === 'warn' || e.level === 'error') this.addEvent(s, e.ts, 'harness.log', { 'harness.level': e.level, 'harness.message': firstLine(e.message, 500) });
        break;
      case 'session.end': {
        const r = e.result;
        for (const t of s.tools.values()) this.end(t, e.ts, { code: StatusCode.ERROR, message: 'tool span not ended before session end' });
        s.tools.clear();
        if (r) {
          s.root.span.attributes.push(
            ...attrs({
              'harness.run.status': r.status,
              'harness.run.reason': r.reason ? firstLine(r.reason, 500) : undefined,
              'harness.run.turns': r.turns,
              'harness.run.epochs': r.epochs,
              'gen_ai.usage.input_tokens': promptTokens(r.usage),
              'gen_ai.usage.output_tokens': r.usage?.outputTokens,
              'gen_ai.usage.cache_read.input_tokens': r.usage?.cacheReadTokens,
              'gen_ai.usage.cache_creation.input_tokens': r.usage?.cacheWriteTokens,
              'harness.cost.usd': r.usage?.costUsd,
              'error.type': r.status === 'error' ? 'harness_error' : undefined,
            }),
          );
        }
        const failed = r && (r.status === 'error' || r.status === 'aborted');
        this.end(s.root, e.ts, failed ? { code: StatusCode.ERROR, message: firstLine(r.error?.message ?? r.reason ?? r.status, 200) } : r ? { code: StatusCode.OK } : undefined);
        this.sessions.delete(e.sessionId);
        break;
      }
      default:
        break;
    }
  }

  private clip(s: string): string {
    const max = this.opts.maxContentChars ?? 4000;
    return s.length > max ? `${s.slice(0, max)}…[truncated]` : s;
  }
}

/** Build all spans for a finished event list (open spans are ended at the last event's timestamp). */
export function genAiSpans(events: readonly AgentEvent[], opts: Omit<GenAiSpanOptions, 'onSpan'> = {}): OtelSpan[] {
  const b = new GenAiSpanBuilder(opts);
  let last = 0;
  for (const e of events) {
    b.handle(e);
    if (typeof e.ts === 'number') last = Math.max(last, e.ts);
  }
  return [...b.drain(), ...b.endOpen(last || Date.now())];
}

export interface ResourceOptions {
  serviceName?: string;
  serviceVersion?: string;
  resourceAttributes?: Record<string, unknown>;
  scopeName?: string;
  scopeVersion?: string;
}

/** Wrap spans in an OTLP/HTTP JSON ExportTraceServiceRequest. */
export function otlpTraceRequest(spans: readonly OtelSpan[], opts: ResourceOptions = {}): OtlpTraceRequest {
  return {
    resourceSpans: [
      {
        resource: {
          attributes: attrs({
            'service.name': opts.serviceName ?? 'harness-forge',
            'service.version': opts.serviceVersion,
            'telemetry.sdk.name': 'harness-forge',
            'telemetry.sdk.language': 'nodejs',
            ...(opts.resourceAttributes ?? {}),
          }),
        },
        scopeSpans: [{ scope: { name: opts.scopeName ?? 'harness-forge.telemetry', version: opts.scopeVersion ?? '0.1.0' }, spans: [...spans] }],
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Exporter
// ---------------------------------------------------------------------------

export interface SpanExporter {
  /** Enqueue spans; never blocks or throws. */
  export(spans: OtelSpan[]): void;
  /** Send everything queued; resolves when done (never rejects). */
  flush(): Promise<void>;
  shutdown(): Promise<void>;
}

export interface OtlpHttpExporterOptions extends ResourceOptions {
  /** Collector base URL (`/v1/traces` is appended unless already present), e.g. http://localhost:4318. */
  endpoint: string;
  headers?: Record<string, string>;
  /** Spans per POST. Default 64. */
  batchSize?: number;
  /** Background flush interval. Default 5000ms (timer is unref'd). 0 disables the timer. */
  flushIntervalMs?: number;
  /** Max queued spans; oldest are dropped beyond this. Default 10_000. */
  maxQueue?: number;
  timeoutMs?: number;
  /** Injectable fetch (tests, proxies). Default globalThis.fetch. */
  fetch?: (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number }>;
  onError?: (error: unknown) => void;
}

export interface OtlpExporterStats {
  exported: number;
  failed: number;
  dropped: number;
  pending: number;
  requests: number;
}

export function otlpTracesUrl(endpoint: string): string {
  const base = endpoint.replace(/\/+$/, '');
  return /\/v1\/traces$/.test(base) ? base : `${base}/v1/traces`;
}

export function otlpHttpExporter(opts: OtlpHttpExporterOptions): SpanExporter & { stats(): OtlpExporterStats } {
  const url = otlpTracesUrl(opts.endpoint);
  const batchSize = Math.max(1, opts.batchSize ?? 64);
  const maxQueue = opts.maxQueue ?? 10_000;
  const queue: OtelSpan[] = [];
  const stats: OtlpExporterStats = { exported: 0, failed: 0, dropped: 0, pending: 0, requests: 0 };
  let inflight: Promise<void> = Promise.resolve();
  let scheduled = false;
  let closed = false;
  const doFetch = opts.fetch ?? ((u, init) => globalThis.fetch(u, init));

  const report = (err: unknown) => {
    try {
      opts.onError?.(err);
    } catch {
      /* ignore */
    }
  };

  const sendBatch = async (batch: OtelSpan[]) => {
    stats.requests++;
    try {
      const res = await doFetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(opts.headers ?? {}) },
        body: JSON.stringify(otlpTraceRequest(batch, opts)),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
      });
      if (!res.ok) throw new Error(`OTLP export failed: HTTP ${res.status}`);
      stats.exported += batch.length;
    } catch (err) {
      stats.failed += batch.length;
      report(err);
    }
  };

  const drain = (): Promise<void> => {
    inflight = inflight.then(async () => {
      while (queue.length) await sendBatch(queue.splice(0, batchSize));
    });
    return inflight;
  };

  const timer = opts.flushIntervalMs === 0 ? undefined : setInterval(() => void drain(), opts.flushIntervalMs ?? 5000);
  (timer as { unref?: () => void } | undefined)?.unref?.();

  return {
    export(spans) {
      try {
        if (closed) return;
        queue.push(...spans);
        if (queue.length > maxQueue) stats.dropped += queue.splice(0, queue.length - maxQueue).length;
        if (queue.length >= batchSize && !scheduled) {
          scheduled = true;
          setTimeout(() => {
            scheduled = false;
            void drain();
          }, 0);
        }
      } catch (err) {
        report(err);
      }
    },
    flush: () => drain().catch(report),
    async shutdown() {
      closed = true;
      if (timer) clearInterval(timer);
      await drain().catch(report);
    },
    stats: () => ({ ...stats, pending: queue.length }),
  };
}

/** AgentEventSink that builds GenAI spans and hands finished spans to an exporter. */
export function otelSink(opts: GenAiSpanOptions & { exporter: SpanExporter }): AgentEventSink & { flush(): Promise<void>; builder: GenAiSpanBuilder } {
  const builder = new GenAiSpanBuilder({
    ...opts,
    onSpan: (span) => {
      opts.onSpan?.(span);
      opts.exporter.export([span]);
    },
  });
  const sink = ((e: AgentEvent) => {
    try {
      builder.handle(e);
      builder.drain();
      // Root session finished: push the batch out in the background.
      if (e.type === 'session.end' && (e.agentPath?.length ?? 1) <= 1) void opts.exporter.flush();
    } catch {
      /* never throw */
    }
  }) as AgentEventSink & { flush(): Promise<void>; builder: GenAiSpanBuilder };
  sink.flush = () => opts.exporter.flush();
  sink.builder = builder;
  return sink;
}
