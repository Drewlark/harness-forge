/**
 * Runners — the unit every orchestration topology composes.
 *
 * A `Runner` is `(input: string, ctx?: RunContext) => Promise<RunResult>`. It is
 * usually built from an AgentConfig (or a factory) with `agentRunner`, but any
 * function with that shape works, and every topology in `topologies.ts`
 * *returns* a Runner whose result extends RunResult. So topologies nest:
 * `pipeline([orchestratorWorkers(...), evaluatorOptimizer(...)])`.
 *
 * The RunContext threads the things fan-out must not silently multiply or drop
 * (research/08 §8.5, research/01 T13):
 *  - one AbortSignal to every branch (cancellation is never partial),
 *  - one BudgetPool shared by every session (a `budgetGovernor` on the pool is
 *    added to each agent), and branches are not started once it is exhausted,
 *  - a progress sink plus custom events on an optional parent session,
 *  - an optional environment override (forks for isolated writers) and a
 *    read-only flag that filters tools to `annotations.readOnly`.
 *
 * Also here: a small Semaphore, branch timing/cost bookkeeping, status
 * aggregation, carving a child BudgetPool from a parent pool, and `adoptFiles`
 * for copying a winning fork back into its base environment.
 */
import { budgetGovernor, BudgetPool, type BudgetLimits } from '../autonomy/budget.ts';
import { runAgent } from '../core/session.ts';
import type {
  AgentConfig,
  AgentEvent,
  AgentEventSink,
  Environment,
  HarnessPlugin,
  RunResult,
  RunStatus,
  SessionHandle,
  Tool,
  Usage,
  UsageTotals,
} from '../core/types.ts';
import { emptyTotals, newId } from '../core/util.ts';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TopologyEvent {
  topology: string;
  /** e.g. start, branch.start, branch.end, plan, round, select, end, degraded. */
  phase: string;
  label?: string;
  ts: number;
  data?: Record<string, unknown>;
}

export type ProgressSink = (event: TopologyEvent) => void;

export interface RunContext {
  signal?: AbortSignal;
  /** Shared budget across every session started under this context. */
  pool?: BudgetPool;
  progress?: ProgressSink;
  /** Agent event sinks attached to every session (journals, telemetry, UIs). */
  sinks?: AgentEventSink[];
  /** Environment override for this branch (e.g. a fork). */
  env?: Environment;
  /** Parent session: children get `config.parent` (agentPath/depth) and topology decisions are emitted on it. */
  parent?: SessionHandle;
  /** Branch label; nested labels are joined with "/". */
  label?: string;
  /** Restrict agents to tools annotated readOnly. */
  readOnly?: boolean;
}

export type Runner = (input: string, ctx?: RunContext) => Promise<RunResult>;

/** A topology is a Runner whose result carries extra detail. */
export type TopologyRunner<R extends RunResult> = (input: string, ctx?: RunContext) => Promise<R>;

export type AgentConfigFactory = AgentConfig | ((args: { input: string; ctx: RunContext }) => AgentConfig | Promise<AgentConfig>);

export interface BranchResult {
  label: string;
  input: string;
  result: RunResult;
  /** Text handed downstream: structured output as JSON when present, else finalText. */
  text: string;
  startedAt: number;
  durationMs: number;
  costUsd: number;
  /** Environment the branch ran in, when it was forked. */
  env?: Environment;
}

// ---------------------------------------------------------------------------
// Runners
// ---------------------------------------------------------------------------

/** Build a Runner from an AgentConfig or factory. Each call starts a fresh session. */
export function agentRunner(factory: AgentConfigFactory, opts: { name?: string } = {}): Runner {
  return async (input, ctx = {}) => {
    const base = typeof factory === 'function' ? await factory({ input, ctx }) : factory;
    return runAgent(applyRunContext(base, ctx, opts.name), input);
  };
}

const isReadOnlyTool = (t: Tool) => t.annotations?.readOnly === true;

/** Apply a RunContext (signal, pool, env, sinks, parent, read-only) to an AgentConfig. */
export function applyRunContext(cfg: AgentConfig, ctx: RunContext, name?: string): AgentConfig {
  const plugins: HarnessPlugin[] = (cfg.plugins ?? []).map((p) => (ctx.readOnly && p.tools ? { ...p, tools: p.tools.filter(isReadOnlyTool) } : p));
  // Do not also put a budgetGovernor on the same pool in the factory: usage would be counted twice.
  if (ctx.pool) plugins.push(budgetGovernor({ pool: ctx.pool }));
  const baseName = name ?? cfg.name ?? 'agent';
  const agentName = ctx.label ? `${baseName}#${ctx.label}` : baseName;
  return {
    ...cfg,
    name: agentName,
    env: ctx.env ?? cfg.env,
    tools: ctx.readOnly ? (cfg.tools ?? []).filter(isReadOnlyTool) : cfg.tools,
    plugins,
    sinks: [...(cfg.sinks ?? []), ...(ctx.sinks ?? [])],
    signal: anySignal(cfg.signal, ctx.signal),
    parent: ctx.parent ? { session: ctx.parent, name: agentName } : cfg.parent,
  };
}

// ---------------------------------------------------------------------------
// Branch bookkeeping
// ---------------------------------------------------------------------------

export function anySignal(...signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const present = signals.filter((s): s is AbortSignal => !!s);
  if (present.length <= 1) return present[0];
  return AbortSignal.any(present);
}

export function outputText(result: RunResult): string {
  if (result.output === undefined) return result.finalText;
  return typeof result.output === 'string' ? result.output : JSON.stringify(result.output, null, 2);
}

/** A RunResult for work that never started or failed outside a session. */
export function syntheticResult(status: RunStatus, reason: string, finalText = ''): RunResult {
  return { status, finalText, reason, turns: 0, epochs: 0, usage: emptyTotals(), durationMs: 0, sessionId: newId('synthetic') };
}

export function sumUsage(results: RunResult[]): UsageTotals {
  const t = emptyTotals();
  for (const r of results) {
    const u = r.usage;
    t.inputTokens += u.inputTokens;
    t.outputTokens += u.outputTokens;
    t.cacheReadTokens = (t.cacheReadTokens ?? 0) + (u.cacheReadTokens ?? 0);
    t.cacheWriteTokens = (t.cacheWriteTokens ?? 0) + (u.cacheWriteTokens ?? 0);
    t.reasoningTokens = (t.reasoningTokens ?? 0) + (u.reasoningTokens ?? 0);
    t.costUsd += u.costUsd;
    t.modelCalls += u.modelCalls;
    t.toolCalls += u.toolCalls;
  }
  return t;
}

/** Add side-call usage (judges, classifiers) to a totals object. */
export function addSideUsage(t: UsageTotals, u: Usage | undefined, costUsd = 0): void {
  if (!u) return;
  t.inputTokens += u.inputTokens;
  t.outputTokens += u.outputTokens;
  t.cacheReadTokens = (t.cacheReadTokens ?? 0) + (u.cacheReadTokens ?? 0);
  t.cacheWriteTokens = (t.cacheWriteTokens ?? 0) + (u.cacheWriteTokens ?? 0);
  t.costUsd += costUsd;
  t.modelCalls += 1;
}

const SEVERITY: RunStatus[] = ['aborted', 'budget_exceeded', 'error', 'refused', 'stuck', 'blocked', 'impossible', 'unverified', 'max_turns', 'deferred', 'stopped', 'completed'];

/** Most severe status among the inputs ('completed' when empty). */
export function worstStatus(statuses: RunStatus[]): RunStatus {
  let best = SEVERITY.length - 1;
  for (const s of statuses) best = Math.min(best, SEVERITY.indexOf(s) < 0 ? 2 : SEVERITY.indexOf(s));
  return SEVERITY[best];
}

/** Common RunResult fields for a topology result built from child results. */
export function baseResult(topology: string, results: RunResult[], startedAt: number): RunResult {
  return {
    status: 'completed',
    finalText: '',
    turns: results.reduce((a, r) => a + r.turns, 0),
    epochs: results.reduce((a, r) => a + r.epochs, 0),
    usage: sumUsage(results),
    durationMs: Date.now() - startedAt,
    sessionId: newId(topology.replace(/[^a-z]/gi, '').slice(0, 8) || 'topo'),
  };
}

export function emitProgress(ctx: RunContext, topology: string, phase: string, data?: Record<string, unknown>, label?: string): void {
  const ev: TopologyEvent = { topology, phase, ts: Date.now(), ...(label !== undefined ? { label } : {}), ...(data ? { data } : {}) };
  try {
    ctx.progress?.(ev);
  } catch {
    /* progress sinks must not break topologies */
  }
  if (ctx.parent) {
    const p = ctx.parent;
    p.emit({ type: 'custom', sessionId: p.id, agentPath: p.agentPath, ts: ev.ts, name: `topology.${topology}.${phase}`, data: ev } as AgentEvent);
  }
}

export function childLabel(ctx: RunContext, label: string): string {
  return ctx.label ? `${ctx.label}/${label}` : label;
}

/**
 * Run one branch with timing, cost, abort/budget pre-checks and progress events.
 * Never throws: failures become a RunResult with status 'error'.
 */
export async function runBranch(
  topology: string,
  label: string,
  runner: Runner,
  input: string,
  ctx: RunContext,
  extra: Partial<RunContext> = {},
): Promise<BranchResult> {
  const startedAt = Date.now();
  const finish = (result: RunResult): BranchResult => {
    const b: BranchResult = { label, input, result, text: outputText(result), startedAt, durationMs: Date.now() - startedAt, costUsd: result.usage.costUsd, ...(extra.env ? { env: extra.env } : {}) };
    emitProgress(ctx, topology, 'branch.end', { status: result.status, durationMs: b.durationMs, costUsd: b.costUsd, turns: result.turns }, label);
    return b;
  };
  if (ctx.signal?.aborted) return finish(syntheticResult('aborted', `aborted before branch ${label} started`));
  if (ctx.pool?.exhausted()) return finish(syntheticResult('budget_exceeded', `shared budget exhausted before branch ${label} started (${ctx.pool.describe()})`));
  emitProgress(ctx, topology, 'branch.start', undefined, label);
  try {
    const result = await runner(input, { ...ctx, ...extra, label: childLabel(ctx, extra.label ?? label) });
    return finish(result);
  } catch (e) {
    const aborted = ctx.signal?.aborted;
    return finish({ ...syntheticResult(aborted ? 'aborted' : 'error', (e as Error)?.message ?? String(e)), error: { message: (e as Error)?.message ?? String(e), stack: (e as Error)?.stack } });
  }
}

// ---------------------------------------------------------------------------
// Concurrency
// ---------------------------------------------------------------------------

export class Semaphore {
  readonly limit: number;
  private active = 0;
  private queue: Array<() => void> = [];

  constructor(limit: number) {
    this.limit = Math.max(1, Math.floor(limit));
  }

  get inUse(): number {
    return this.active;
  }

  get waiting(): number {
    return this.queue.length;
  }

  /** Resolves with a release function. Rejects if the signal aborts while waiting. */
  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    if (this.active < this.limit) {
      this.active++;
      return this.releaser();
    }
    await new Promise<void>((resolve, reject) => {
      const grant = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const i = this.queue.indexOf(grant);
        if (i >= 0) this.queue.splice(i, 1);
        reject(signal?.reason ?? new Error('aborted'));
      };
      this.queue.push(grant);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    return this.releaser(); // the slot was handed over by the releasing holder
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    };
  }
}

/** Bounded-concurrency map that preserves input order. After the first rejection no new items are started. */
export async function mapConcurrent<T, R>(items: T[], concurrency: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  let failed = false;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        out[i] = await fn(items[i], i);
      } catch (e) {
        failed = true; // the map rejects anyway: don't launch (and pay for) more work
        throw e;
      }
    }
  });
  await Promise.all(workers);
  return out;
}

// ---------------------------------------------------------------------------
// Budget carving
// ---------------------------------------------------------------------------

/** A child pool with its own limits whose spend also counts against (and is stopped by) the parent pool. */
export class CarvedBudgetPool extends BudgetPool {
  readonly parent: BudgetPool;

  constructor(parent: BudgetPool, limits: BudgetLimits) {
    super(limits);
    this.parent = parent;
  }

  recordModel(u: Usage, costUsd: number): void {
    super.recordModel(u, costUsd);
    this.parent.recordModel(u, costUsd);
  }

  recordTool(): void {
    super.recordTool();
    this.parent.recordTool();
  }

  worst(): { dimension: string; used: number; limit: number; ratio: number } | null {
    const own = super.worst();
    const up = this.parent.worst();
    if (!own) return up ? { ...up, dimension: `parent.${up.dimension}` } : null;
    if (up && up.ratio > own.ratio) return { ...up, dimension: `parent.${up.dimension}` };
    return own;
  }
}

/**
 * Carve a child pool: each limited dimension gets `fraction` (default 0.25) of what
 * remains in the parent, capped by explicit `limits`. Spend rolls up to the parent.
 */
export function carvePool(parent: BudgetPool, opts: { fraction?: number; limits?: BudgetLimits } = {}): CarvedBudgetPool {
  const f = Math.min(1, Math.max(0, opts.fraction ?? 0.25));
  const used = parent.usage();
  const remaining = (key: string, limit: number | undefined, integer: boolean): number | undefined => {
    if (!limit) return undefined;
    const v = Math.max(0, (limit - (used[key]?.used ?? 0)) * f);
    // A zero limit means "unlimited" to BudgetPool, so keep carved limits strictly positive.
    return integer ? Math.max(1, Math.floor(v)) : Math.max(1e-9, v);
  };
  const l = parent.limits;
  const carved: BudgetLimits = {
    maxCostUsd: remaining('costUsd', l.maxCostUsd, false),
    maxTokens: remaining('tokens', l.maxTokens, true),
    maxTurns: remaining('turns', l.maxTurns, true),
    maxToolCalls: remaining('toolCalls', l.maxToolCalls, true),
    maxWallClockMs: remaining('wallClockMs', l.maxWallClockMs, true),
  };
  for (const [k, v] of Object.entries(opts.limits ?? {}) as Array<[keyof BudgetLimits, number | undefined]>) {
    if (v === undefined) continue;
    carved[k] = carved[k] === undefined ? v : Math.min(carved[k]!, v);
  }
  return new CarvedBudgetPool(parent, carved);
}

// ---------------------------------------------------------------------------
// Environments
// ---------------------------------------------------------------------------

export async function forkEnvironment(env: Environment, label: string): Promise<Environment> {
  if (!env.fork) throw new Error(`environment ${env.kind} (${env.id}) cannot fork; use a worktree/memory environment or run branches without isolation`);
  return env.fork(label);
}

export function describeEnv(env: Environment): { id: string; kind: string; cwd: string; description?: string } {
  return { id: env.id, kind: env.kind, cwd: env.cwd, ...(env.describe ? { description: env.describe() } : {}) };
}

const DEFAULT_ADOPT_IGNORE = ['.git', 'node_modules', '.harness'];

async function walkFiles(env: Environment, dir: string, ignore: Set<string>, out: string[]): Promise<void> {
  let entries: Array<{ name: string; isDir: boolean }>;
  try {
    entries = await env.listDir(dir);
  } catch {
    return;
  }
  for (const e of entries) {
    if (ignore.has(e.name)) continue;
    const rel = dir === '.' ? e.name : `${dir}/${e.name}`;
    if (e.isDir) await walkFiles(env, rel, ignore, out);
    else out.push(rel);
  }
}

/**
 * Make `to` match `from` (write changed/new files, delete files missing from `from`).
 * Generic and O(files): fine for memory envs and small workspaces. For git
 * worktrees prefer a real merge gated by tests (research/08 §8.5).
 */
export async function adoptFiles(from: Environment, to: Environment, opts: { ignore?: string[]; deleteMissing?: boolean } = {}): Promise<{ written: string[]; deleted: string[] }> {
  const ignore = new Set(opts.ignore ?? DEFAULT_ADOPT_IGNORE);
  const src: string[] = [];
  const dst: string[] = [];
  await walkFiles(from, '.', ignore, src);
  await walkFiles(to, '.', ignore, dst);
  const written: string[] = [];
  const deleted: string[] = [];
  for (const p of src) {
    const content = await from.readFile(p);
    const existing = (await to.exists(p)) ? await to.readFile(p).catch(() => undefined) : undefined;
    if (existing !== content) {
      await to.writeFile(p, content);
      written.push(p);
    }
  }
  if (opts.deleteMissing ?? true) {
    const keep = new Set(src);
    for (const p of dst) {
      if (keep.has(p) || !to.deleteFile) continue;
      await to.deleteFile(p);
      deleted.push(p);
    }
  }
  return { written, deleted };
}
