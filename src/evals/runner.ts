/**
 * runEval — run a harness over a suite: tasks × trials, fresh isolated environment per
 * trial, graders after each run, full event record per trial.
 *
 * Why (research/08 §6): harness changes must be measured, not eyeballed — k ≥ 3 trials
 * for development and 5–10 for release decisions; container-per-trial clean state
 * (leftover files cause correlated failures); infra errors reported separately from
 * agent failures; a vector of metrics (success, pass^k, cost per success, tokens,
 * latency) instead of one scalar; and stored trajectories for failure analysis.
 *
 * Semantics:
 *  - `harness(task, env, info)` is called once PER TRIAL and returns an AgentConfig
 *    (env optional — defaults to the trial env). Create stateful things (providers with
 *    scripts, budget pools) inside the factory.
 *  - Environment: task.env ('memory' default, 'local-temp', or factory), else
 *    `envFactory`; task.files are written, then task.setup(env) runs. Temp dirs are
 *    removed and environments disposed after grading.
 *  - Failures while creating the environment or running setup are `infraError` trials
 *    (status 'infra_error'), excluded from success denominators by default. Harness
 *    factory / session construction failures count as agent-side 'error'.
 *  - Per-trial wall clock: task.timeoutMs ?? opts.timeoutMs (default 10 min) → aborts
 *    the session (status 'aborted'). `budgetPerTrial` adds a budgetGovernor plugin.
 *  - Events are collected in memory per trial (and to `journalDir/<harness>/<task>.tN.jsonl`
 *    via jsonlJournal when set); graders see them via GradeContext.events.
 *  - pass = all required graders pass; score = weighted grader mean (graders.ts). With
 *    `requireFinished`, aborted/errored trials fail regardless of graders.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Session } from '../core/session.ts';
import type { AgentConfig, AgentEvent, AgentEventSink, Environment, RunResult, RunStatus } from '../core/types.ts';
import { emptyTotals, pMap } from '../core/util.ts';
import { MemoryEnvironment } from '../env/memory.ts';
import { LocalEnvironment } from '../env/local.ts';
import { budgetGovernor, type BudgetLimits } from '../autonomy/budget.ts';
import { jsonlJournal } from '../autonomy/journal.ts';
import { combineGrades, runGraders, type GradedResult } from './graders.ts';
import { summarizeTrials, UNFINISHED_STATUSES, type EvalSummary } from './stats.ts';
import type { EvalSuite, EvalTask } from './suite.ts';

export interface TrialInfo {
  task: EvalTask;
  /** 0-based trial index. */
  trial: number;
  signal: AbortSignal;
  harnessName?: string;
}

export type HarnessConfig = Omit<AgentConfig, 'env'> & { env?: Environment };
export type HarnessFactory = (task: EvalTask, env: Environment, info: TrialInfo) => HarnessConfig | Promise<HarnessConfig>;

export interface RunEvalOptions {
  suite: EvalSuite;
  harness: HarnessFactory;
  harnessName?: string;
  /** Trials per task. Default 3. */
  trials?: number;
  /** Concurrent trials. Default 4. */
  concurrency?: number;
  /** Environment factory for tasks without an explicit `env`. Default: MemoryEnvironment. */
  envFactory?: (task: EvalTask, trial: number) => Environment | Promise<Environment>;
  budgetPerTrial?: BudgetLimits;
  /** Extra sinks attached to every trial session (e.g. consoleSink, otelSink). */
  sinks?: AgentEventSink[];
  /** Write each trial's events as JSONL under this directory. */
  journalDir?: string;
  /** Per-trial wall clock unless the task sets timeoutMs. Default 600_000. */
  timeoutMs?: number;
  graderTimeoutMs?: number;
  /** Keep events on TrialResult after grading. Default true. */
  keepEvents?: boolean;
  signal?: AbortSignal;
  onTrial?: (t: TrialResult) => void | Promise<void>;
  stats?: { ks?: number[]; seed?: number; iterations?: number; includeInfraErrors?: boolean };
  /**
   * Count trials that timed out or crashed (status aborted/error) as failures even when the
   * graders pass the workspace they left. Default false: graders decide, and reports show
   * unfinished trials separately.
   */
  requireFinished?: boolean;
}

export interface TrialResult {
  taskId: string;
  trial: number;
  harness?: string;
  pass: boolean;
  score: number;
  status: RunStatus | 'infra_error';
  reason?: string;
  infraError: boolean;
  costUsd: number;
  /** Agent run wall clock (excludes grading). */
  durationMs: number;
  gradingMs: number;
  turns: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  toolCalls: number;
  graders: GradedResult[];
  finalText: string;
  error?: string;
  sessionId?: string;
  tags?: string[];
  result?: RunResult;
  events: AgentEvent[];
}

export interface EvalResults {
  suite: string;
  harness?: string;
  trialsPerTask: number;
  startedAt: number;
  durationMs: number;
  trials: TrialResult[];
  summary: EvalSummary;
}

function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 80) || 'x';
}

async function createEnv(task: EvalTask, trial: number, opts: RunEvalOptions): Promise<{ env: Environment; cleanup: () => Promise<void> }> {
  const writeFiles = async (env: Environment) => {
    for (const [p, content] of Object.entries(task.files ?? {})) await env.writeFile(p, content);
  };
  const factory = typeof task.env === 'function' ? task.env : task.env === undefined ? opts.envFactory : undefined;
  if (factory) {
    const env = await factory(task, trial);
    await writeFiles(env);
    return { env, cleanup: () => env.dispose() };
  }
  if (task.env === 'local-temp') {
    const dir = await mkdtemp(path.join(os.tmpdir(), `hforge-eval-${safeName(task.id)}-`));
    const env = new LocalEnvironment({ cwd: dir });
    const cleanup = async () => {
      await env.dispose().catch(() => {});
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    };
    try {
      await writeFiles(env);
    } catch (e) {
      await cleanup();
      throw e;
    }
    return { env, cleanup };
  }
  const env = new MemoryEnvironment(task.files ?? {});
  return { env, cleanup: () => env.dispose() };
}

function blankResult(status: RunStatus, reason: string): RunResult {
  return { status, reason, finalText: '', turns: 0, epochs: 0, usage: emptyTotals(), durationMs: 0, sessionId: 'none' };
}

export async function runTrial(task: EvalTask, trial: number, opts: RunEvalOptions): Promise<TrialResult> {
  const events: AgentEvent[] = [];
  const base = { taskId: task.id, trial, harness: opts.harnessName, tags: task.tags };
  const infra = (reason: string, status: RunStatus | 'infra_error' = 'infra_error'): TrialResult => ({
    ...base,
    pass: false,
    score: 0,
    status,
    reason,
    infraError: true,
    costUsd: 0,
    durationMs: 0,
    gradingMs: 0,
    turns: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    toolCalls: 0,
    graders: [],
    finalText: '',
    error: reason,
    events,
  });
  if (opts.signal?.aborted) return infra('eval aborted before trial started', 'aborted');

  let env: Environment;
  let cleanup: () => Promise<void>;
  try {
    ({ env, cleanup } = await createEnv(task, trial, opts));
  } catch (e) {
    return infra(`environment creation failed: ${(e as Error)?.message ?? e}`);
  }

  try {
    try {
      await task.setup?.(env);
    } catch (e) {
      return infra(`task setup failed: ${(e as Error)?.message ?? e}`);
    }

    const ac = new AbortController();
    const timeoutMs = task.timeoutMs ?? opts.timeoutMs ?? 600_000;
    const info: TrialInfo = { task, trial, signal: ac.signal, harnessName: opts.harnessName };
    const onOuter = () => ac.abort(`eval aborted`);
    opts.signal?.addEventListener('abort', onOuter, { once: true });
    const timer = setTimeout(() => ac.abort(`trial timed out after ${timeoutMs}ms`), timeoutMs);
    const started = Date.now();
    let result: RunResult;
    let agentEnv = env;
    try {
      const cfg = await opts.harness(task, env, info);
      agentEnv = cfg.env ?? env;
      const journal = opts.journalDir ? [jsonlJournal(path.join(opts.journalDir, safeName(opts.harnessName ?? opts.suite.name), `${safeName(task.id)}.t${trial}.jsonl`))] : [];
      const config: AgentConfig = {
        ...cfg,
        env: agentEnv,
        plugins: [...(cfg.plugins ?? []), ...(opts.budgetPerTrial ? [budgetGovernor(opts.budgetPerTrial)] : [])],
        sinks: [...(cfg.sinks ?? []), (e) => void events.push(e), ...(opts.sinks ?? []), ...journal],
        signal: cfg.signal ? AbortSignal.any([cfg.signal, ac.signal]) : ac.signal,
      };
      result = await new Session(config).run(task.prompt);
    } catch (e) {
      result = { ...blankResult('error', `harness failed to start: ${(e as Error)?.message ?? e}`), error: { message: (e as Error)?.message ?? String(e) } };
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onOuter);
    }
    const durationMs = Date.now() - started;

    const gStart = Date.now();
    const graded = await runGraders(task.graders, { env: agentEnv, finalText: result.finalText, task, trial, result, events, signal: opts.signal }, { timeoutMs: opts.graderTimeoutMs });
    const grade = combineGrades(graded, result);
    const unfinished = opts.requireFinished && UNFINISHED_STATUSES.has(result.status);
    const pass = grade.pass && !unfinished;
    const score = unfinished ? 0 : grade.score;
    const u = result.usage ?? emptyTotals();
    return {
      ...base,
      pass,
      score,
      status: result.status,
      reason: result.reason,
      infraError: false,
      costUsd: u.costUsd ?? 0,
      durationMs,
      gradingMs: Date.now() - gStart,
      turns: result.turns,
      tokens: { input: u.inputTokens ?? 0, output: u.outputTokens ?? 0, cacheRead: u.cacheReadTokens ?? 0, cacheWrite: u.cacheWriteTokens ?? 0 },
      toolCalls: u.toolCalls ?? 0,
      graders: graded,
      finalText: result.finalText,
      error: result.error?.message,
      sessionId: result.sessionId,
      result,
      events: opts.keepEvents === false ? [] : events,
    };
  } finally {
    await cleanup().catch(() => {});
  }
}

export async function runEval(opts: RunEvalOptions): Promise<EvalResults> {
  const trials = Math.max(1, opts.trials ?? 3);
  const startedAt = Date.now();
  const jobs = opts.suite.tasks.flatMap((task) => Array.from({ length: trials }, (_, trial) => ({ task, trial })));
  const results = await pMap(
    jobs,
    async ({ task, trial }) => {
      const r = await runTrial(task, trial, opts);
      try {
        await opts.onTrial?.(r);
      } catch {
        /* progress callbacks must not fail the eval */
      }
      return r;
    },
    Math.max(1, opts.concurrency ?? 4),
  );
  return {
    suite: opts.suite.name,
    harness: opts.harnessName,
    trialsPerTask: trials,
    startedAt,
    durationMs: Date.now() - startedAt,
    trials: results,
    summary: summarizeTrials(results, opts.stats),
  };
}
