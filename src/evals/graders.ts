/**
 * Graders — score one eval trial. Built directly on autonomy/verifiers.ts: every
 * `Verifier` is a valid `Grader`, and the wrappers below reuse `commandVerifier`,
 * `fileVerifier` and `llmJudgeVerifier` so in-session stop gates and after-the-fact
 * evals judge work the same way.
 *
 * Preference order (research/08 §6 step 3):
 *  1. outcome state checks (tests pass, file contents) — `commandGrader`, `fileContainsGrader`
 *  2. transcript constraint checks (no forbidden tools, turn limits, cost ceilings) —
 *     `trajectoryGrader`, `noDeniedCalls`, `maxTurns`, `neverCalledTool`, `costGrader`
 *  3. LLM rubric graders — `llmRubricGrader` (fresh-context judge; advisory: deterministic
 *     checks should override it, PROCTOR integrity rules)
 * "Grade what the agent produced, not the path it took" — use transcript graders for
 * explicit constraints only.
 *
 * Scoring: a trial passes when every `required` grader (default: all) passes; its score
 * is the weight-averaged grader score (score ?? pass?1:0). Graders never throw: a crash
 * becomes a failing result (runVerifiers semantics). Hidden test files passed to
 * `commandGrader({ files })` are written only at grading time so the agent cannot read
 * or tamper with them during the run.
 */
import type { AgentEvent, ModelProvider, RunResult } from '../core/types.ts';
import { commandVerifier, fileVerifier, llmJudgeVerifier, runVerifiers, type VerificationResult, type Verifier, type VerifyContext } from '../autonomy/verifiers.ts';
import { stableStringify, truncateMiddle } from '../core/util.ts';
import type { EvalTask } from './suite.ts';

export interface GradeContext extends VerifyContext {
  task: EvalTask;
  trial: number;
  result: RunResult;
  events: readonly AgentEvent[];
}

export type GraderKind = 'outcome' | 'transcript' | 'llm_rubric' | 'custom';

export interface Grader {
  name: string;
  cost?: 'cheap' | 'expensive';
  kind?: GraderKind;
  /** Weight in the trial score. Default 1. */
  weight?: number;
  /** Whether this grader gates pass/fail. Default true (false = contributes to score only). */
  required?: boolean;
  verify(ctx: GradeContext): Promise<VerificationResult>;
}

export interface GraderMeta {
  kind?: GraderKind;
  weight?: number;
  required?: boolean;
  name?: string;
}

/** Adapt any Verifier into a Grader with metadata. */
export function asGrader(v: Verifier | Grader, meta: GraderMeta = {}): Grader {
  return {
    name: meta.name ?? v.name,
    cost: v.cost,
    kind: meta.kind ?? (v as Grader).kind ?? 'custom',
    weight: meta.weight ?? (v as Grader).weight,
    required: meta.required ?? (v as Grader).required,
    verify: async (ctx) => {
      const r = await v.verify(ctx);
      return meta.name ? { ...r, name: meta.name } : r;
    },
  };
}

// ---------------------------------------------------------------------------
// Outcome graders
// ---------------------------------------------------------------------------

export interface CommandGraderOptions extends GraderMeta {
  command: string;
  cwd?: string;
  timeoutMs?: number;
  passWhen?: (r: { exitCode: number; stdout: string; stderr: string; timedOut?: boolean }) => boolean;
  score?: (r: { exitCode: number; stdout: string; stderr: string }) => number | undefined;
  hint?: string;
  /** Hidden files (e.g. tests) written into the environment right before the command runs. */
  files?: Record<string, string>;
}

/** Run a command in the trial environment; exit 0 passes (commandVerifier semantics). */
export function commandGrader(opts: CommandGraderOptions): Grader {
  const inner = commandVerifier({ name: opts.name, command: opts.command, cwd: opts.cwd, timeoutMs: opts.timeoutMs, passWhen: opts.passWhen, score: opts.score, hint: opts.hint });
  return {
    name: inner.name,
    cost: 'expensive',
    kind: opts.kind ?? 'outcome',
    weight: opts.weight,
    required: opts.required,
    async verify(ctx) {
      for (const [p, content] of Object.entries(opts.files ?? {})) await ctx.env.writeFile(p, content);
      return inner.verify(ctx);
    },
  };
}

/** File must exist and match `pattern` (string = RegExp source). */
export function fileContainsGrader(path: string, pattern: string | RegExp, meta: GraderMeta = {}): Grader {
  return asGrader(fileVerifier({ name: meta.name ?? `file:${path}~${pattern}`, mustExist: [path], contains: [{ path, pattern }] }), { kind: 'outcome', ...meta, name: undefined });
}

/** Full fileVerifier options (mustExist / mustNotExist / contains). */
export function filesGrader(opts: Parameters<typeof fileVerifier>[0] & GraderMeta): Grader {
  return asGrader(fileVerifier(opts), { kind: 'outcome', weight: opts.weight, required: opts.required });
}

export type OutputMatcher = RegExp | string | ((finalText: string, ctx: GradeContext) => boolean | number | { pass: boolean; score?: number; feedback?: string } | Promise<boolean | number | { pass: boolean; score?: number; feedback?: string }>);

/**
 * Grade the agent's final answer (or structured output when `useOutput`).
 * A function returning a number is a score; it passes when ≥ `threshold` (default 1).
 */
export function outputMatchGrader(matcher: OutputMatcher, opts: GraderMeta & { threshold?: number; useOutput?: boolean } = {}): Grader {
  const name = opts.name ?? (typeof matcher === 'function' ? 'output' : `output~${matcher}`);
  return {
    name,
    cost: 'cheap',
    kind: opts.kind ?? 'outcome',
    weight: opts.weight,
    required: opts.required,
    async verify(ctx) {
      const text = opts.useOutput ? stableStringify(ctx.result.output ?? null) : (ctx.result.finalText ?? ctx.finalText ?? '');
      if (typeof matcher !== 'function') {
        const re = typeof matcher === 'string' ? new RegExp(matcher) : matcher;
        const pass = re.test(text);
        return { name, pass, score: pass ? 1 : 0, feedback: pass ? `final answer matches ${re}` : `final answer does not match ${re}: ${truncateMiddle(text, 300).text}` };
      }
      const r = await matcher(text, ctx);
      if (typeof r === 'boolean') return { name, pass: r, score: r ? 1 : 0, feedback: r ? 'final answer accepted' : 'final answer rejected' };
      if (typeof r === 'number') {
        const pass = r >= (opts.threshold ?? 1);
        return { name, pass, score: r, feedback: `final answer score ${r}` };
      }
      return { name, pass: r.pass, score: r.score ?? (r.pass ? 1 : 0), feedback: r.feedback ?? (r.pass ? 'final answer accepted' : 'final answer rejected') };
    },
  };
}

// ---------------------------------------------------------------------------
// LLM rubric
// ---------------------------------------------------------------------------

export interface LlmRubricGraderOptions extends GraderMeta {
  provider: ModelProvider;
  model: string;
  rubric: string;
  /** Minimum judge score to pass. Default 0.8. */
  threshold?: number;
  /** Workspace files to include as evidence. */
  files?: string[];
  /** Include a compact list of tool calls. Default true. */
  includeToolCalls?: boolean;
  maxEvidenceChars?: number;
}

/** Fresh-context LLM judge (llmJudgeVerifier) with eval evidence: task, final answer, files, tool calls. */
export function llmRubricGrader(opts: LlmRubricGraderOptions): Grader {
  const judge = llmJudgeVerifier({
    name: opts.name ?? 'llm-rubric',
    provider: opts.provider,
    model: opts.model,
    rubric: opts.rubric,
    threshold: opts.threshold,
    maxEvidenceChars: opts.maxEvidenceChars,
    evidence: async (vctx) => {
      const ctx = vctx as GradeContext;
      const parts = [`## Task\n${ctx.task?.prompt ?? ''}`, `## Agent's final message\n${ctx.result?.finalText ?? ctx.finalText ?? ''}`, `## Run status\n${ctx.result?.status ?? 'unknown'}${ctx.result?.reason ? ` (${ctx.result.reason})` : ''}`];
      for (const f of opts.files ?? []) {
        const content = (await ctx.env.exists(f)) ? await ctx.env.readFile(f) : '(file does not exist)';
        parts.push(`## File: ${f}\n${truncateMiddle(content, 20_000).text}`);
      }
      if (opts.includeToolCalls ?? true) {
        const calls = (ctx.events ?? [])
          .filter((e): e is Extract<AgentEvent, { type: 'tool.end' }> => e.type === 'tool.end')
          .map((e) => `- ${e.call.name} ${truncateMiddle(JSON.stringify(e.call.input ?? null), 200).text}${e.denied ? ' [denied]' : e.result?.isError ? ' [error]' : ''}`);
        if (calls.length) parts.push(`## Tool calls (${calls.length})\n${calls.slice(-200).join('\n')}`);
      }
      return parts.join('\n\n');
    },
  });
  return { name: judge.name, cost: 'expensive', kind: 'llm_rubric', weight: opts.weight, required: opts.required, verify: (ctx) => judge.verify({ ...ctx, session: undefined }) };
}

// ---------------------------------------------------------------------------
// Transcript graders
// ---------------------------------------------------------------------------

export type TrajectoryCheck = (events: readonly AgentEvent[], ctx: GradeContext) => boolean | { pass: boolean; score?: number; feedback?: string } | Promise<boolean | { pass: boolean; score?: number; feedback?: string }>;

/** Transcript constraint check over the trial's events. */
export function trajectoryGrader(name: string, check: TrajectoryCheck, meta: Omit<GraderMeta, 'name'> = {}): Grader {
  return {
    name,
    cost: 'cheap',
    kind: meta.kind ?? 'transcript',
    weight: meta.weight,
    required: meta.required,
    async verify(ctx) {
      const r = await check(ctx.events ?? [], ctx);
      if (typeof r === 'boolean') return { name, pass: r, score: r ? 1 : 0, feedback: r ? `${name} satisfied` : `${name} violated` };
      return { name, pass: r.pass, score: r.score ?? (r.pass ? 1 : 0), feedback: r.feedback ?? (r.pass ? `${name} satisfied` : `${name} violated`) };
    },
  };
}

type ToolEnd = Extract<AgentEvent, { type: 'tool.end' }>;
const toolEnds = (events: readonly AgentEvent[], rootOnly = false) => events.filter((e): e is ToolEnd => e.type === 'tool.end' && (!rootOnly || (e.agentPath?.length ?? 1) <= 1));
const matches = (m: string | RegExp, name: string) => (typeof m === 'string' ? m === name : m.test(name));

/** No tool call was denied by policy. */
export function noDeniedCalls(meta: Omit<GraderMeta, 'name'> = {}): Grader {
  return trajectoryGrader('no-denied-calls', (events) => {
    const denied = toolEnds(events).filter((e) => e.denied);
    return { pass: denied.length === 0, feedback: denied.length ? `${denied.length} denied call(s): ${denied.map((d) => d.call.name).join(', ')}` : 'no denied calls' };
  }, meta);
}

/** The root session used at most `n` turns. */
export function maxTurns(n: number, meta: Omit<GraderMeta, 'name'> = {}): Grader {
  return trajectoryGrader(`max-turns<=${n}`, (_e, ctx) => ({ pass: (ctx.result?.turns ?? 0) <= n, feedback: `used ${ctx.result?.turns ?? 0} turns (limit ${n})` }), meta);
}

/** The agent never called a tool matching `tool` (any depth). */
export function neverCalledTool(tool: string | RegExp, meta: Omit<GraderMeta, 'name'> = {}): Grader {
  return trajectoryGrader(`never-called:${tool}`, (events) => {
    const hits = events.filter((e) => e.type === 'tool.start' && matches(tool, e.call.name)).length || toolEnds(events).filter((e) => matches(tool, e.call.name)).length;
    return { pass: hits === 0, feedback: hits ? `called forbidden tool ${tool} ${hits} time(s)` : `never called ${tool}` };
  }, meta);
}

/** The agent called a tool matching `tool` at least `min` times (default 1). */
export function mustCallTool(tool: string | RegExp, opts: Omit<GraderMeta, 'name'> & { min?: number } = {}): Grader {
  const min = opts.min ?? 1;
  return trajectoryGrader(`must-call:${tool}`, (events) => {
    const hits = toolEnds(events).filter((e) => matches(tool, e.call.name) && !e.denied).length;
    return { pass: hits >= min, feedback: `called ${tool} ${hits} time(s) (min ${min})` };
  }, opts);
}

/** At most `n` failing (non-denied) tool calls. */
export function maxToolErrors(n: number, meta: Omit<GraderMeta, 'name'> = {}): Grader {
  return trajectoryGrader(`max-tool-errors<=${n}`, (events) => {
    const errors = toolEnds(events).filter((e) => e.result?.isError && !e.denied).length;
    return { pass: errors <= n, feedback: `${errors} tool error(s) (limit ${n})` };
  }, meta);
}

/** Trial cost must not exceed `maxUsd`. */
export function costGrader(maxUsd: number, meta: Omit<GraderMeta, 'name'> = {}): Grader {
  return trajectoryGrader(`cost<=$${maxUsd}`, (_e, ctx) => {
    const cost = ctx.result?.usage?.costUsd ?? 0;
    return { pass: cost <= maxUsd, score: cost <= maxUsd ? 1 : Math.max(0, maxUsd / cost), feedback: `cost $${cost.toFixed(4)} (limit $${maxUsd})` };
  }, meta);
}

/** Run status must be one of `allowed` (default: completed). */
export function statusGrader(allowed: RunResult['status'][] = ['completed'], meta: Omit<GraderMeta, 'name'> = {}): Grader {
  return trajectoryGrader(`status:${allowed.join('|')}`, (_e, ctx) => ({ pass: allowed.includes(ctx.result?.status), feedback: `run status ${ctx.result?.status}${ctx.result?.reason ? ` (${ctx.result.reason})` : ''}` }), { kind: 'outcome', ...meta });
}

// ---------------------------------------------------------------------------
// Running & combining
// ---------------------------------------------------------------------------

export interface GradedResult extends VerificationResult {
  kind: GraderKind;
  weight: number;
  required: boolean;
}

/** Run all graders in declaration order; crashes and timeouts become failures. */
export async function runGraders(graders: readonly Grader[], ctx: GradeContext, opts: { timeoutMs?: number } = {}): Promise<GradedResult[]> {
  const out: GradedResult[] = [];
  for (const g of graders) {
    const t = Date.now();
    let r: VerificationResult;
    // Per-grader signal so a timeout actually stops the grader's work (commands get killed), not just stops waiting.
    const ac = new AbortController();
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, ac.signal]) : ac.signal;
    try {
      const run = runVerifiers([g], { ...ctx, signal }, 'all').then((rs) => rs[0]);
      r = opts.timeoutMs ? await withTimeout(run, opts.timeoutMs, g.name, ac) : await run;
    } catch (e) {
      r = { name: g.name, pass: false, score: 0, feedback: `grader ${g.name} failed: ${(e as Error)?.message ?? e}` };
    }
    out.push({ ...r, durationMs: r.durationMs ?? Date.now() - t, kind: g.kind ?? 'custom', weight: g.weight ?? 1, required: g.required ?? true });
  }
  return out;
}

/** On timeout, aborts `ac` and gives the grader a short grace period to wind down before rejecting. */
async function withTimeout<T>(p: Promise<T>, ms: number, label: string, ac: AbortController, graceMs = 5_000): Promise<T> {
  const timedOut = Symbol('timeout');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sleep = (t: number) => new Promise<typeof timedOut>((resolve) => (timer = setTimeout(() => resolve(timedOut), t)));
  try {
    const r = await Promise.race([p, sleep(ms)]);
    if (r !== timedOut) return r as T;
    clearTimeout(timer);
    ac.abort(`grader timed out after ${ms}ms`);
    await Promise.race([p.catch(() => {}), sleep(graceMs)]);
    throw new Error(`timed out after ${ms}ms (${label})`);
  } finally {
    clearTimeout(timer);
  }
}

/** pass = all required graders pass (no graders → run completed); score = weighted mean. */
export function combineGrades(results: readonly GradedResult[], result?: RunResult): { pass: boolean; score: number } {
  if (!results.length) {
    const pass = result?.status === 'completed';
    return { pass, score: pass ? 1 : 0 };
  }
  const required = results.filter((r) => r.required);
  const pass = required.length ? required.every((r) => r.pass) : results.every((r) => r.pass);
  const totalW = results.reduce((a, r) => a + r.weight, 0);
  const score = totalW > 0 ? results.reduce((a, r) => a + r.weight * clamp01(r.score ?? (r.pass ? 1 : 0)), 0) / totalW : pass ? 1 : 0;
  return { pass, score };
}

function clamp01(x: number): number {
  return Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0;
}
