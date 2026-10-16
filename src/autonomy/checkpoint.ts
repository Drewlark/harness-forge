/**
 * Git checkpoints — commits as durable, inspectable, revertible progress markers.
 *
 * Claude Code's built-in checkpoints don't track bash-made changes; git does.
 * Commit per verified unit (Ralph / Anthropic long-running harness), commit on
 * stop as a backstop, tag when fully green, and roll back to the last green
 * checkpoint when integrity checks fail.
 */
import type { Environment, HarnessPlugin, SessionHandle } from '../core/types.ts';

export interface GitCheckpointOptions {
  /** When to commit. Default ['stop']. */
  on?: Array<'stop' | 'files-changed' | 'turn' | 'compact'>;
  /** For 'files-changed': commit after this many file-changing tool results. Default 5. */
  everyNChanges?: number;
  messagePrefix?: string;
  /** Initialize a repository if the workspace isn't one. Default false. */
  init?: boolean;
  /** Paths excluded from checkpoints (added to .git/info/exclude). `.harness/` is always excluded. */
  exclude?: string[];
  /** Use a dedicated branch for checkpoints. */
  branch?: string;
  author?: { name: string; email: string };
}

export interface CheckpointRef {
  sha: string;
  label: string;
  ts: number;
  green?: boolean;
}

const q = (x: string) => `'${x.replace(/'/g, `'\\''`)}'`;

export async function isGitRepo(env: Environment): Promise<boolean> {
  const r = await env.exec('git rev-parse --is-inside-work-tree', { timeoutMs: 15_000 }).catch(() => null);
  return !!r && r.exitCode === 0 && r.stdout.trim() === 'true';
}

/** True when the environment's cwd is the repository's top level (not a subdirectory of a larger repo). */
export async function isGitRoot(env: Environment): Promise<boolean> {
  const r = await env.exec('git rev-parse --show-prefix', { timeoutMs: 15_000 }).catch(() => null);
  return !!r && r.exitCode === 0 && r.stdout.trim() === '';
}

/** Uncommitted changes, including untracked (non-ignored) files. */
export async function gitIsDirty(env: Environment): Promise<boolean> {
  const r = await env.exec('git status --porcelain', { timeoutMs: 30_000 }).catch(() => null);
  return !!r && r.exitCode === 0 && r.stdout.trim() !== '';
}

export async function gitCommitAll(env: Environment, message: string, author?: { name: string; email: string }): Promise<string | null> {
  const a = author ?? { name: 'harness-forge', email: 'harness@localhost' };
  const cmd = `git add -A && (git diff --cached --quiet || git -c user.name=${q(a.name)} -c user.email=${q(a.email)} commit -q --no-verify -m ${q(message)}) && git rev-parse HEAD`;
  const r = await env.exec(cmd, { timeoutMs: 120_000 });
  return r.exitCode === 0 ? r.stdout.trim().split('\n').pop()! : null;
}

export async function gitRollback(env: Environment, sha: string): Promise<boolean> {
  const r = await env.exec(`git reset -q --hard ${q(sha)} && git clean -qfd`, { timeoutMs: 120_000 });
  return r.exitCode === 0;
}

export async function gitTag(env: Environment, tag: string, sha = 'HEAD'): Promise<boolean> {
  const r = await env.exec(`git tag -f ${q(tag)} ${q(sha)}`, { timeoutMs: 30_000 });
  return r.exitCode === 0;
}

export async function gitHead(env: Environment): Promise<string | null> {
  const r = await env.exec('git rev-parse HEAD', { timeoutMs: 15_000 }).catch(() => null);
  return r && r.exitCode === 0 ? r.stdout.trim() : null;
}

export function getCheckpoints(session: SessionHandle): CheckpointRef[] {
  return (session.state.get('checkpoints') as CheckpointRef[] | undefined) ?? [];
}

export function gitCheckpoints(opts: GitCheckpointOptions = {}): HarnessPlugin {
  const on = new Set(opts.on ?? ['stop']);
  const every = opts.everyNChanges ?? 5;
  // Per session: one plugin instance may serve several sessions (outer-loop episodes), possibly in different workspaces.
  const perSession = new WeakMap<SessionHandle, { changes: number; ready: Promise<boolean> | null }>();
  const stateOf = (session: SessionHandle) => {
    let s = perSession.get(session);
    if (!s) perSession.set(session, (s = { changes: 0, ready: null }));
    return s;
  };

  const ensure = (session: SessionHandle): Promise<boolean> => (stateOf(session).ready ??= prepare(session));
  const prepare = async (session: SessionHandle): Promise<boolean> => {
    const env = session.config.env;
    if (!(await isGitRepo(env))) {
      if (!opts.init) return false;
      await env.exec('git init -q', { timeoutMs: 30_000 });
    } else if (!(await isGitRoot(env))) {
      // `git add -A` and branch switches would act on the enclosing repository, not just this workspace.
      session.emit({ type: 'custom', sessionId: session.id, agentPath: session.agentPath, ts: Date.now(), name: 'checkpoint.disabled', data: { reason: 'workspace is a subdirectory of a larger git repository' } });
      return false;
    }
    {
      // .harness/ holds the harness's own journals and spill files: never part of the user's history
      const exclude = ['.harness/', ...(opts.exclude ?? [])];
      const prev = (await env.exists('.git/info/exclude')) ? await env.readFile('.git/info/exclude') : '';
      const add = exclude.filter((e) => !prev.split('\n').includes(e));
      if (add.length) await env.writeFile('.git/info/exclude', `${prev}\n${add.join('\n')}\n`);
    }
    // Create the checkpoint branch if missing. If it exists, point HEAD at it without touching the
    // working tree (like `checkout -B`), but keep its earlier checkpoints: the next commit snapshots
    // the current tree on top of the branch tip instead of resetting the branch.
    if (opts.branch) {
      const ref = q(`refs/heads/${opts.branch}`);
      await env.exec(`if git rev-parse -q --verify ${ref} >/dev/null; then git symbolic-ref HEAD ${ref}; else git checkout -q -b ${q(opts.branch)}; fi`, { timeoutMs: 30_000 });
    }
    return true;
  };

  const commit = async (session: SessionHandle, label: string) => {
    if (!(await ensure(session))) return;
    const sha = await gitCommitAll(session.config.env, `${opts.messagePrefix ?? 'checkpoint'}: ${label} (turn ${session.turn})`, opts.author);
    if (!sha) return;
    const list = getCheckpoints(session);
    if (list.at(-1)?.sha === sha) return;
    list.push({ sha, label, ts: Date.now() });
    session.state.set('checkpoints', list);
    session.emit({ type: 'custom', sessionId: session.id, agentPath: session.agentPath, ts: Date.now(), name: 'checkpoint', data: { sha, label } });
  };

  return {
    name: 'git-checkpoints',
    hooks: [
      {
        event: 'tool.result',
        name: 'checkpoint:changes',
        tier: 'observer',
        priority: 950,
        handler: async ({ payload, session }) => {
          if (!on.has('files-changed')) return;
          const s = stateOf(session);
          if ((payload.result.meta?.filesChanged as unknown[] | undefined)?.length || payload.call.name === 'bash') s.changes++;
          if (s.changes >= every) {
            s.changes = 0;
            await commit(session, `after ${payload.call.name}`);
          }
        },
      },
      { event: 'turn.end', name: 'checkpoint:turn', tier: 'observer', priority: 950, handler: async ({ session }) => void (on.has('turn') && (await commit(session, 'turn'))) },
      { event: 'compact.before', name: 'checkpoint:compact', tier: 'observer', priority: 950, handler: async ({ session }) => void (on.has('compact') && (await commit(session, 'before context reset'))) },
      { event: 'session.end', name: 'checkpoint:stop', tier: 'observer', priority: 950, handler: async ({ payload, session }) => void (on.has('stop') && (await commit(session, `session ${payload.result.status}`))) },
    ],
  };
}
