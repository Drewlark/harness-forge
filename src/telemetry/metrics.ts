/**
 * MetricsCollector — per-session run metrics computed from the AgentEvent stream.
 *
 * Why: "report a vector, never a single scalar" (research/08 §6 step 5): success is
 * not enough; cost, tokens (input/cached/output), p50/p95 latency, tool calls and
 * tool-error rate, and intervention counts are what separate harnesses with equal
 * accuracy (HAL: 9× cost for ~2pp). Cache hit rate is tracked explicitly because it
 * is the dominant cost lever for long agent loops (docs/ARCHITECTURE.md invariant 1).
 *
 * Semantics:
 *  - One `SessionMetrics` per sessionId (subagents are separate sessions; `totals()`
 *    aggregates across all of them, `rootOnly` restricts to depth 0).
 *  - Tokens/cost accumulate from `model.response` and `custom:side-call` events; when
 *    `session.end` arrives its `RunResult.usage` is authoritative and replaces them.
 *  - cacheHitRate = cacheRead / (input + cacheRead + cacheWrite).
 *  - toolErrorRate = tool errors / executed (non-denied) tool calls.
 *  - stopGateBlocks = `stop` hooks that returned `block`; denials = `tool.end.denied`;
 *    stuckEvents = `custom:stuck`; budgetWarnings = `budget*` hooks adding context or
 *    stopping with `budget_exceeded`.
 *  - Use `collector.sink` as an `AgentEventSink`. It never throws.
 */
import type { AgentEvent, AgentEventSink, RunStatus, Usage } from '../core/types.ts';
import { cacheHitRate, summarizeLatency, type LatencySummary } from './util.ts';

/** Token counters (cost is tracked separately). */
type TokenUsage = Required<Omit<Usage, 'costUsd'>>;

export interface ToolMetrics {
  calls: number;
  errors: number;
  denied: number;
  totalMs: number;
  durations: number[];
}

export interface TokenTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
  total: number;
}

export interface SessionMetrics {
  sessionId: string;
  agentPath: string[];
  status?: RunStatus;
  reason?: string;
  startedAt?: number;
  endedAt?: number;
  durationMs?: number;
  turns: number;
  epochs: number;
  modelCalls: number;
  sideCalls: number;
  toolCalls: number;
  toolErrors: number;
  toolErrorRate: number;
  toolsByName: Record<string, Omit<ToolMetrics, 'durations'> & { avgMs: number; p95Ms: number }>;
  tokens: TokenTotals;
  cacheHitRate: number;
  costUsd: number;
  models: string[];
  latency: { model: LatencySummary; tool: LatencySummary };
  compactions: number;
  stopGateBlocks: number;
  hookBlocks: number;
  stuckEvents: number;
  denials: number;
  budgetWarnings: number;
  errors: number;
  warnings: number;
  degraded: number;
}

export interface MetricsSnapshot {
  sessions: SessionMetrics[];
  totals: Omit<SessionMetrics, 'sessionId' | 'agentPath' | 'status' | 'reason'> & { sessions: number };
}

interface MutableSession {
  sessionId: string;
  agentPath: string[];
  status?: RunStatus;
  reason?: string;
  startedAt?: number;
  endedAt?: number;
  lastTs?: number;
  durationMs?: number;
  turns: number;
  epochs: number;
  modelCalls: number;
  sideCalls: number;
  usage: TokenUsage;
  costUsd: number;
  models: Set<string>;
  modelLatency: number[];
  tools: Map<string, ToolMetrics>;
  compactions: number;
  stopGateBlocks: number;
  hookBlocks: number;
  stuckEvents: number;
  denials: number;
  budgetWarnings: number;
  errors: number;
  warnings: number;
  degraded: number;
}

function emptyUsage(): TokenUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 };
}

export interface MetricsCollectorOptions {
  /** Ignore events from subagents (agentPath.length > 1). Default false. */
  rootOnly?: boolean;
}

export class MetricsCollector {
  private readonly byId = new Map<string, MutableSession>();
  private readonly opts: MetricsCollectorOptions;
  /** Bound event sink: `sinks: [collector.sink]`. */
  readonly sink: AgentEventSink;

  constructor(opts: MetricsCollectorOptions = {}) {
    this.opts = opts;
    this.sink = (e) => this.record(e);
  }

  reset(): void {
    this.byId.clear();
  }

  record(e: AgentEvent): void {
    try {
      this.apply(e);
    } catch {
      /* metrics must never break the loop */
    }
  }

  private get(e: AgentEvent): MutableSession {
    let s = this.byId.get(e.sessionId);
    if (!s) {
      s = {
        sessionId: e.sessionId,
        agentPath: e.agentPath ?? [],
        turns: 0,
        epochs: 1,
        modelCalls: 0,
        sideCalls: 0,
        usage: emptyUsage(),
        costUsd: 0,
        models: new Set(),
        modelLatency: [],
        tools: new Map(),
        compactions: 0,
        stopGateBlocks: 0,
        hookBlocks: 0,
        stuckEvents: 0,
        denials: 0,
        budgetWarnings: 0,
        errors: 0,
        warnings: 0,
        degraded: 0,
      };
      this.byId.set(e.sessionId, s);
    }
    return s;
  }

  private apply(e: AgentEvent): void {
    if (!e || typeof e !== 'object' || typeof e.sessionId !== 'string') return;
    if (this.opts.rootOnly && (e.agentPath?.length ?? 1) > 1) return;
    const s = this.get(e);
    if (typeof e.ts === 'number') {
      s.startedAt ??= e.ts;
      s.lastTs = e.ts;
    }
    switch (e.type) {
      case 'session.start':
        s.startedAt = e.ts;
        break;
      case 'turn.start':
        s.turns = Math.max(s.turns, e.turn);
        break;
      case 'model.response':
        s.modelCalls++;
        addUsage(s.usage, e.usage);
        s.costUsd += e.costUsd ?? 0;
        if (e.model) s.models.add(e.model);
        if (typeof e.latencyMs === 'number') s.modelLatency.push(e.latencyMs);
        break;
      case 'tool.end': {
        const name = e.call?.name ?? '(unknown)';
        let t = s.tools.get(name);
        if (!t) s.tools.set(name, (t = { calls: 0, errors: 0, denied: 0, totalMs: 0, durations: [] }));
        t.calls++;
        if (e.denied) {
          t.denied++;
          s.denials++;
        } else {
          if (e.result?.isError) t.errors++;
          t.totalMs += e.durationMs ?? 0;
          t.durations.push(e.durationMs ?? 0);
        }
        break;
      }
      case 'hook': {
        const o = e.outcome ?? {};
        if (o.decision === 'block') {
          s.hookBlocks++;
          if (e.event === 'stop') s.stopGateBlocks++;
        }
        const isBudget = /budget/i.test(e.hook ?? '') || e.event === 'budget.warning' || e.event === 'budget.exceeded';
        if (isBudget && (o.addContext || o.stopSession)) s.budgetWarnings++;
        if (e.event === 'degraded') s.degraded++;
        break;
      }
      case 'compact':
        s.compactions++;
        s.epochs = Math.max(s.epochs, (e.epoch ?? 0) + 1);
        break;
      case 'custom':
        if (e.name === 'stuck') s.stuckEvents++;
        else if (e.name === 'degraded') s.degraded++;
        else if (e.name === 'side-call') {
          const d = (e.data ?? {}) as { usage?: Usage; costUsd?: number; model?: string };
          s.modelCalls++;
          s.sideCalls++;
          if (d.usage) addUsage(s.usage, d.usage);
          s.costUsd += d.costUsd ?? 0;
        }
        break;
      case 'log':
        if (e.level === 'error') s.errors++;
        else if (e.level === 'warn') s.warnings++;
        break;
      case 'session.end': {
        const r = e.result;
        s.endedAt = e.ts;
        if (!r) break;
        s.status = r.status;
        s.reason = r.reason;
        s.turns = Math.max(s.turns, r.turns ?? 0);
        s.epochs = Math.max(s.epochs, r.epochs ?? 1);
        s.durationMs = r.durationMs;
        if (r.usage) {
          s.usage = {
            inputTokens: r.usage.inputTokens ?? 0,
            outputTokens: r.usage.outputTokens ?? 0,
            cacheReadTokens: r.usage.cacheReadTokens ?? 0,
            cacheWriteTokens: r.usage.cacheWriteTokens ?? 0,
            reasoningTokens: r.usage.reasoningTokens ?? 0,
          };
          s.costUsd = r.usage.costUsd ?? s.costUsd;
          s.modelCalls = r.usage.modelCalls ?? s.modelCalls;
        }
        break;
      }
    }
  }

  session(sessionId: string): SessionMetrics | undefined {
    const s = this.byId.get(sessionId);
    return s ? finalize(s) : undefined;
  }

  sessions(): SessionMetrics[] {
    return [...this.byId.values()].map(finalize);
  }

  /** Aggregate across sessions (optionally only root sessions). */
  totals(opts: { rootOnly?: boolean } = {}): MetricsSnapshot['totals'] {
    const list = [...this.byId.values()].filter((s) => !opts.rootOnly || s.agentPath.length <= 1);
    const merged: MutableSession = {
      sessionId: '*',
      agentPath: [],
      turns: 0,
      epochs: 0,
      modelCalls: 0,
      sideCalls: 0,
      usage: emptyUsage(),
      costUsd: 0,
      models: new Set(),
      modelLatency: [],
      tools: new Map(),
      compactions: 0,
      stopGateBlocks: 0,
      hookBlocks: 0,
      stuckEvents: 0,
      denials: 0,
      budgetWarnings: 0,
      errors: 0,
      warnings: 0,
      degraded: 0,
    };
    let minStart = Infinity;
    let maxEnd = -Infinity;
    for (const s of list) {
      for (const k of ['turns', 'epochs', 'modelCalls', 'sideCalls', 'compactions', 'stopGateBlocks', 'hookBlocks', 'stuckEvents', 'denials', 'budgetWarnings', 'errors', 'warnings', 'degraded'] as const) {
        merged[k] += s[k];
      }
      addUsage(merged.usage, s.usage);
      merged.costUsd += s.costUsd;
      s.models.forEach((m) => merged.models.add(m));
      merged.modelLatency.push(...s.modelLatency);
      for (const [name, t] of s.tools) {
        const m = merged.tools.get(name) ?? { calls: 0, errors: 0, denied: 0, totalMs: 0, durations: [] };
        m.calls += t.calls;
        m.errors += t.errors;
        m.denied += t.denied;
        m.totalMs += t.totalMs;
        m.durations.push(...t.durations);
        merged.tools.set(name, m);
      }
      if (s.startedAt !== undefined) minStart = Math.min(minStart, s.startedAt);
      const end = s.endedAt ?? s.lastTs;
      if (end !== undefined) maxEnd = Math.max(maxEnd, end);
    }
    const f = finalize(merged);
    const { sessionId: _a, agentPath: _b, status: _c, reason: _d, ...rest } = f;
    return {
      ...rest,
      startedAt: Number.isFinite(minStart) ? minStart : undefined,
      endedAt: Number.isFinite(maxEnd) ? maxEnd : undefined,
      durationMs: Number.isFinite(minStart) && Number.isFinite(maxEnd) ? maxEnd - minStart : undefined,
      sessions: list.length,
    };
  }

  /** JSON-serializable snapshot of all sessions plus totals. */
  snapshot(): MetricsSnapshot {
    return JSON.parse(JSON.stringify({ sessions: this.sessions(), totals: this.totals() }));
  }
}

function addUsage(t: TokenUsage, u: Partial<Usage> | undefined): void {
  if (!u) return;
  t.inputTokens += u.inputTokens ?? 0;
  t.outputTokens += u.outputTokens ?? 0;
  t.cacheReadTokens += u.cacheReadTokens ?? 0;
  t.cacheWriteTokens += u.cacheWriteTokens ?? 0;
  t.reasoningTokens += u.reasoningTokens ?? 0;
}

function finalize(s: MutableSession): SessionMetrics {
  const toolsByName: SessionMetrics['toolsByName'] = {};
  let toolCalls = 0;
  let toolErrors = 0;
  let executed = 0;
  const allDurations: number[] = [];
  for (const [name, t] of [...s.tools.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const lat = summarizeLatency(t.durations);
    toolsByName[name] = { calls: t.calls, errors: t.errors, denied: t.denied, totalMs: t.totalMs, avgMs: lat.mean, p95Ms: lat.p95 };
    toolCalls += t.calls;
    toolErrors += t.errors;
    executed += t.calls - t.denied;
    allDurations.push(...t.durations);
  }
  const u = s.usage;
  return {
    sessionId: s.sessionId,
    agentPath: s.agentPath,
    status: s.status,
    reason: s.reason,
    startedAt: s.startedAt,
    endedAt: s.endedAt,
    durationMs: s.durationMs ?? (s.startedAt !== undefined && (s.endedAt ?? s.lastTs) !== undefined ? (s.endedAt ?? s.lastTs)! - s.startedAt : undefined),
    turns: s.turns,
    epochs: s.epochs,
    modelCalls: s.modelCalls,
    sideCalls: s.sideCalls,
    toolCalls,
    toolErrors,
    toolErrorRate: executed > 0 ? toolErrors / executed : 0,
    toolsByName,
    tokens: {
      input: u.inputTokens,
      output: u.outputTokens,
      cacheRead: u.cacheReadTokens,
      cacheWrite: u.cacheWriteTokens,
      reasoning: u.reasoningTokens,
      total: u.inputTokens + u.outputTokens + u.cacheReadTokens + u.cacheWriteTokens,
    },
    cacheHitRate: cacheHitRate(u),
    costUsd: s.costUsd,
    models: [...s.models],
    latency: { model: summarizeLatency(s.modelLatency), tool: summarizeLatency(allDurations) },
    compactions: s.compactions,
    stopGateBlocks: s.stopGateBlocks,
    hookBlocks: s.hookBlocks,
    stuckEvents: s.stuckEvents,
    denials: s.denials,
    budgetWarnings: s.budgetWarnings,
    errors: s.errors,
    warnings: s.warnings,
    degraded: s.degraded,
  };
}

/** Convenience: compute a snapshot from a finished event list. */
export function metricsFromEvents(events: readonly AgentEvent[], opts: MetricsCollectorOptions = {}): MetricsSnapshot {
  const c = new MetricsCollector(opts);
  for (const e of events) c.record(e);
  return c.snapshot();
}
