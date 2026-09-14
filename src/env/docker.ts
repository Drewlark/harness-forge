/**
 * DockerEnvironment — commands run in a long-lived container; the workspace is a
 * host directory bind-mounted into it.
 *
 * Why: containers give Linux parity and image-defined toolchains (Harbor/Terminal-
 * Bench, verifiers `docker` runtime). They share the host kernel, so they are good
 * for reproducibility but weak against a hostile agent (research/03 §1.1, §1.6);
 * mounting docker.sock is equivalent to host root and is never done here.
 *
 * Semantics:
 *  - Lifecycle: lazily `docker run -d --init … <image> sleep infinity` on first use;
 *    `dispose()` → `docker rm -f` (+ removes snapshot images unless keepSnapshots).
 *  - Hardening defaults: `--security-opt no-new-privileges`, `--cap-drop ALL` +
 *    minimal caps, `--pids-limit 1024`; resource limits via `resources`.
 *  - Network: `none` → `--network none`; `all` → default bridge; `allowlist` cannot be
 *    enforced without an egress sidecar on an internal network, so it is refused unless
 *    `allowUnenforcedNetworkAllowlist` + `proxyUrl` (advisory proxy env only) — fail
 *    closed per research/03 §7.3.
 *  - `exec` → `docker exec [-i] -w <cwd> -e HFORGE_EXEC_ID=… <id> /bin/sh -c <cmd>`. On
 *    timeout/abort the harness kills every process carrying that exec id (scanning
 *    /proc/*\/environ), since killing the docker CLI does not stop the container process.
 *  - `cwd` (and all Environment paths) are container paths. File ops under the
 *    workspace mount go straight to the host directory; other paths go through
 *    `docker exec`.
 *  - `snapshot()` = `docker commit` (container fs; bind mounts are NOT included) +
 *    an APFS-clone/`cp` snapshot of the host workspace; `restore()` recreates the
 *    container from the image and restores the workspace; `fork()` = snapshot + a new
 *    container over a cloned workspace.
 * All docker invocations go through an injectable CommandRunner (unit tests).
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import posix from 'node:path/posix';
import type { DirEntry, Environment, ExecOptions, ExecResult, FileStat } from '../core/types.ts';
import { newId } from '../core/util.ts';
import { spawnCapture } from './local.ts';
import { describeNetworkPolicy, type NetworkPolicy } from './policy.ts';
import { proxyEnv } from './proxy.ts';
import { cloneDir, removeSnapshot, restoreDir, snapshotDir } from './snapshot.ts';

export interface CommandRunOptions {
  timeoutMs?: number;
  stdin?: string;
  signal?: AbortSignal;
  maxOutputBytes?: number;
}

export type CommandRunner = (file: string, args: string[], opts: CommandRunOptions) => Promise<ExecResult>;

export const defaultCommandRunner: CommandRunner = (file, args, o) =>
  spawnCapture(file, args, {
    cwd: process.cwd(),
    env: process.env,
    timeoutMs: o.timeoutMs ?? 120_000,
    stdin: o.stdin,
    signal: o.signal,
    maxOutputBytes: o.maxOutputBytes ?? 2_000_000,
  });

export interface DockerEnvironmentOptions {
  image: string;
  /** Host directory mounted as the workspace. */
  hostWorkspace: string;
  /** Container mount point and default cwd. Default /workspace. */
  workdir?: string;
  network?: NetworkPolicy;
  allowUnenforcedNetworkAllowlist?: boolean;
  /** Proxy URL (reachable from the container) used in advisory allowlist mode. */
  proxyUrl?: string;
  resources?: { cpus?: number; memoryMb?: number; pidsLimit?: number };
  /** Container user, e.g. "1000:1000" (recommended on Linux hosts so bind-mounted files stay user-owned). */
  user?: string;
  env?: Record<string, string>;
  mounts?: Array<{ source: string; target: string; readOnly?: boolean }>;
  capDrop?: string[];
  capAdd?: string[];
  readOnlyRootfs?: boolean;
  extraRunArgs?: string[];
  dockerPath?: string;
  runner?: CommandRunner;
  name?: string;
  shell?: string;
  defaultTimeoutMs?: number;
  maxOutputBytes?: number;
  /** Keep committed snapshot images on dispose. Default false. */
  keepSnapshots?: boolean;
  /** Directory for workspace snapshots. Default os.tmpdir()/hforge-snapshots. */
  snapshotStore?: string;
  /** Delete hostWorkspace on dispose (used by forks). Default false. */
  ownsWorkspace?: boolean;
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export class DockerEnvironment implements Environment {
  readonly id = newId('env');
  readonly kind = 'docker';
  readonly cwd: string;
  readonly hostWorkspace: string;
  private o: DockerEnvironmentOptions;
  private containerId: string | null = null;
  private starting: Promise<string> | null = null;
  private snapshots = new Map<string, { image: string; dir: string }>();
  private image: string;
  private disposed = false;

  constructor(opts: DockerEnvironmentOptions) {
    const net = opts.network ?? { mode: 'none' };
    if (net.mode === 'allowlist' && !(opts.allowUnenforcedNetworkAllowlist && opts.proxyUrl)) {
      throw new Error(
        'DockerEnvironment cannot enforce a network allowlist by itself. Use network { mode: "none" } (recommended) or { mode: "all" }, or run an egress proxy sidecar and pass proxyUrl + allowUnenforcedNetworkAllowlist: true.',
      );
    }
    this.o = { ...opts, network: net };
    this.image = opts.image;
    this.cwd = opts.workdir ?? '/workspace';
    this.hostWorkspace = path.resolve(opts.hostWorkspace);
  }

  private get docker(): string {
    return this.o.dockerPath ?? 'docker';
  }

  private run(args: string[], o: CommandRunOptions = {}): Promise<ExecResult> {
    return (this.o.runner ?? defaultCommandRunner)(this.docker, args, o);
  }

  /** `docker run` argv for the current image (exported for inspection/tests). */
  runArgs(name: string): string[] {
    const o = this.o;
    const a = ['run', '-d', '--init', '--name', name, '--label', 'harness-forge=1', '--label', `harness-forge.env=${this.id}`];
    a.push('-v', `${this.hostWorkspace}:${this.cwd}`, '-w', this.cwd);
    for (const m of o.mounts ?? []) a.push('-v', `${path.resolve(m.source)}:${m.target}${m.readOnly ? ':ro' : ''}`);
    a.push('--network', o.network!.mode === 'none' ? 'none' : 'bridge');
    a.push('--security-opt', 'no-new-privileges');
    for (const c of o.capDrop ?? ['ALL']) a.push('--cap-drop', c);
    for (const c of o.capAdd ?? ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETUID', 'SETGID', 'KILL']) a.push('--cap-add', c);
    a.push('--pids-limit', String(o.resources?.pidsLimit ?? 1024));
    if (o.resources?.cpus) a.push('--cpus', String(o.resources.cpus));
    if (o.resources?.memoryMb) a.push('--memory', `${o.resources.memoryMb}m`);
    if (o.readOnlyRootfs) a.push('--read-only', '--tmpfs', '/tmp');
    if (o.user) a.push('--user', o.user);
    for (const [k, v] of Object.entries(this.baseEnv())) a.push('-e', `${k}=${v}`);
    a.push(...(o.extraRunArgs ?? []), this.image, 'sleep', 'infinity');
    return a;
  }

  private baseEnv(): Record<string, string> {
    return { ...(this.o.network!.mode === 'allowlist' && this.o.proxyUrl ? proxyEnv(this.o.proxyUrl) : {}), ...(this.o.env ?? {}) };
  }

  /** Start the container if needed; returns its id. */
  async start(): Promise<string> {
    if (this.disposed) throw new Error(`docker environment ${this.id} is disposed`);
    if (this.containerId) return this.containerId;
    if (!this.starting) {
      this.starting = (async () => {
        await fs.mkdir(this.hostWorkspace, { recursive: true });
        const name = this.o.name ?? `hforge-${this.id.replace(/[^a-zA-Z0-9_.-]/g, '-')}`;
        const r = await this.run(this.runArgs(name), { timeoutMs: 300_000 });
        if (r.exitCode !== 0) throw new Error(`docker run failed (exit ${r.exitCode}): ${r.stderr.trim() || r.stdout.trim()}`);
        this.containerId = r.stdout.trim().split('\n').pop()!.trim();
        return this.containerId;
      })().finally(() => {
        this.starting = null;
      });
    }
    return this.starting;
  }

  get container(): string | null {
    return this.containerId;
  }

  describe(): string {
    return `Docker container (image ${this.image}), workspace ${this.cwd} (bind-mounted from the host); ${describeNetworkPolicy(this.o.network!)}${this.o.network!.mode === 'allowlist' ? ' (advisory: direct connections are not blocked)' : ''}.`;
  }

  resolve(p: string): string {
    return posix.resolve(this.cwd, p);
  }

  /** Host path for a container path inside the workspace mount, else null. */
  hostPath(containerPath: string): string | null {
    const abs = this.resolve(containerPath);
    if (abs === this.cwd) return this.hostWorkspace;
    if (!abs.startsWith(this.cwd + '/')) return null;
    return path.join(this.hostWorkspace, ...abs.slice(this.cwd.length + 1).split('/'));
  }

  execArgs(container: string, command: string, o: ExecOptions, execId: string): string[] {
    const a = ['exec'];
    if (o.stdin !== undefined) a.push('-i');
    a.push('-w', o.cwd ? this.resolve(o.cwd) : this.cwd, '-e', `HFORGE_EXEC_ID=${execId}`);
    if (this.o.user) a.push('-u', this.o.user);
    for (const [k, v] of Object.entries(o.env ?? {})) a.push('-e', `${k}=${v}`);
    a.push(container, this.o.shell ?? '/bin/sh', '-c', command);
    return a;
  }

  async exec(command: string, o: ExecOptions = {}): Promise<ExecResult> {
    const container = await this.start();
    const execId = newId('x').replace(/[^a-zA-Z0-9_]/g, '');
    const timeoutMs = o.timeoutMs ?? this.o.defaultTimeoutMs ?? 120_000;
    const r = await this.run(this.execArgs(container, command, o, execId), { timeoutMs, stdin: o.stdin, signal: o.signal, maxOutputBytes: o.maxOutputBytes ?? this.o.maxOutputBytes ?? 2_000_000 });
    if (r.timedOut || o.signal?.aborted) await this.killExec(container, execId);
    return r;
  }

  /** Kill every process in the container started by one exec (matched by env marker). */
  private async killExec(container: string, execId: string): Promise<void> {
    const script = `for d in /proc/[0-9]*; do if tr '\\0' '\\n' < "$d/environ" 2>/dev/null | grep -qx ${q(`HFORGE_EXEC_ID=${execId}`)}; then kill -KILL "\${d#/proc/}" 2>/dev/null; fi; done; true`;
    await this.run(['exec', '-u', '0', container, '/bin/sh', '-c', script], { timeoutMs: 15_000 }).catch(() => undefined);
  }

  private async containerSh(script: string, args: string[], stdin?: string): Promise<ExecResult> {
    const container = await this.start();
    const a = ['exec'];
    if (stdin !== undefined) a.push('-i');
    if (this.o.user) a.push('-u', this.o.user);
    a.push(container, '/bin/sh', '-c', script, 'sh', ...args);
    return this.run(a, { timeoutMs: 60_000, stdin, maxOutputBytes: 50_000_000 });
  }

  async readFile(p: string): Promise<string> {
    const h = this.hostPath(p);
    if (h) return fs.readFile(h, 'utf8');
    const r = await this.containerSh('cat -- "$1"', [this.resolve(p)]);
    if (r.exitCode !== 0) throw new Error(`ENOENT: cannot read ${p}: ${r.stderr.trim()}`);
    return r.stdout;
  }

  async writeFile(p: string, content: string): Promise<void> {
    const h = this.hostPath(p);
    if (h) {
      await fs.mkdir(path.dirname(h), { recursive: true });
      await fs.writeFile(h, content, 'utf8');
      return;
    }
    const r = await this.containerSh('mkdir -p -- "$(dirname -- "$1")" && cat > "$1"', [this.resolve(p)], content);
    if (r.exitCode !== 0) throw new Error(`cannot write ${p}: ${r.stderr.trim()}`);
  }

  async deleteFile(p: string): Promise<void> {
    const h = this.hostPath(p);
    if (h) {
      if (h === this.hostWorkspace) throw new Error('refusing to delete the workspace root');
      await fs.rm(h, { recursive: true, force: true });
      return;
    }
    await this.containerSh('rm -rf -- "$1"', [this.resolve(p)]);
  }

  async exists(p: string): Promise<boolean> {
    return (await this.stat(p)) !== null;
  }

  async stat(p: string): Promise<FileStat | null> {
    const h = this.hostPath(p);
    if (h) {
      const s = await fs.stat(h).catch(() => null);
      return s ? { size: s.size, mtimeMs: s.mtimeMs, isDir: s.isDirectory() } : null;
    }
    const r = await this.containerSh('stat -c "%s %Y %F" -- "$1"', [this.resolve(p)]);
    if (r.exitCode !== 0) return null;
    const [size, mtime, ...type] = r.stdout.trim().split(' ');
    return { size: Number(size), mtimeMs: Number(mtime) * 1000, isDir: type.join(' ') === 'directory' };
  }

  async listDir(p: string): Promise<DirEntry[]> {
    const h = this.hostPath(p);
    if (h) {
      const entries = await fs.readdir(h, { withFileTypes: true });
      return entries.map((e) => ({ name: e.name, isDir: e.isDirectory() })).sort((a, b) => a.name.localeCompare(b.name));
    }
    const r = await this.containerSh('ls -1Ap -- "$1"', [this.resolve(p)]);
    if (r.exitCode !== 0) throw new Error(`cannot list ${p}: ${r.stderr.trim()}`);
    return r.stdout
      .split('\n')
      .filter(Boolean)
      .map((l) => ({ name: l.replace(/\/$/, ''), isDir: l.endsWith('/') }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async snapshot(label = 'snap'): Promise<string> {
    const container = await this.start();
    const id = newId(label.replace(/[^a-zA-Z0-9_.-]/g, '-').toLowerCase());
    const tag = `hforge-snapshot:${id.toLowerCase()}`;
    const r = await this.run(['commit', '--pause=true', container, tag], { timeoutMs: 600_000 });
    if (r.exitCode !== 0) throw new Error(`docker commit failed: ${r.stderr.trim()}`);
    const dir = await snapshotDir(this.hostWorkspace, { store: this.o.snapshotStore, label: id });
    this.snapshots.set(id, { image: tag, dir });
    return id;
  }

  async restore(snapshotId: string): Promise<void> {
    const s = this.snapshots.get(snapshotId);
    if (!s) throw new Error(`unknown snapshot ${snapshotId}`);
    await this.removeContainer();
    this.image = s.image;
    await restoreDir(this.hostWorkspace, s.dir);
    await this.start();
  }

  async fork(label = 'fork'): Promise<Environment> {
    const snap = await this.snapshot(label);
    const s = this.snapshots.get(snap)!;
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hforge-docker-fork-'));
    await fs.rm(dir, { recursive: true, force: true });
    await cloneDir(s.dir, dir);
    // The child container is based on the parent's snapshot image; `docker rmi -f` on parent dispose only untags it.
    return new DockerEnvironment({ ...this.o, image: s.image, hostWorkspace: dir, name: undefined, ownsWorkspace: true });
  }

  private async removeContainer(): Promise<void> {
    if (this.starting) await this.starting.catch(() => undefined);
    if (!this.containerId) return;
    const id = this.containerId;
    this.containerId = null;
    await this.run(['rm', '-f', id], { timeoutMs: 60_000 });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    await this.removeContainer();
    this.disposed = true;
    for (const s of this.snapshots.values()) {
      if (!this.o.keepSnapshots) await this.run(['rmi', '-f', s.image], { timeoutMs: 60_000 }).catch(() => undefined);
      await removeSnapshot(s.dir);
    }
    this.snapshots.clear();
    if (this.o.ownsWorkspace) await fs.rm(this.hostWorkspace, { recursive: true, force: true });
  }
}
