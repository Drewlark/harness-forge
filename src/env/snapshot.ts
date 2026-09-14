/**
 * Filesystem snapshots for plain local directories, and a `withSnapshots(env)`
 * decorator that adds snapshot/restore/fork to a LocalEnvironment (or subclass).
 *
 * Why: local providers have no native snapshots, but can emulate filesystem-only
 * snapshots cheaply with APFS `clonefile` (`cp -c`) on macOS or reflinks on Linux
 * (research/03 §7.2: capabilities must mark these `via-snapshot`, filesystem-only —
 * background processes do not survive a restore). Snapshots enable rollback after a
 * failed attempt and best-of-N forks without git.
 *
 * Semantics:
 *  - `cloneDir(src, dest)`: macOS `cp -c -R -p` (copy-on-write clone; falls back to
 *    `cp -R -p` on non-APFS volumes), Linux `cp -a --reflink=auto`, final fallback
 *    `fs.cp` with COPYFILE_FICLONE. `dest` must not exist.
 *  - `snapshotDir(dir)` → absolute path of the snapshot (under
 *    os.tmpdir()/hforge-snapshots by default).
 *  - `restoreDir(dir, snap)`: clones the snapshot to a sibling staging dir FIRST (so a
 *    failed copy leaves `dir` untouched), then swaps contents in place (the directory
 *    inode is kept, so processes whose cwd is `dir` keep working).
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Environment } from '../core/types.ts';
import { newId } from '../core/util.ts';
import { LocalEnvironment } from './local.ts';

export type CloneMethod = 'apfs-clone' | 'reflink-or-copy' | 'copy';

function runCp(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('cp', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
    child.on('error', (e) => resolve({ code: -1, stderr: e.message }));
    child.on('close', (code) => resolve({ code: code ?? 1, stderr }));
  });
}

/** Copy a directory tree to a new path using the cheapest copy-on-write mechanism available. */
export async function cloneDir(src: string, dest: string): Promise<CloneMethod> {
  const from = path.resolve(src);
  const to = path.resolve(dest);
  if (fs.existsSync(to)) throw new Error(`cloneDir: destination already exists: ${to}`);
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  if (process.platform === 'darwin') {
    if ((await runCp(['-c', '-R', '-p', from, to])).code === 0) return 'apfs-clone';
    await fs.promises.rm(to, { recursive: true, force: true });
    if ((await runCp(['-R', '-p', from, to])).code === 0) return 'copy';
  } else if (process.platform === 'linux') {
    if ((await runCp(['-a', '--reflink=auto', from, to])).code === 0) return 'reflink-or-copy';
  }
  await fs.promises.rm(to, { recursive: true, force: true });
  await fs.promises.cp(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true, mode: fs.constants.COPYFILE_FICLONE });
  return 'copy';
}

export const DEFAULT_SNAPSHOT_STORE = path.join(os.tmpdir(), 'hforge-snapshots');

/** Snapshot a directory; returns the snapshot's absolute path. */
export async function snapshotDir(dir: string, opts: { store?: string; label?: string } = {}): Promise<string> {
  const store = path.resolve(opts.store ?? DEFAULT_SNAPSHOT_STORE);
  await fs.promises.mkdir(store, { recursive: true });
  const name = `${(opts.label ?? 'snap').replace(/[^a-zA-Z0-9_.-]/g, '-')}-${newId('s').split('_')[1]}`;
  const dest = path.join(store, name);
  await cloneDir(dir, dest);
  return dest;
}

/** Restore `dir` to the contents of `snapshot` (in place: dir inode kept). */
export async function restoreDir(dir: string, snapshot: string): Promise<void> {
  const target = path.resolve(dir);
  const snap = path.resolve(snapshot);
  if (!fs.existsSync(snap)) throw new Error(`restoreDir: snapshot not found: ${snap}`);
  const staging = path.join(path.dirname(target), `.${path.basename(target)}.hforge-restore-${newId('r').split('_')[1]}`);
  await cloneDir(snap, staging);
  try {
    await fs.promises.mkdir(target, { recursive: true });
    for (const e of await fs.promises.readdir(target)) await fs.promises.rm(path.join(target, e), { recursive: true, force: true });
    for (const e of await fs.promises.readdir(staging)) await fs.promises.rename(path.join(staging, e), path.join(target, e));
  } finally {
    await fs.promises.rm(staging, { recursive: true, force: true });
  }
}

export async function removeSnapshot(snapshot: string): Promise<void> {
  await fs.promises.rm(path.resolve(snapshot), { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// Decorator
// ---------------------------------------------------------------------------

export interface SnapshotCapable {
  snapshot(label?: string): Promise<string>;
  restore(snapshotId: string): Promise<void>;
  fork(label?: string): Promise<Environment>;
  listSnapshots(): string[];
  dropSnapshot(snapshotId: string): Promise<void>;
}

export interface WithSnapshotsOptions<T extends Environment> {
  store?: string;
  /** Build the environment for a forked copy rooted at `dir`. Default: same class, same options, new cwd (LocalEnvironment subclasses). */
  forkFactory?: (dir: string, parent: T) => Environment | Promise<Environment>;
  /** Keep snapshot copies when the environment is disposed. Default false. */
  keepOnDispose?: boolean;
}

function defaultForkFactory(dir: string, parent: Environment): Environment {
  if (parent instanceof LocalEnvironment) {
    const opts = (parent as unknown as { opts: Record<string, unknown> }).opts;
    if (parent.constructor === LocalEnvironment) return new LocalEnvironment({ ...(opts as { cwd: string }), cwd: dir });
    // Sandboxed subclasses own their tmpDir/wrapCommand; let the new instance create its own.
    const Ctor = parent.constructor as unknown as new (o: Record<string, unknown>) => Environment;
    const { wrapCommand: _w, tmpDir: _t, kind: _k, ...rest } = opts;
    return new Ctor({ ...rest, cwd: dir });
  }
  throw new Error(`withSnapshots: fork of a "${parent.kind}" environment needs a forkFactory`);
}

/**
 * Add filesystem snapshots (APFS clone / reflink copies of `env.cwd`) to an environment.
 * Returns a proxy: every other member delegates to `env`.
 */
export function withSnapshots<T extends Environment>(env: T, opts: WithSnapshotsOptions<T> = {}): T & SnapshotCapable {
  const snaps = new Map<string, string>();
  const forks = new Set<string>();
  const extra: SnapshotCapable & { dispose(): Promise<void>; describe(): string } = {
    async snapshot(label = 'snap') {
      const p = await snapshotDir(env.cwd, { store: opts.store, label });
      const id = path.basename(p);
      snaps.set(id, p);
      return id;
    },
    async restore(id) {
      const p = snaps.get(id);
      if (!p) throw new Error(`unknown snapshot ${id} (known: ${[...snaps.keys()].join(', ') || 'none'})`);
      await restoreDir(env.cwd, p);
    },
    async fork(label = 'fork') {
      const dir = path.join(path.resolve(opts.store ?? DEFAULT_SNAPSHOT_STORE), 'forks', `${label.replace(/[^a-zA-Z0-9_.-]/g, '-')}-${newId('f').split('_')[1]}`);
      await cloneDir(env.cwd, dir);
      forks.add(dir);
      let child: Environment;
      try {
        child = await (opts.forkFactory ?? defaultForkFactory)(dir, env);
      } catch (e) {
        await fs.promises.rm(dir, { recursive: true, force: true });
        throw e;
      }
      const wrapped = withSnapshots(child, { store: opts.store, keepOnDispose: opts.keepOnDispose });
      const childDispose = wrapped.dispose.bind(wrapped);
      return new Proxy(wrapped, {
        get(t, k, r) {
          if (k === 'dispose') {
            return async () => {
              await childDispose();
              await fs.promises.rm(dir, { recursive: true, force: true });
              forks.delete(dir);
            };
          }
          return Reflect.get(t, k, r);
        },
      });
    },
    listSnapshots() {
      return [...snaps.keys()];
    },
    async dropSnapshot(id) {
      const p = snaps.get(id);
      if (p) await removeSnapshot(p);
      snaps.delete(id);
    },
    async dispose() {
      await env.dispose();
      if (!opts.keepOnDispose) for (const p of snaps.values()) await removeSnapshot(p);
      snaps.clear();
    },
    describe() {
      const base = env.describe?.() ?? `${env.kind} environment at ${env.cwd}`;
      return `${base} (filesystem snapshots available; running processes are not captured)`;
    },
  };
  return new Proxy(env, {
    get(target, prop) {
      if (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(extra, prop)) return (extra as unknown as Record<string, unknown>)[prop];
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
    has(target, prop) {
      return (typeof prop === 'string' && Object.prototype.hasOwnProperty.call(extra, prop)) || Reflect.has(target, prop);
    },
  }) as T & SnapshotCapable;
}
