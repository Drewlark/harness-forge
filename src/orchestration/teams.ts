/**
 * Peer-team coordination: a file-backed task board / blackboard.
 *
 * Why file-backed: Anthropic's C-compiler build ran 16 parallel Claude agents
 * with no message bus. They coordinated only through git pushes and lock files
 * in `current_tasks/` (~2,000 sessions producing a 100k-line compiler that
 * builds Linux). The same study shows the limits: parallelism collapsed when
 * all agents converged on one monolithic kernel bug and overwrote each other's
 * fixes, and it recovered only when an oracle split the work (research/08
 * §2.5). Cursor found that flat self-coordination through a shared file with
 * locks made 20 agents run at the throughput of 2–3, and a planner→worker
 * hierarchy worked better (§2.4).
 *
 * So use the board for coarse, separable tasks with clear ownership. Keep
 * claims short-lived, and let a lead or planner create tasks instead of having
 * peers negotiate. Claude Code's agent-teams docs suggest 3–5 teammates with
 * 5–6 tasks each.
 *
 * Layout under `dir` (default `.harness/board`):
 *   tasks/<id>.json               task record (written by creator, then by the claim holder)
 *   locks/<id>.lock               claim: {agent, token, claimedAt, expiresAt}
 *   locks/<id>.lock.steal-<tok>   marker making the takeover of an expired claim single-winner
 *   notes/<id>/<ts>-<rand>.json   append-only notes (one file per note, so no write races)
 *
 * Claims use atomic create-exclusive. Stores:
 *  - `fsBoardStore(root)`: host filesystem; temp file + link(2), which is
 *    atomic and never exposes a partially written lock. Works across processes.
 *  - `envBoardStore(env)`: through an Environment. `exec` mode uses the same
 *    temp + `ln` trick inside the environment's shell (works across processes
 *    that share it). `process` mode serializes create-exclusive per environment
 *    object inside this process (memory envs, tests).
 * TTL (default 15 min): an expired claim can be taken over. Holders call
 * `renew` as a heartbeat; `complete` and `release` verify the claim token.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { s } from '../core/schema.ts';
import type { Environment, SessionHandle, Tool, ToolResult } from '../core/types.ts';
import { newId } from '../core/util.ts';

// ---------------------------------------------------------------------------
// Stores
// ---------------------------------------------------------------------------

export interface BoardStore {
  /** Atomically create `file` with `content` iff it does not exist. False when it already exists. */
  createExclusive(file: string, content: string): Promise<boolean>;
  read(file: string): Promise<string | null>;
  write(file: string, content: string): Promise<void>;
  remove(file: string): Promise<void>;
  /** File names (not directories) directly inside `dir`; [] if missing. */
  list(dir: string): Promise<string[]>;
  readonly atomicity: 'cross-process' | 'in-process';
}

const envLocks = new WeakMap<Environment, Promise<unknown>>();

function serialized<T>(env: Environment, fn: () => Promise<T>): Promise<T> {
  const prev = envLocks.get(env) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  envLocks.set(env, next.catch(() => {}));
  return next;
}

const shq = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`;

export function envBoardStore(env: Environment, opts: { mode?: 'auto' | 'exec' | 'process' } = {}): BoardStore {
  const mode = !opts.mode || opts.mode === 'auto' ? (env.kind === 'memory' ? 'process' : 'exec') : opts.mode;
  return {
    atomicity: mode === 'exec' ? 'cross-process' : 'in-process',
    async createExclusive(file, content) {
      if (mode === 'process') {
        return serialized(env, async () => {
          if (await env.exists(file)) return false;
          await env.writeFile(file, content);
          return true;
        });
      }
      const abs = env.resolve(file);
      const dir = path.posix.dirname(abs);
      // Write a private temp file, then hard-link it into place: link(2) fails if the target exists.
      const cmd = `mkdir -p ${shq(dir)} && tmp=$(mktemp ${shq(`${abs}.tmp.`)}XXXXXX) && cat > "$tmp" && ln "$tmp" ${shq(abs)} 2>/dev/null; rc=$?; rm -f "$tmp"; exit $rc`;
      const r = await env.exec(cmd, { stdin: content, timeoutMs: 30_000 });
      if (r.exitCode === 0) return true;
      if (await env.exists(file)) return false;
      throw new Error(`task board: create-exclusive failed for ${file} (exit ${r.exitCode}): ${r.stderr.trim().slice(0, 300)}`);
    },
    async read(file) {
      try {
        return (await env.exists(file)) ? await env.readFile(file) : null;
      } catch {
        return null;
      }
    },
    write: (file, content) => env.writeFile(file, content),
    async remove(file) {
      if (!env.deleteFile) throw new Error(`task board: environment ${env.kind} cannot delete files`);
      await env.deleteFile(file);
    },
    async list(dir) {
      try {
        return (await env.listDir(dir)).filter((e) => !e.isDir).map((e) => e.name);
      } catch {
        return [];
      }
    },
  };
}

export function fsBoardStore(root: string): BoardStore {
  const abs = (f: string) => path.resolve(root, f);
  return {
    atomicity: 'cross-process',
    async createExclusive(file, content) {
      const target = abs(file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      const tmp = `${target}.tmp.${process.pid}.${newId('t')}`;
      await fs.writeFile(tmp, content, { flag: 'wx' });
      try {
        await fs.link(tmp, target);
        return true;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
        throw e;
      } finally {
        await fs.rm(tmp, { force: true });
      }
    },
    async read(file) {
      try {
        return await fs.readFile(abs(file), 'utf8');
      } catch {
        return null;
      }
    },
    async write(file, content) {
      const target = abs(file);
      await fs.mkdir(path.dirname(target), { recursive: true });
      const tmp = `${target}.tmp.${process.pid}.${newId('w')}`;
      await fs.writeFile(tmp, content);
      await fs.rename(tmp, target);
    },
    async remove(file) {
      await fs.rm(abs(file), { force: true });
    },
    async list(dir) {
      try {
        return (await fs.readdir(abs(dir), { withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name);
      } catch {
        return [];
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------

export type TaskState = 'open' | 'done' | 'failed';
export type TaskStatus = 'open' | 'claimed' | 'blocked' | 'done' | 'failed';

export interface TaskItem {
  id: string;
  title: string;
  description?: string;
  deps: string[];
  state: TaskState;
  createdAt: number;
  createdBy?: string;
  completedBy?: string;
  completedAt?: number;
  report?: string;
}

export interface ClaimInfo {
  taskId: string;
  agent: string;
  token: string;
  claimedAt: number;
  expiresAt: number;
}

export interface TaskView extends TaskItem {
  status: TaskStatus;
  claim?: ClaimInfo;
  blockedBy?: string[];
}

export type ClaimResult = { ok: true; task: TaskView; claim: ClaimInfo; tookOverFrom?: ClaimInfo } | { ok: false; reason: string; holder?: ClaimInfo };

export interface TaskNote {
  agent: string;
  text: string;
  ts: number;
}

export interface TaskBoardOptions {
  dir?: string;
  /** Claim lifetime. Default 15 minutes. */
  ttlMs?: number;
  now?: () => number;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

function parseJson<T>(text: string | null): T | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export class TaskBoard {
  readonly store: BoardStore;
  readonly dir: string;
  readonly ttlMs: number;
  private now: () => number;

  constructor(store: BoardStore, opts: TaskBoardOptions = {}) {
    this.store = store;
    this.dir = opts.dir ?? '.harness/board';
    this.ttlMs = opts.ttlMs ?? 15 * 60_000;
    this.now = opts.now ?? Date.now;
  }

  /** Board stored inside an Environment (shared by every session using that environment). */
  static forEnvironment(env: Environment, opts: TaskBoardOptions & { mode?: 'auto' | 'exec' | 'process' } = {}): TaskBoard {
    return new TaskBoard(envBoardStore(env, opts), opts);
  }

  /** Board stored on the host filesystem under `root` (cross-process). */
  static onDisk(root: string, opts: TaskBoardOptions = {}): TaskBoard {
    return new TaskBoard(fsBoardStore(root), { dir: '.', ...opts });
  }

  private taskFile = (id: string) => `${this.dir}/tasks/${id}.json`;
  private lockFile = (id: string) => `${this.dir}/locks/${id}.lock`;

  async create(input: { title: string; description?: string; deps?: string[]; id?: string; createdBy?: string }): Promise<TaskItem> {
    const id = input.id ?? newId('task');
    if (!ID_RE.test(id)) throw new Error(`invalid task id "${id}" (letters, digits, . _ -)`);
    const task: TaskItem = { id, title: input.title, ...(input.description ? { description: input.description } : {}), deps: input.deps ?? [], state: 'open', createdAt: this.now(), ...(input.createdBy ? { createdBy: input.createdBy } : {}) };
    if (!(await this.store.createExclusive(this.taskFile(id), JSON.stringify(task, null, 2)))) throw new Error(`task ${id} already exists`);
    return task;
  }

  private async readTask(id: string): Promise<TaskItem | null> {
    return ID_RE.test(id) ? parseJson<TaskItem>(await this.store.read(this.taskFile(id))) : null;
  }

  private async readLock(id: string): Promise<ClaimInfo | null> {
    return parseJson<ClaimInfo>(await this.store.read(this.lockFile(id)));
  }

  private view(task: TaskItem, lock: ClaimInfo | null, doneIds: Set<string>): TaskView {
    if (task.state !== 'open') return { ...task, status: task.state };
    if (lock && lock.expiresAt > this.now()) return { ...task, status: 'claimed', claim: lock };
    const blockedBy = task.deps.filter((d) => !doneIds.has(d));
    if (blockedBy.length) return { ...task, status: 'blocked', blockedBy };
    return { ...task, status: 'open' };
  }

  async list(filter: { status?: TaskStatus | TaskStatus[] } = {}): Promise<TaskView[]> {
    const names = (await this.store.list(`${this.dir}/tasks`)).filter((n) => n.endsWith('.json'));
    const tasks = (await Promise.all(names.map((n) => this.readTask(n.slice(0, -5))))).filter((t): t is TaskItem => !!t);
    const done = new Set(tasks.filter((t) => t.state === 'done').map((t) => t.id));
    const views = await Promise.all(tasks.map(async (t) => this.view(t, t.state === 'open' ? await this.readLock(t.id) : null, done)));
    const wanted = filter.status === undefined ? null : new Set(Array.isArray(filter.status) ? filter.status : [filter.status]);
    return views.filter((v) => !wanted || wanted.has(v.status)).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  async get(id: string): Promise<TaskView | null> {
    const task = await this.readTask(id);
    if (!task) return null;
    const deps = await Promise.all(task.deps.map((d) => this.readTask(d)));
    const done = new Set(deps.filter((d): d is TaskItem => !!d && d.state === 'done').map((d) => d.id));
    return this.view(task, await this.readLock(id), done);
  }

  private async tryLock(id: string, agent: string): Promise<{ ok: true; claim: ClaimInfo; tookOverFrom?: ClaimInfo } | { ok: false; holder?: ClaimInfo }> {
    const now = this.now();
    const claim: ClaimInfo = { taskId: id, agent, token: newId('claim'), claimedAt: now, expiresAt: now + this.ttlMs };
    const body = JSON.stringify(claim);
    if (await this.store.createExclusive(this.lockFile(id), body)) return { ok: true, claim };
    const existing = await this.readLock(id);
    if (!existing) return { ok: false }; // vanished or unreadable: treat as contended
    if (existing.expiresAt > now) return { ok: false, holder: existing };
    // Expired: only the first contender to create the per-token marker may take over.
    if (!(await this.store.createExclusive(`${this.lockFile(id)}.steal-${existing.token}`, body))) return { ok: false, holder: existing };
    await this.store.remove(this.lockFile(id));
    if (await this.store.createExclusive(this.lockFile(id), body)) return { ok: true, claim, tookOverFrom: existing };
    return { ok: false };
  }

  /** Claim a specific task, or the first open task (deps done, unclaimed) when `taskId` is omitted. */
  async claim(agent: string, taskId?: string): Promise<ClaimResult> {
    const candidates = taskId ? [await this.get(taskId)] : await this.list({ status: 'open' });
    if (taskId && !candidates[0]) return { ok: false, reason: `No task with id "${taskId}". Use board_list to see task ids.` };
    let lastHolder: ClaimInfo | undefined;
    for (const task of candidates) {
      if (!task) continue;
      if (task.status === 'done' || task.status === 'failed') return { ok: false, reason: `Task ${task.id} is already ${task.status}.` };
      if (task.status === 'blocked') {
        if (taskId) return { ok: false, reason: `Task ${task.id} is blocked by unfinished dependencies: ${task.blockedBy?.join(', ')}.` };
        continue;
      }
      const r = await this.tryLock(task.id, agent);
      if (!r.ok) {
        lastHolder = r.holder;
        continue;
      }
      // Re-check under the lock: the task may have been completed between listing and locking.
      const fresh = await this.readTask(task.id);
      if (!fresh || fresh.state !== 'open') {
        await this.store.remove(this.lockFile(task.id));
        continue;
      }
      return { ok: true, task: { ...fresh, status: 'claimed', claim: r.claim }, claim: r.claim, ...(r.tookOverFrom ? { tookOverFrom: r.tookOverFrom } : {}) };
    }
    if (taskId) return { ok: false, reason: `Task ${taskId} is claimed by ${lastHolder?.agent ?? 'another agent'}${lastHolder ? ` until ${new Date(lastHolder.expiresAt).toISOString()}` : ''}. Pick another task.`, holder: lastHolder };
    return { ok: false, reason: 'No open, unblocked, unclaimed tasks.' };
  }

  /** Extend a claim you hold (heartbeat). */
  async renew(taskId: string, token: string): Promise<ClaimInfo | null> {
    const lock = await this.readLock(taskId);
    // An expired claim may be taken over at any moment; renewing it would race the
    // takeover and could overwrite the new holder's lock. Claim it again instead.
    if (!lock || lock.token !== token || lock.expiresAt <= this.now()) return null;
    const renewed = { ...lock, expiresAt: this.now() + this.ttlMs };
    await this.store.write(this.lockFile(taskId), JSON.stringify(renewed));
    return renewed;
  }

  async release(taskId: string, token: string): Promise<boolean> {
    const lock = await this.readLock(taskId);
    if (!lock || lock.token !== token) return false;
    await this.store.remove(this.lockFile(taskId));
    return true;
  }

  /** Mark a claimed task done/failed. Requires the current claim token; an optional gate can reject (claim kept). */
  async complete(
    taskId: string,
    token: string,
    outcome: { report: string; status?: 'done' | 'failed' },
    gate?: (task: TaskView, report: string) => Promise<{ pass: boolean; feedback?: string }>,
  ): Promise<{ ok: true; task: TaskItem } | { ok: false; reason: string }> {
    const lock = await this.readLock(taskId);
    if (!lock || lock.token !== token) return { ok: false, reason: `You no longer hold the claim on task ${taskId} (it expired and was taken over, or was released). Claim it again before completing.` };
    const task = await this.readTask(taskId);
    if (!task) return { ok: false, reason: `No task with id "${taskId}".` };
    if (task.state !== 'open') return { ok: false, reason: `Task ${taskId} is already ${task.state}.` };
    const status = outcome.status ?? 'done';
    if (gate && status === 'done') {
      const g = await gate({ ...task, status: 'claimed', claim: lock }, outcome.report);
      if (!g.pass) return { ok: false, reason: `Completion rejected by the board's gate: ${g.feedback ?? 'criteria not met'}. You still hold the claim; fix the issues and try again.` };
      // The gate can be slow (a test suite): the claim may have expired and been taken over meanwhile.
      const after = await this.readLock(taskId);
      if (!after || after.token !== token || after.expiresAt <= this.now()) {
        return { ok: false, reason: `Your claim on task ${taskId} expired while the completion gate ran${after && after.token !== token ? ` and ${after.agent} took it over` : ''}. Claim it again (renew earlier for long checks) before completing.` };
      }
    }
    const updated: TaskItem = { ...task, state: status, report: outcome.report, completedBy: lock.agent, completedAt: this.now() };
    await this.store.write(this.taskFile(taskId), JSON.stringify(updated, null, 2));
    await this.store.remove(this.lockFile(taskId));
    for (const name of await this.store.list(`${this.dir}/locks`)) {
      if (name.startsWith(`${taskId}.lock.steal-`)) await this.store.remove(`${this.dir}/locks/${name}`).catch(() => {});
    }
    return { ok: true, task: updated };
  }

  /** Append a note visible to every agent (blackboard). */
  async note(taskId: string, agent: string, text: string): Promise<TaskNote> {
    if (!(await this.readTask(taskId))) throw new Error(`No task with id "${taskId}".`);
    const note: TaskNote = { agent, text, ts: this.now() };
    const name = `${String(note.ts).padStart(14, '0')}-${newId('n')}.json`;
    await this.store.createExclusive(`${this.dir}/notes/${taskId}/${name}`, JSON.stringify(note));
    return note;
  }

  async notes(taskId: string): Promise<TaskNote[]> {
    const names = (await this.store.list(`${this.dir}/notes/${taskId}`)).sort();
    const notes = await Promise.all(names.map(async (n) => parseJson<TaskNote>(await this.store.read(`${this.dir}/notes/${taskId}/${n}`))));
    return notes.filter((n): n is TaskNote => !!n);
  }
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export interface TaskBoardToolsOptions {
  /** Agent identity. Default: the session's agentPath joined with "/". */
  agent?: string | ((session: SessionHandle) => string);
  /** Add a board_create tool (for leads/planners). Default false. */
  allowCreate?: boolean;
  /** Gate run on board_complete with status done (e.g. tests via a verifier). */
  gate?: (task: TaskView, report: string) => Promise<{ pass: boolean; feedback?: string }>;
  /** Tool name prefix. Default 'board'. */
  prefix?: string;
}

const CLAIMS_KEY = 'teams.claims';

function claimsOf(session: SessionHandle): Record<string, string> {
  let c = session.state.get(CLAIMS_KEY) as Record<string, string> | undefined;
  if (!c) session.state.set(CLAIMS_KEY, (c = {}));
  return c;
}

function fmtTask(t: TaskView, now: number): string {
  const extra = [
    t.deps.length ? `deps: ${t.deps.join(', ')}` : '',
    t.status === 'claimed' && t.claim ? `claimed by ${t.claim.agent}, ${Math.max(0, Math.round((t.claim.expiresAt - now) / 60000))} min left` : '',
    t.status === 'blocked' ? `blocked by ${t.blockedBy?.join(', ')}` : '',
    t.completedBy ? `by ${t.completedBy}` : '',
  ]
    .filter(Boolean)
    .join('; ');
  return `- [${t.status}] ${t.id}: ${t.title}${extra ? ` (${extra})` : ''}`;
}

/** Tools for agents sharing a TaskBoard: list, claim, complete, note, release (+ create). */
export function taskBoardTools(board: TaskBoard, opts: TaskBoardToolsOptions = {}): Tool[] {
  const p = opts.prefix ?? 'board';
  const who = (session: SessionHandle) => (typeof opts.agent === 'function' ? opts.agent(session) : (opts.agent ?? session.agentPath.join('/')));
  const err = (content: string): ToolResult => ({ content, isError: true });

  const tools: Tool[] = [
    {
      name: `${p}_list`,
      description: `List tasks on the shared team board with their status (open, claimed, blocked, done, failed), owners and dependencies. Check it before claiming work and after finishing a task.`,
      inputSchema: s.object({ status: s.optional(s.enum(['open', 'claimed', 'blocked', 'done', 'failed'] as const, 'Only show tasks with this status')) }),
      annotations: { readOnly: true, repeatable: true },
      async execute(input: { status?: TaskStatus }) {
        const tasks = await board.list(input.status ? { status: input.status } : {});
        if (!tasks.length) return input.status ? `No ${input.status} tasks.` : 'The board is empty.';
        return tasks.map((t) => fmtTask(t, Date.now())).join('\n');
      },
    },
    {
      name: `${p}_claim`,
      description: `Claim a task so no other agent works on it. Omit task_id to take the first open, unblocked task. Claims expire after ${Math.round(board.ttlMs / 60000)} minutes: for long work, call this again with the same task_id to renew. Work only on tasks you hold, and complete or release every claim.`,
      inputSchema: s.object({ task_id: s.optional(s.string('Task id from board_list')) }),
      annotations: { readOnly: false, parallelSafe: false, effect: 'at-least-once' },
      async execute(input: { task_id?: string }, ctx) {
        const claims = claimsOf(ctx.session);
        if (input.task_id && claims[input.task_id]) {
          const renewed = await board.renew(input.task_id, claims[input.task_id]);
          if (renewed) return `Renewed your claim on ${input.task_id} until ${new Date(renewed.expiresAt).toISOString()}.`;
          delete claims[input.task_id];
        }
        const r = await board.claim(who(ctx.session), input.task_id);
        if (!r.ok) return err(r.reason);
        claims[r.task.id] = r.claim.token;
        const notes = await board.notes(r.task.id);
        return [
          `Claimed task ${r.task.id}: ${r.task.title}${r.tookOverFrom ? ` (took over an expired claim from ${r.tookOverFrom.agent}; check its notes for partial work)` : ''}`,
          r.task.description ? `\n${r.task.description}` : '',
          notes.length ? `\nNotes:\n${notes.map((n) => `- ${n.agent}: ${n.text}`).join('\n')}` : '',
          `\nClaim expires ${new Date(r.claim.expiresAt).toISOString()}. When finished call ${p}_complete with a report.`,
        ].join('');
      },
    },
    {
      name: `${p}_complete`,
      description: `Mark a task you hold as done (or failed) with a handoff report: what changed, where (paths), how it was verified, deviations and open concerns. Fails if your claim expired and someone else took over.`,
      inputSchema: s.object({
        task_id: s.string(),
        report: s.string('Handoff report for the rest of the team', { minLength: 1 }),
        status: s.optional(s.enum(['done', 'failed'] as const, 'Default done')),
      }),
      annotations: { readOnly: false, parallelSafe: false, effect: 'idempotent' },
      async execute(input: { task_id: string; report: string; status?: 'done' | 'failed' }, ctx) {
        const claims = claimsOf(ctx.session);
        const token = claims[input.task_id];
        if (!token) return err(`You have not claimed task ${input.task_id}. Claim it with ${p}_claim first.`);
        const r = await board.complete(input.task_id, token, { report: input.report, status: input.status }, opts.gate);
        if (!r.ok) return err(r.reason);
        delete claims[input.task_id];
        return `Task ${input.task_id} marked ${r.task.state}.`;
      },
    },
    {
      name: `${p}_note`,
      description: `Add a note to a task that every agent can read: findings, decisions, warnings ("do not touch X; Y owns it"), or partial progress. Notes are append-only.`,
      inputSchema: s.object({ task_id: s.string(), text: s.string(undefined, { minLength: 1 }) }),
      annotations: { readOnly: false, parallelSafe: true, effect: 'at-least-once' },
      async execute(input: { task_id: string; text: string }, ctx) {
        try {
          await board.note(input.task_id, who(ctx.session), input.text);
          return `Note added to ${input.task_id}.`;
        } catch (e) {
          return err(`${(e as Error).message} Use ${p}_list to see task ids.`);
        }
      },
    },
    {
      name: `${p}_release`,
      description: `Give up a claim without completing it (blocked, or out of scope for you) so another agent can pick it up. Add a note explaining why first.`,
      inputSchema: s.object({ task_id: s.string() }),
      annotations: { readOnly: false, parallelSafe: false, effect: 'idempotent' },
      async execute(input: { task_id: string }, ctx) {
        const claims = claimsOf(ctx.session);
        const token = claims[input.task_id];
        delete claims[input.task_id];
        if (!token || !(await board.release(input.task_id, token))) return err(`You do not hold a claim on ${input.task_id}.`);
        return `Released ${input.task_id}.`;
      },
    },
  ];

  if (opts.allowCreate) {
    tools.push({
      name: `${p}_create`,
      description: `Add a task to the shared board. Make tasks coarse and separable, each with a clear owner-able scope, and list dependencies by id. Avoid tasks that make several agents edit the same files.`,
      inputSchema: s.object({
        title: s.string(undefined, { minLength: 1 }),
        description: s.optional(s.string('Objective, expected output, boundaries')),
        deps: s.optional(s.array(s.string(), 'Ids of tasks that must be done first')),
        id: s.optional(s.string('Optional short id (letters, digits, . _ -)')),
      }),
      annotations: { readOnly: false, parallelSafe: true, effect: 'at-least-once' },
      async execute(input: { title: string; description?: string; deps?: string[]; id?: string }, ctx) {
        try {
          const t = await board.create({ ...input, createdBy: who(ctx.session) });
          return `Created task ${t.id}: ${t.title}`;
        } catch (e) {
          return err((e as Error).message);
        }
      },
    });
  }
  return tools;
}
