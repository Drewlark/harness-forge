/**
 * CLI outer loop — src/autonomy/outer-loop.ts with a headless agent CLI as the episode engine.
 *
 *   while budget && !done:
 *     task   = tasks.next()                          (same TaskSource contract as the in-process loop)
 *     result = runner(prompt)                        (fresh `claude -p` / `codex exec` context per episode)
 *     integrity verifiers → git rollback to last green on violation
 *     task verifiers → commit on green, retry with findings / park on red
 *     no tasks left → objective verifiers → done, or failures become new tasks
 *
 * Why: research/02 §6.2–6.3 — the OuterLoopDriver owns durability, budgets and recovery; the
 * InnerTurnLoop can be any backend (`claude -p`, `codex exec`, or harness-forge's Session). The
 * production CLIs bring their own tuned tools and prompts; harness-forge keeps truth (verifiers run
 * by the harness, never agent prose), budgets (dollars from each episode's RunResult, wall clock),
 * parking, a consecutive-failure circuit breaker (ralph-orchestrator default 5) and the kill file.
 * Pair with a Claude Code overlay (hooks) for in-episode stop gates and integrity guards.
 *
 * Differences from runOuterLoop: no in-process plugins/budget governor — the remaining dollar and
 * wall-clock budget are handed to the runner (`maxBudgetUsd` → `--max-budget-usd`, `timeoutMs`), and
 * usage is accounted after each episode. An AbortSignal ends the loop with status 'killed'.
 */
import type { AgentEventSink, Environment, RunResult } from '../core/types.ts';
import { BudgetPool } from '../autonomy/budget.ts';
import { gitCommitAll, gitHead, gitRollback, gitTag, isGitRepo } from '../autonomy/checkpoint.ts';
import type { EpisodeContext, EpisodeRecord, OuterLoopResult, OuterLoopStatus, TaskItem, TaskSource } from '../autonomy/outer-loop.ts';
import { runVerifiers, type Verifier } from '../autonomy/verifiers.ts';
import type { CliRunner } from './process.ts';

export interface CliOuterLoopOptions {
  /** Episode engine, e.g. claudeCodeRunner({ permissionMode: 'acceptEdits' }). */
  runner: CliRunner;
  /** Workspace: verifiers, git and the kill file use it; the runner runs in env.cwd. */
  env: Environment;
  prompt: (ctx: EpisodeContext) => string;
  tasks?: TaskSource;
  taskVerifiers?: Verifier[];
  goalVerifiers?: Verifier[];
  integrity?: Verifier[];
  git?: { commit?: boolean; rollbackOnIntegrityFailure?: boolean; tagGreen?: string };
  budget?: BudgetPool;
  maxEpisodes?: number;
  /** Park a task after this many failed attempts. Default 3. */
  parkAfter?: number;
  /** Circuit breaker. Default 5. */
  maxConsecutiveFailures?: number;
  killFile?: string;
  /** Per-episode wall clock. Default 45 min (min'd with the pool's remaining wall clock). */
  episodeTimeoutMs?: number;
  /** Per-episode dollar cap (min'd with the pool's remaining dollars). */
  maxEpisodeBudgetUsd?: number;
  signal?: AbortSignal;
  sinks?: AgentEventSink[];
  onEpisode?: (e: EpisodeRecord) => void | Promise<void>;
}

export function recordEpisodeUsage(pool: BudgetPool, r: RunResult): void {
  const u = r.usage;
  pool.costUsd += u.costUsd;
  pool.tokens += u.inputTokens + u.outputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
  pool.turns += r.turns;
  pool.toolCalls += u.toolCalls;
}

export async function runCliOuterLoop(opts: CliOuterLoopOptions): Promise<OuterLoopResult> {
  const started = Date.now();
  const env = opts.env;
  const pool = opts.budget ?? new BudgetPool({});
  const episodes: EpisodeRecord[] = [];
  const maxEpisodes = opts.maxEpisodes ?? 50;
  const parkAfter = opts.parkAfter ?? 3;
  const maxFail = opts.maxConsecutiveFailures ?? 5;
  const git = (await isGitRepo(env)) ? opts.git ?? { commit: true, rollbackOnIntegrityFailure: true } : undefined;
  let lastGreen = git ? await gitHead(env) : null;
  let consecutiveFailures = 0;
  const findings = new Map<string, string>();
  const emit = (name: string, data: unknown) => {
    for (const s of opts.sinks ?? []) {
      try {
        s({ type: 'custom', sessionId: 'outer-loop', agentPath: ['outer-loop'], ts: Date.now(), name, data });
      } catch {}
    }
  };
  let lastError: string | undefined;
  const finish = (status: OuterLoopStatus, reason?: string): OuterLoopResult => {
    emit('outer-loop.end', { status, reason, episodes: episodes.length, costUsd: pool.costUsd });
    return { status, ...(reason ? { reason } : {}), episodes, costUsd: pool.costUsd, durationMs: Date.now() - started };
  };
  const push = async (record: EpisodeRecord) => {
    episodes.push(record);
    emit('episode.end', { episode: record.episode, outcome: record.outcome, status: record.result.status, costUsd: record.result.usage.costUsd });
    await opts.onEpisode?.(record);
  };

  for (let episode = 1; episode <= maxEpisodes; episode++) {
    if (opts.signal?.aborted) return finish('killed');
    if (opts.killFile && (await env.exists(opts.killFile))) return finish('killed');
    if (pool.exhausted()) return finish('budget_exceeded');
    if (consecutiveFailures >= maxFail) return finish('circuit_open');

    let task: TaskItem | null = null;
    if (opts.tasks) {
      task = await opts.tasks.next();
      if (!task) {
        const all = await opts.tasks.list();
        // Nothing actionable left but some tasks were parked: not complete — a human needs to look.
        if (all.some((t) => t.status === 'parked')) return finish('parked');
        const goal = opts.goalVerifiers?.length ? await runVerifiers(opts.goalVerifiers, { env }, 'all') : [];
        const failed = goal.filter((g) => !g.pass);
        if (!failed.length) {
          if (git?.tagGreen) await gitTag(env, git.tagGreen);
          episodes.push({ episode, task: null, result: emptyResult(), verification: goal, integrity: [], outcome: 'objective-complete' });
          return finish('complete');
        }
        // Failures become new tasks; a source that can't accept tasks trips the circuit breaker instead of spinning.
        if (opts.tasks.add) await opts.tasks.add(failed.map((f) => `Fix: ${f.name} — ${f.feedback.split('\n')[0].slice(0, 160)}`));
        else consecutiveFailures++;
        findings.set('__objective__', failed.map((f) => `${f.name}: ${f.feedback}`).join('\n\n'));
        continue;
      }
      await opts.tasks.update(task, 'in_progress');
    }

    const key = task?.id ?? '__objective__';
    const ctx: EpisodeContext = { episode, task, findings: findings.get(key), pool };
    const remainingUsd = pool.limits.maxCostUsd !== undefined ? Math.max(0, pool.limits.maxCostUsd - pool.costUsd) : undefined;
    const remainingMs = pool.limits.maxWallClockMs !== undefined ? Math.max(1000, pool.limits.maxWallClockMs - (Date.now() - pool.startedAt)) : undefined;
    const caps = [opts.maxEpisodeBudgetUsd, remainingUsd].filter((x): x is number => x !== undefined);
    const timeouts = [opts.episodeTimeoutMs ?? 45 * 60_000, remainingMs].filter((x): x is number => x !== undefined);

    emit('episode.start', { episode, task });
    const result = await opts.runner(opts.prompt(ctx), {
      cwd: env.cwd,
      signal: opts.signal,
      sinks: opts.sinks,
      timeoutMs: Math.min(...timeouts),
      maxBudgetUsd: caps.length ? Math.min(...caps) : undefined,
      agentPath: ['outer-loop', `episode-${episode}`],
    });
    recordEpisodeUsage(pool, result);
    if (result.status === 'aborted' && opts.signal?.aborted) {
      await push({ episode, task, result, verification: [], integrity: [], outcome: 'red' });
      return finish('killed');
    }

    const integrity = opts.integrity?.length ? await runVerifiers(opts.integrity, { env }, 'all') : [];
    const integrityFailed = integrity.filter((r) => !r.pass);
    if (integrityFailed.length) {
      if (git?.rollbackOnIntegrityFailure && lastGreen) await gitRollback(env, lastGreen);
      const note = integrityFailed.map((f) => `${f.name}: ${f.feedback}`).join('\n');
      findings.set(key, `Your previous attempt was ROLLED BACK because it violated integrity checks:\n${note}\nSolve the task properly without tampering with checks.`);
      consecutiveFailures++;
      await push({ episode, task, result, verification: [], integrity, outcome: 'rolled-back' });
      continue;
    }

    const verifiers = task ? opts.taskVerifiers : opts.goalVerifiers;
    const verification = verifiers?.length ? await runVerifiers(verifiers, { env, finalText: result.finalText, meta: { task, episode } }, 'all') : [];
    const failed = verification.filter((v) => !v.pass);
    // The agent's own "completed" only counts when there is nothing to verify with, and an
    // episode whose CLI run errored or was aborted is never green, however weak the verifiers.
    const sessionFailed = result.status === 'error' || result.status === 'aborted';
    const green = !sessionFailed && failed.length === 0 && (verifiers?.length ? true : result.status === 'completed');
    if (green) {
      const sha = git?.commit ? await gitCommitAll(env, `episode ${episode}: ${task?.title ?? 'objective'} (verified)`) : null;
      if (sha) lastGreen = sha;
      findings.delete(key);
      consecutiveFailures = 0;
      if (task) await opts.tasks!.update(task, 'done');
      await push({ episode, task, result, verification, integrity, outcome: task ? 'green' : 'objective-complete', checkpoint: sha });
      if (!task) return finish('complete');
      continue;
    }
    consecutiveFailures++;
    const statusNote = `agent ended with status ${result.status}: ${result.reason ?? ''}`;
    const note = [sessionFailed ? statusNote : '', ...failed.map((f) => `${f.name}: ${f.feedback}`)].filter(Boolean).join('\n\n') || statusNote;
    findings.set(key, `Previous attempt did not pass verification:\n${note}`);
    if (git?.commit) await gitCommitAll(env, `episode ${episode}: ${task?.title ?? 'objective'} (wip, unverified)`);
    if (task && task.attempts + 1 >= parkAfter) {
      await opts.tasks!.update(task, 'parked', `parked after ${task.attempts + 1} attempts: ${note.split('\n')[0].slice(0, 200)}`);
      await push({ episode, task, result, verification, integrity, outcome: 'parked' });
    } else await push({ episode, task, result, verification, integrity, outcome: 'red' });
    // The same error twice in a row (bad credentials, CLI missing, provider outage) will not fix itself.
    const error = result.status === 'error' ? result.reason ?? result.error?.message ?? 'unknown error' : undefined;
    if (error && error === lastError) return finish('circuit_open', `episodes ${episode - 1} and ${episode} failed with the same error: ${error}`);
    lastError = error;
  }
  return finish('max_episodes');
}

function emptyResult(): RunResult {
  return { status: 'completed', finalText: '', turns: 0, epochs: 0, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0, toolCalls: 0 }, durationMs: 0, sessionId: 'none' };
}
