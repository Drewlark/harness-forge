/**
 * WorktreeEnvironment — an environment rooted at a dedicated git worktree + branch.
 *
 * Why: git worktrees are the cheapest local isolation for parallel agents and
 * best-of-N attempts over repo-only state — each attempt gets its own checkout and
 * branch, snapshots are commits, forks are new worktrees, and results come back via
 * ordinary merges (research/03 §7.2: "git worktrees for repo-only state", filesystem-
 * only, `via-snapshot` fork; Claude Code/Codex parallel-agent practice).
 *
 * Semantics:
 *  - `createWorktree(repo, {branch, base, dir})`: `git worktree add -b <branch> <dir> <base>`
 *    (default branch `hforge/wt-<id>`, base HEAD, dir under os.tmpdir()).
 *  - Commands, background processes (`spawnProcess`) and file ops delegate to an inner
 *    environment built by `inner(info)` (default LocalEnvironment at the worktree).
 *    A sandboxed inner env must be able to write `info.gitDir` (inside the main
 *    repo's .git/worktrees/) for git to work.
 *  - `snapshot()` = `git add -A` + commit on the worktree branch (no commit if clean) →
 *    sha. Ignored files are not captured. `restore(sha)` = `reset --hard` + `clean -fd`.
 *  - `fork(label)`: commits WIP first (`forkWip: 'commit'`, default) or ignores it, then
 *    creates a new worktree + branch from HEAD.
 *  - `mergeInto(target, {strategy})`: merge (`--no-ff`), squash, or rebase-then-ff;
 *    conflicts are listed and the operation is aborted by default, leaving both trees clean.
 *  - `dispose({keepBranch})`: removes the worktree; the branch is deleted only if this
 *    env created it and (by default) it has no commits beyond its base — agent work
 *    is never silently discarded.
 * Git runs on the host (not through the inner env), with hooks disabled for commits.
 */
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DirEntry, Environment, ExecOptions, ExecResult, FileStat } from '../core/types.ts';
import { newId } from '../core/util.ts';
import { LocalEnvironment, canSpawnProcesses, spawnCapture, type SpawnProcessOptions } from './local.ts';
import { canonicalPath } from './policy.ts';

export interface GitIdentity {
  name: string;
  email: string;
}

const FALLBACK_IDENTITY: GitIdentity = { name: 'harness-forge', email: 'harness-forge@localhost' };

export async function git(cwd: string, args: string[], o: { timeoutMs?: number; env?: Record<string, string> } = {}): Promise<ExecResult> {
  return spawnCapture('git', args, {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...(o.env ?? {}) },
    timeoutMs: o.timeoutMs ?? 120_000,
    maxOutputBytes: 20_000_000,
  });
}

async function gitOk(cwd: string, args: string[], o: { timeoutMs?: number; env?: Record<string, string> } = {}): Promise<string> {
  const r = await git(cwd, args, o);
  if (r.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed (exit ${r.exitCode}) in ${cwd}: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

/** Env vars supplying a commit identity when the repo has none configured (or `author` is given). */
async function identityEnv(cwd: string, author?: GitIdentity): Promise<Record<string, string>> {
  let id = author;
  if (!id) {
    const email = (await git(cwd, ['config', '--get', 'user.email'])).stdout.trim();
    const name = (await git(cwd, ['config', '--get', 'user.name'])).stdout.trim();
    if (email && name) return {};
    id = FALLBACK_IDENTITY;
  }
  return { GIT_AUTHOR_NAME: id.name, GIT_AUTHOR_EMAIL: id.email, GIT_COMMITTER_NAME: id.name, GIT_COMMITTER_EMAIL: id.email };
}

export interface CreateWorktreeOptions {
  branch?: string;
  /** Commit-ish to branch from. Default HEAD. */
  base?: string;
  /** Worktree directory. Default os.tmpdir()/hforge-worktrees/<branch>-<rand>. */
  dir?: string;
}

export interface WorktreeInfo {
  /** Top level of the repository the worktree was created from. */
  repoDir: string;
  dir: string;
  branch: string;
  /** Sha the branch started from. */
  base: string;
  /** This worktree's private git dir (…/.git/worktrees/<name>). */
  gitDir: string;
  /** Shared git dir (objects, refs). */
  commonDir: string;
  /** Whether the branch was created by createWorktree. */
  createdBranch: boolean;
}

const DEFAULT_WORKTREE_PARENT = 'hforge-worktrees';
const sanitize = (s: string) => s.replace(/[^a-zA-Z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '') || 'wt';

export async function createWorktree(repoDir: string, opts: CreateWorktreeOptions = {}): Promise<WorktreeInfo> {
  const top = await gitOk(repoDir, ['rev-parse', '--show-toplevel']).catch((e: Error) => {
    throw new Error(`createWorktree: ${repoDir} is not inside a git repository (${e.message})`);
  });
  const baseRef = opts.base ?? 'HEAD';
  const base = await gitOk(top, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]).catch(() => {
    throw new Error(`createWorktree: base "${baseRef}" is not a commit${baseRef === 'HEAD' ? ' (does the repository have any commits?)' : ''}`);
  });
  const branch = opts.branch ?? `hforge/wt-${newId('w').split('_')[1]}`;
  const dir = path.resolve(opts.dir ?? path.join(os.tmpdir(), DEFAULT_WORKTREE_PARENT, `${sanitize(branch)}-${Math.random().toString(36).slice(2, 8)}`));
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const exists = (await git(top, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`])).exitCode === 0;
  if (exists) await gitOk(top, ['worktree', 'add', dir, branch]);
  else await gitOk(top, ['worktree', 'add', '-b', branch, dir, base]);
  const real = canonicalPath(dir);
  const gitDir = await gitOk(real, ['rev-parse', '--absolute-git-dir']);
  const common = await gitOk(real, ['rev-parse', '--git-common-dir']);
  return {
    repoDir: canonicalPath(top),
    dir: real,
    branch,
    base: exists ? await gitOk(real, ['rev-parse', 'HEAD']) : base,
    gitDir: canonicalPath(gitDir),
    commonDir: canonicalPath(path.resolve(real, common)),
    createdBranch: !exists,
  };
}

export type MergeStrategy = 'merge' | 'rebase' | 'squash';

export interface MergeOptions {
  strategy?: MergeStrategy;
  message?: string;
  /** Commit uncommitted work in the source worktree first. Default true. */
  commitWip?: boolean;
  /** Abort (restore both trees) when conflicts occur. Default true. */
  abortOnConflict?: boolean;
}

export interface MergeResult {
  ok: boolean;
  strategy: MergeStrategy;
  /** Target HEAD after a successful merge. */
  sha?: string;
  conflicts: string[];
  /** True when a conflicting operation was aborted. */
  aborted?: boolean;
  output: string;
}

export interface WorktreeEnvironmentOptions {
  /** Build the environment commands/file ops run in. Default: LocalEnvironment at the worktree. */
  inner?: (info: WorktreeInfo) => Environment | Promise<Environment>;
  /** What fork() does with uncommitted work. Default 'commit'. */
  forkWip?: 'commit' | 'ignore';
  /** Default for dispose(): true / false / 'if-changed' (keep when the branch has commits beyond base). Default 'if-changed'. */
  keepBranchOnDispose?: boolean | 'if-changed';
  author?: GitIdentity;
}

export class WorktreeEnvironment implements Environment {
  readonly id = newId('env');
  readonly kind = 'worktree';
  readonly cwd: string;
  readonly info: WorktreeInfo;
  readonly inner: Environment;
  private opts: WorktreeEnvironmentOptions;
  private disposed = false;

  constructor(info: WorktreeInfo, inner: Environment, opts: WorktreeEnvironmentOptions = {}) {
    this.info = info;
    this.inner = inner;
    this.opts = opts;
    this.cwd = inner.cwd;
  }

  /** Create a worktree + branch and an environment rooted at it. */
  static async create(repoDir: string, opts: CreateWorktreeOptions & WorktreeEnvironmentOptions = {}): Promise<WorktreeEnvironment> {
    const info = await createWorktree(repoDir, opts);
    return WorktreeEnvironment.attach(info, opts);
  }

  static async attach(info: WorktreeInfo, opts: WorktreeEnvironmentOptions = {}): Promise<WorktreeEnvironment> {
    const inner = await (opts.inner ?? ((i: WorktreeInfo) => new LocalEnvironment({ cwd: i.dir })))(info);
    return new WorktreeEnvironment(info, inner, opts);
  }

  get branch(): string {
    return this.info.branch;
  }

  describe(): string {
    return `git worktree ${this.info.dir} on branch ${this.info.branch} (from ${this.info.base.slice(0, 10)}); ${this.inner.describe?.() ?? this.inner.kind}`;
  }

  // -- delegation ----------------------------------------------------------
  exec(command: string, opts?: ExecOptions): Promise<ExecResult> {
    return this.inner.exec(command, opts);
  }
  async spawnProcess(command: string, opts?: SpawnProcessOptions): Promise<ChildProcess> {
    if (!canSpawnProcesses(this.inner)) throw new Error(`the worktree's ${this.inner.kind} environment does not support background processes`);
    return this.inner.spawnProcess(command, opts);
  }
  readFile(p: string): Promise<string> {
    return this.inner.readFile(p);
  }
  writeFile(p: string, content: string): Promise<void> {
    return this.inner.writeFile(p, content);
  }
  async deleteFile(p: string): Promise<void> {
    if (!this.inner.deleteFile) throw new Error(`${this.inner.kind} environment does not support deleteFile`);
    return this.inner.deleteFile(p);
  }
  exists(p: string): Promise<boolean> {
    return this.inner.exists(p);
  }
  stat(p: string): Promise<FileStat | null> {
    return this.inner.stat(p);
  }
  listDir(p: string): Promise<DirEntry[]> {
    return this.inner.listDir(p);
  }
  resolve(p: string): string {
    return this.inner.resolve(p);
  }

  // -- git state -------------------------------------------------------------
  async head(): Promise<string> {
    return gitOk(this.info.dir, ['rev-parse', 'HEAD']);
  }

  async isDirty(): Promise<boolean> {
    return (await gitOk(this.info.dir, ['status', '--porcelain', '--untracked-files=all'])).length > 0;
  }

  /** Stage everything and commit if anything changed; returns HEAD. */
  async commitAll(message: string): Promise<string> {
    const dir = this.info.dir;
    await gitOk(dir, ['add', '-A']);
    if ((await git(dir, ['diff', '--cached', '--quiet'])).exitCode !== 0) {
      await gitOk(dir, ['-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', message], { env: await identityEnv(dir, this.opts.author) });
    }
    return this.head();
  }

  async snapshot(label = 'snapshot'): Promise<string> {
    return this.commitAll(`hforge snapshot: ${label}`);
  }

  async restore(sha: string): Promise<void> {
    await gitOk(this.info.dir, ['reset', '-q', '--hard', sha]);
    await gitOk(this.info.dir, ['clean', '-q', '-fd']);
  }

  async fork(label = 'fork', o: { wip?: 'commit' | 'ignore'; branch?: string; dir?: string } = {}): Promise<WorktreeEnvironment> {
    if ((o.wip ?? this.opts.forkWip ?? 'commit') === 'commit') await this.commitAll(`hforge wip before fork: ${label}`);
    const head = await this.head();
    const info = await createWorktree(this.info.dir, {
      base: head,
      branch: o.branch ?? `${this.info.branch}-${sanitize(label)}-${Math.random().toString(36).slice(2, 6)}`,
      dir: o.dir,
    });
    return WorktreeEnvironment.attach(info, this.opts);
  }

  /** Merge this worktree's branch into `target` (another worktree env or a checkout directory of the same repo). */
  async mergeInto(target: WorktreeEnvironment | string, o: MergeOptions = {}): Promise<MergeResult> {
    const strategy = o.strategy ?? 'merge';
    const tdir = typeof target === 'string' ? canonicalPath(target) : target.info.dir;
    const src = this.info.dir;
    const branch = this.info.branch;
    const abort = o.abortOnConflict ?? true;
    const message = o.message ?? `Merge ${branch} (${strategy})`;
    const env = await identityEnv(tdir, this.opts.author);
    if (o.commitWip ?? true) await this.commitAll(`hforge wip before ${strategy}`);
    if ((await gitOk(tdir, ['status', '--porcelain'])).length > 0) {
      return { ok: false, strategy, conflicts: [], output: `target ${tdir} has uncommitted changes; commit or stash them before merging` };
    }
    const unmerged = async (dir: string) => (await gitOk(dir, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);
    const fail = async (dir: string, r: ExecResult, abortArgs: string[]): Promise<MergeResult> => {
      const conflicts = await unmerged(dir);
      const output = `${r.stdout}${r.stderr}`.trim();
      if (conflicts.length && abort) {
        await git(dir, abortArgs, { env });
        return { ok: false, strategy, conflicts, aborted: true, output };
      }
      // Non-conflict failure: clean up any half-started operation (no-op when none is in progress).
      if (!conflicts.length) await git(dir, abortArgs, { env });
      return { ok: false, strategy, conflicts, aborted: false, output };
    };

    if (strategy === 'merge') {
      const r = await git(tdir, ['-c', 'commit.gpgsign=false', 'merge', '--no-ff', '--no-edit', '-m', message, branch], { env });
      if (r.exitCode !== 0) return fail(tdir, r, ['merge', '--abort']);
      return { ok: true, strategy, sha: await gitOk(tdir, ['rev-parse', 'HEAD']), conflicts: [], output: `${r.stdout}${r.stderr}`.trim() };
    }
    if (strategy === 'squash') {
      const r = await git(tdir, ['merge', '--squash', branch], { env });
      if (r.exitCode !== 0) return fail(tdir, r, ['reset', '-q', '--hard', 'HEAD']);
      if ((await git(tdir, ['diff', '--cached', '--quiet'])).exitCode !== 0) {
        await gitOk(tdir, ['-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', message], { env });
      }
      return { ok: true, strategy, sha: await gitOk(tdir, ['rev-parse', 'HEAD']), conflicts: [], output: `${r.stdout}${r.stderr}`.trim() };
    }
    // rebase: replay the source branch onto the target's HEAD, then fast-forward the target.
    const targetHead = await gitOk(tdir, ['rev-parse', 'HEAD']);
    const r = await git(src, ['-c', 'commit.gpgsign=false', 'rebase', targetHead], { env });
    if (r.exitCode !== 0) return fail(src, r, ['rebase', '--abort']);
    const ff = await git(tdir, ['merge', '--ff-only', branch], { env });
    if (ff.exitCode !== 0) return { ok: false, strategy, conflicts: [], output: `${ff.stdout}${ff.stderr}`.trim() };
    return { ok: true, strategy, sha: await gitOk(tdir, ['rev-parse', 'HEAD']), conflicts: [], output: `${r.stdout}${r.stderr}${ff.stdout}`.trim() };
  }

  async dispose(o: { keepBranch?: boolean } = {}): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    await this.inner.dispose();
    const { commonDir, dir, branch, base, createdBranch } = this.info;
    const rm = await git(commonDir, ['worktree', 'remove', '--force', dir]);
    if (rm.exitCode !== 0) {
      await fs.promises.rm(dir, { recursive: true, force: true });
      await git(commonDir, ['worktree', 'prune']);
    }
    // Tidy the shared default parent when it is empty (non-recursive rmdir fails otherwise).
    if (path.basename(path.dirname(dir)) === DEFAULT_WORKTREE_PARENT) await fs.promises.rmdir(path.dirname(dir)).catch(() => undefined);
    let keep = o.keepBranch ?? this.opts.keepBranchOnDispose ?? 'if-changed';
    if (keep === 'if-changed') {
      const count = await git(commonDir, ['rev-list', '--count', `${base}..refs/heads/${branch}`]);
      keep = count.exitCode !== 0 || Number(count.stdout.trim()) > 0;
    }
    if (!keep && createdBranch) await git(commonDir, ['branch', '-D', branch]);
  }
}
