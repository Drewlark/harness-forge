/**
 * Outer loop — episodes with fresh contexts, driven by durable state on disk.
 *
 *   while budget && !done:
 *     task   = tasks.next()                        (plan file / feature list / single objective)
 *     result = run a FRESH session on one task     (context rebuilt from files every time)
 *     integrity check → rollback on violation
 *     verify task → checkpoint on green, retry/park on red
 *     when no tasks remain → objective-level verification → done or new tasks
 *
 * This is "Ralph" with the missing pieces (verification, integrity, stuck
 * handling, budgets, parking, circuit breaker) built in. Every decision is
 * emitted as an event for the journal/report.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { Session } from '../core/session.ts';
import type { AgentConfig, AgentEventSink, Environment, HarnessPlugin, RunResult } from '../core/types.ts';
import { budgetGovernor, BudgetPool } from './budget.ts';
import { gitCommitAll, gitHead, gitIsDirty, gitRollback, gitTag, isGitRepo, isGitRoot } from './checkpoint.ts';
import { runVerifiers, type VerificationResult, type Verifier } from './verifiers.ts';

export type TaskStatus = 'todo' | 'done' | 'parked' | 'in_progress';

export interface TaskItem {
  id: string;
  title: string;
  status: TaskStatus;
  attempts: number;
  notes?: string;
}

export interface TaskSource {
  next(): Promise<TaskItem | null>;
  update(task: TaskItem, status: TaskStatus, note?: string): Promise<void>;
  add?(titles: string[]): Promise<void>;
  list(): Promise<TaskItem[]>;
  describe(): string;
}

/**
 * Markdown checklist task source (IMPLEMENTATION_PLAN.md / fix_plan.md style):
 *   - [ ] todo item          - [x] done item          - [~] parked item (with note)
 * The agent may also edit this file; the loop re-reads it each episode.
 */
export function markdownTaskSource(file: string, env?: Environment): TaskSource {
  const read = async () => (env ? ((await env.exists(file)) ? env.readFile(file) : '') : readFile(file, 'utf8').catch(() => ''));
  const write = async (t: string) => (env ? env.writeFile(file, t) : writeFile(file, t));
  const attempts = new Map<string, number>();
  const parse = (text: string): Array<TaskItem & { line: number }> =>
    text.split('\n').flatMap((l, line) => {
      const m = l.match(/^\s*[-*]\s+\[( |x|X|~)\]\s+(.+?)\s*(?:<!--\s*(.*?)\s*-->)?$/);
      if (!m) return [];
      const title = m[2];
      const status: TaskStatus = m[1] === ' ' ? 'todo' : m[1] === '~' ? 'parked' : 'done';
      return [{ id: title.slice(0, 80), title, status, attempts: attempts.get(title.slice(0, 80)) ?? 0, notes: m[3], line }];
    });
  return {
    describe: () => `markdown checklist ${file}`,
    async list() {
      return parse(await read());
    },
    async next() {
      return parse(await read()).find((t) => t.status === 'todo') ?? null;
    },
    async update(task, status, note) {
      if (status === 'in_progress') {
        attempts.set(task.id, (attempts.get(task.id) ?? 0) + 1);
        return;
      }
      const text = await read();
      const lines = text.split('\n');
      // Titles can repeat (e.g. the same "Fix: …" re-added later): prefer the line the task was read
      // from, else the first same-titled line not already in the target state.
      const items = parse(text);
      const at = (task as Partial<{ line: number }>).line;
      const item = items.find((t) => t.line === at && t.id === task.id) ?? items.find((t) => t.id === task.id && t.status !== status);
      if (!item) return;
      const mark = status === 'done' ? 'x' : status === 'parked' ? '~' : ' ';
      const kept = note ?? item.notes;
      const noteText = kept ? ` <!-- ${kept.replace(/-->/g, '').replace(/\n/g, ' ').slice(0, 300)} -->` : '';
      lines[item.line] = lines[item.line].replace(/\[( |x|X|~)\]\s+(.+?)\s*(?:<!--.*?-->)?$/, `[${mark}] ${item.title}${noteText}`);
      await write(lines.join('\n'));
    },
    async add(titles) {
      const text = await read();
      await write(`${text.replace(/\n*$/, '\n')}${titles.map((t) => `- [ ] ${t}`).join('\n')}\n`);
    },
  };
}

/** JSON feature list (Anthropic long-running harness style): [{ "id", "description", "passes": false }]. */
export function featureListTaskSource(file: string, env: Environment): TaskSource {
  type F = { id?: string; description: string; passes: boolean; parked?: boolean; notes?: string };
  const attempts = new Map<string, number>();
  const read = async (): Promise<F[]> => JSON.parse((await env.exists(file)) ? await env.readFile(file) : '[]');
  const id = (f: F, i: number) => f.id ?? String(i + 1);
  return {
    describe: () => `feature list ${file}`,
    async list() {
      return (await read()).map((f, i) => ({ id: id(f, i), title: f.description, status: f.passes ? 'done' : f.parked ? 'parked' : 'todo', attempts: attempts.get(id(f, i)) ?? 0, notes: f.notes }));
    },
    async next() {
      return (await this.list()).find((t) => t.status === 'todo') ?? null;
    },
    async update(task, status, note) {
      if (status === 'in_progress') return void attempts.set(task.id, (attempts.get(task.id) ?? 0) + 1);
      const list = await read();
      const i = list.findIndex((f, k) => id(f, k) === task.id);
      if (i < 0) return;
      list[i].passes = status === 'done';
      list[i].parked = status === 'parked' || undefined;
      if (note) list[i].notes = note;
      await env.writeFile(file, JSON.stringify(list, null, 2) + '\n');
    },
    async add(titles) {
      const list = await read();
      for (const t of titles) list.push({ description: t, passes: false });
      await env.writeFile(file, JSON.stringify(list, null, 2) + '\n');
    },
  };
}

export interface EpisodeContext {
  episode: number;
  task: TaskItem | null;
  /** Feedback from the previous failed attempt at this task / objective. */
  findings?: string;
  pool: BudgetPool;
}

export interface OuterLoopOptions {
  env: Environment;
  /** Build the agent config for an episode (fresh context each time). Budget/plugins added automatically. */
  session: (ctx: EpisodeContext) => AgentConfig | Promise<AgentConfig>;
  /** The episode prompt. Keep it stable and file-oriented (read plan, pick task, implement, verify, update plan). */
  prompt: (ctx: EpisodeContext) => string;
  tasks?: TaskSource;
  /** Checks for a single task (after its episode). */
  taskVerifiers?: Verifier[];
  /** Checks for the whole objective (when no tasks remain, or every episode if no task source). */
  goalVerifiers?: Verifier[];
  /** Checks that detect cheating; failure → rollback to last green checkpoint. */
  integrity?: Verifier[];
  /**
   * Git checkpointing (only when the workspace is the root of a git repo; disabled for subdirectories
   * of a larger repo). With rollback enabled, uncommitted changes present at start are committed as a
   * baseline checkpoint first, or the loop refuses to start if `commit` is off.
   */
  git?: { commit?: boolean; rollbackOnIntegrityFailure?: boolean; tagGreen?: string };
  budget?: BudgetPool;
  maxEpisodes?: number;
  /** Park a task after this many failed attempts. Default 3. */
  parkAfter?: number;
  /** Stop after this many consecutive failed episodes (circuit breaker). Default 5. */
  maxConsecutiveFailures?: number;
  killFile?: string;
  /** Aborts the loop (and the running episode). */
  signal?: AbortSignal;
  sinks?: AgentEventSink[];
  onEpisode?: (e: EpisodeRecord) => void | Promise<void>;
  /** Extra plugins for every episode session. */
  plugins?: HarnessPlugin[];
}

export interface EpisodeRecord {
  episode: number;
  task: TaskItem | null;
  result: RunResult;
  verification: VerificationResult[];
  integrity: VerificationResult[];
  outcome: 'green' | 'red' | 'rolled-back' | 'parked' | 'objective-complete';
  checkpoint?: string | null;
}

/** 'parked' = every remaining task was parked after repeated failures (needs a human); 'aborted' = signal fired; 'killed' = kill file. */
export type OuterLoopStatus = 'complete' | 'budget_exceeded' | 'max_episodes' | 'circuit_open' | 'killed' | 'aborted' | 'parked';

export interface OuterLoopResult {
  status: OuterLoopStatus;
  episodes: EpisodeRecord[];
  costUsd: number;
  durationMs: number;
}

export async function runOuterLoop(opts: OuterLoopOptions): Promise<OuterLoopResult> {
  const started = Date.now();
  const pool = opts.budget ?? new BudgetPool({});
  const episodes: EpisodeRecord[] = [];
  const maxEpisodes = opts.maxEpisodes ?? 50;
  const parkAfter = opts.parkAfter ?? 3;
  const maxFail = opts.maxConsecutiveFailures ?? 5;
  const emit = (name: string, data: unknown) => {
    for (const s of opts.sinks ?? []) s({ type: 'custom', sessionId: 'outer-loop', agentPath: ['outer-loop'], ts: Date.now(), name, data });
  };
  let git = (await isGitRepo(opts.env)) ? opts.git ?? { commit: true, rollbackOnIntegrityFailure: true } : undefined;
  // `git add -A` / `reset --hard` act on the whole repository: only manage git when the workspace is its root.
  if (git && !(await isGitRoot(opts.env))) {
    emit('outer-loop.git-disabled', { reason: 'workspace is a subdirectory of a larger git repository' });
    git = undefined;
  }
  let lastGreen = git ? await gitHead(opts.env) : null;
  // Integrity rollback resets to lastGreen and cleans untracked files, which would destroy uncommitted
  // work that predates the loop. Commit it as a baseline checkpoint first (or refuse when commits are off).
  if (git?.rollbackOnIntegrityFailure && (await gitIsDirty(opts.env))) {
    if (!git.commit) throw new Error('runOuterLoop: the git working tree has uncommitted changes and integrity rollback is enabled without commits; commit or stash them first (or set git.commit / disable git.rollbackOnIntegrityFailure)');
    const sha = await gitCommitAll(opts.env, 'outer-loop baseline: uncommitted changes present before the loop started');
    if (!sha) throw new Error('runOuterLoop: failed to commit a baseline checkpoint of pre-existing uncommitted changes');
    lastGreen = sha;
    emit('outer-loop.baseline', { sha });
  }
  let consecutiveFailures = 0;
  const findings = new Map<string, string>();
  const finish = (status: OuterLoopStatus): OuterLoopResult => {
    emit('outer-loop.end', { status, episodes: episodes.length, costUsd: pool.costUsd });
    return { status, episodes, costUsd: pool.costUsd, durationMs: Date.now() - started };
  };

  for (let episode = 1; episode <= maxEpisodes; episode++) {
    if (opts.signal?.aborted) return finish('aborted');
    if (opts.killFile && (await opts.env.exists(opts.killFile))) return finish('killed');
    if (pool.exhausted()) return finish('budget_exceeded');
    if (consecutiveFailures >= maxFail) return finish('circuit_open');

    let task: TaskItem | null = null;
    if (opts.tasks) {
      task = await opts.tasks.next();
      if (!task) {
        const all = await opts.tasks.list();
        // Nothing actionable left but some tasks were parked: not complete — a human needs to look.
        if (all.some((t) => t.status === 'parked')) return finish('parked');
        // No tasks left → objective-level verification.
        const goal = opts.goalVerifiers?.length ? await runVerifiers(opts.goalVerifiers, { env: opts.env }, 'all') : [];
        const failed = goal.filter((g) => !g.pass);
        if (!failed.length) {
          if (git?.tagGreen) await gitTag(opts.env, git.tagGreen);
          episodes.push({ episode, task: null, result: emptyResult(), verification: goal, integrity: [], outcome: 'objective-complete' });
          return finish('complete');
        }
        if (opts.tasks.add) await opts.tasks.add(failed.map((f) => `Fix: ${f.name} — ${f.feedback.split('\n')[0].slice(0, 160)}`));
        findings.set('__objective__', failed.map((f) => `${f.name}: ${f.feedback}`).join('\n\n'));
        continue;
      }
      await opts.tasks.update(task, 'in_progress');
    }

    const key = task?.id ?? '__objective__';
    const ctx: EpisodeContext = { episode, task, findings: findings.get(key), pool };
    const cfg = await opts.session(ctx);
    const session = new Session({
      ...cfg,
      env: cfg.env ?? opts.env,
      plugins: [...(cfg.plugins ?? []), ...(opts.plugins ?? []), budgetGovernor({ pool })],
      sinks: [...(cfg.sinks ?? []), ...(opts.sinks ?? [])],
      signal: opts.signal ?? cfg.signal,
    });
    emit('episode.start', { episode, task });
    const before = new Map((opts.tasks ? await opts.tasks.list() : []).map((t) => [t.id, t]));
    const result = await session.run(opts.prompt(ctx));
    // Only harness verification marks tasks done: undo any ticks the agent wrote itself this episode.
    if (opts.tasks) {
      for (const t of await opts.tasks.list()) {
        const prev = before.get(t.id);
        if (t.status === 'done' && prev?.status !== 'done') await opts.tasks.update(t, prev?.status ?? 'todo', prev?.notes);
      }
    }

    const integrity = opts.integrity?.length ? await runVerifiers(opts.integrity, { env: opts.env }, 'all') : [];
    const integrityFailed = integrity.filter((r) => !r.pass);
    let record: EpisodeRecord;

    if (integrityFailed.length) {
      if (git?.rollbackOnIntegrityFailure && lastGreen) await gitRollback(opts.env, lastGreen);
      const note = integrityFailed.map((f) => `${f.name}: ${f.feedback}`).join('\n');
      findings.set(key, `Your previous attempt was ROLLED BACK because it violated integrity checks:\n${note}\nSolve the task properly without tampering with checks.`);
      record = { episode, task, result, verification: [], integrity, outcome: 'rolled-back' };
      consecutiveFailures++;
    } else {
      const verifiers = task ? opts.taskVerifiers : opts.goalVerifiers;
      const verification = verifiers?.length ? await runVerifiers(verifiers, { env: opts.env, finalText: result.finalText, meta: { task, episode } }, 'all') : [];
      const failed = verification.filter((v) => !v.pass);
      const agentClaimedDone = result.status === 'completed';
      const green = failed.length === 0 && (verifiers?.length ? true : agentClaimedDone);
      if (green) {
        const sha = git?.commit ? await gitCommitAll(opts.env, `episode ${episode}: ${task?.title ?? 'objective'} (verified)`) : null;
        if (sha) lastGreen = sha;
        findings.delete(key);
        consecutiveFailures = 0;
        if (task) await opts.tasks!.update(task, 'done');
        record = { episode, task, result, verification, integrity, outcome: task ? 'green' : 'objective-complete', checkpoint: sha };
        if (!task) {
          episodes.push(record);
          await opts.onEpisode?.(record);
          return finish('complete');
        }
      } else {
        consecutiveFailures++;
        const note = failed.map((f) => `${f.name}: ${f.feedback}`).join('\n\n') || `agent ended with status ${result.status}: ${result.reason ?? ''}`;
        findings.set(key, `Previous attempt did not pass verification:\n${note}`);
        if (git?.commit) await gitCommitAll(opts.env, `episode ${episode}: ${task?.title ?? 'objective'} (wip, unverified)`);
        if (task && task.attempts + 1 >= parkAfter) {
          await opts.tasks!.update(task, 'parked', `parked after ${task.attempts + 1} attempts: ${note.split('\n')[0].slice(0, 200)}`);
          record = { episode, task, result, verification, integrity, outcome: 'parked' };
        } else {
          if (task) await opts.tasks!.update(task, 'todo');
          record = { episode, task, result, verification, integrity, outcome: 'red' };
        }
      }
    }
    episodes.push(record);
    emit('episode.end', { episode, outcome: record.outcome, status: result.status, costUsd: result.usage.costUsd });
    await opts.onEpisode?.(record);
  }
  return finish('max_episodes');
}

function emptyResult(): RunResult {
  return { status: 'completed', finalText: '', turns: 0, epochs: 0, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0, toolCalls: 0 }, durationMs: 0, sessionId: 'none' };
}

/** A solid default episode prompt for plan-driven coding work. */
export function defaultEpisodePrompt(opts: { planFile: string; specFiles?: string[]; opsFile?: string }) {
  return (ctx: EpisodeContext) =>
    [
      `You are one episode of a long-running autonomous effort. Your context starts empty; everything you need is on disk.`,
      `1. Orient: read ${[opts.opsFile, ...(opts.specFiles ?? []), opts.planFile].filter(Boolean).join(', ')} and \`git log --oneline -15\`. Run the fast checks to confirm you start from a working state.`,
      ctx.task ? `2. Your task for this episode: **${ctx.task.title}**. Do only this task (plus anything strictly required for it).` : `2. Pick the single most important unfinished item from ${opts.planFile} and do only that.`,
      `3. Implement it fully — no placeholders, stubs, or TODOs presented as done. Search before assuming something isn't implemented.`,
      `4. Verify: run the relevant tests/type checks/build and make them pass without weakening any checks.`,
      `5. Update ${opts.planFile} (mark progress, add newly discovered tasks, record learnings briefly) and finish with a short summary.`,
      ctx.findings ? `\n<previous-attempt-feedback>\n${ctx.findings}\n</previous-attempt-feedback>` : '',
    ]
      .filter(Boolean)
      .join('\n');
}
