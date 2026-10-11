/**
 * SandboxedEnvironment — shared base for OS-sandboxed local environments
 * (SeatbeltEnvironment on macOS, BwrapEnvironment on Linux).
 *
 * Why a shared base: the OS sandbox only constrains *child processes*. File tools
 * call `readFile`/`writeFile` in-process, so those must enforce the same
 * FilesystemPolicy or the sandbox is trivially bypassed by the edit tool (the
 * "MCP server / tool outside the sandbox" hole, research/03 §7.2). Everything that
 * isn't backend-specific lives here:
 *  - policy resolution (canonical paths, protected paths) and in-process enforcement
 *    (writes outside roots / to protected paths reject with an actionable error);
 *  - a private per-session tmp dir (`TMPDIR`, 0700, created on first exec), removed on dispose;
 *  - the allowlist EgressProxy lifecycle (started lazily, closed on dispose) and
 *    HTTP(S)_PROXY / ALL_PROXY / NO_PROXY env for commands;
 *  - EPERM annotation: srt's `annotateStderrWithSandboxFailures` explains denials to
 *    the model instead of leaving a bare "Operation not permitted" (research/03 §1.4);
 *  - runtime network-policy switching (`setNetworkPolicy`, research/03 §1.7: open
 *    during setup, closed for the agent phase);
 *  - dispose() kills in-flight commands and background processes (`spawnProcess`,
 *    sandboxed like exec) by process group so nothing leaks.
 */
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DirEntry, ExecOptions, ExecResult } from '../core/types.ts';
import { LocalEnvironment, type LocalEnvironmentOptions, type SpawnProcessOptions } from './local.ts';
import {
  canonicalPath,
  checkDelete,
  checkRead,
  checkWrite,
  describeFilesystemPolicy,
  describeNetworkPolicy,
  resolveFilesystemPolicy,
  validateNetworkPolicy,
  workspaceWritePolicy,
  type FilesystemPolicy,
  type NetworkPolicy,
  type PolicyDecision,
  type ResolvedFilesystemPolicy,
} from './policy.ts';
import { EgressProxy, proxyEnv, type EgressLogEntry } from './proxy.ts';

export interface SandboxedEnvironmentOptions extends Omit<LocalEnvironmentOptions, 'wrapCommand' | 'kind'> {
  /** Default: workspaceWritePolicy() — read all but credential stores, write the workspace, protected paths read-only. */
  filesystem?: FilesystemPolicy;
  /** Default: { mode: 'none' }. */
  network?: NetworkPolicy;
  /** Session tmp dir (writable, exported as TMPDIR). Default: a fresh dir under os.tmpdir(), removed on dispose. */
  tmpDir?: string;
  home?: string;
  /** Observe proxy decisions (allowlist mode). */
  onEgress?: (entry: EgressLogEntry) => void;
  /** DNS resolver for the egress proxy (tests). */
  proxyResolve?: (host: string) => Promise<string[]>;
}

const NET_FAILURE =
  /Could not resolve host|getaddrinfo|ENOTFOUND|EAI_AGAIN|nodename nor servname|Temporary failure in name resolution|Network is unreachable|Failed to connect|Couldn't connect|Connection refused|ECONNREFUSED|EPERM.*connect/i;

export class SandboxPolicyError extends Error {
  readonly code = 'EPERM_SANDBOX';
}

export abstract class SandboxedEnvironment extends LocalEnvironment {
  readonly tmpDir: string;
  readonly filesystemPolicy: FilesystemPolicy;
  protected resolvedFs: ResolvedFilesystemPolicy;
  protected networkPolicy: NetworkPolicy;
  protected proxy: EgressProxy | null = null;
  protected sbOpts: SandboxedEnvironmentOptions;
  private ownsTmp: boolean;
  private tmpReady = false;
  private inflight = new Set<AbortController>();
  private background = new Set<ChildProcess>();
  private disposed = false;
  /** Human name of the backend for describe(), e.g. "macOS Seatbelt sandbox (sandbox-exec)". */
  protected abstract readonly backendLabel: string;
  /** stderr patterns that indicate a filesystem denial on this backend. */
  protected denialPattern = /Operation not permitted|Read-only file system/;
  /** How /tmp behaves on this backend (for describe()). */
  protected tmpNote = '/tmp outside $TMPDIR is not writable';

  constructor(opts: SandboxedEnvironmentOptions, kind: string) {
    const holder: { self?: SandboxedEnvironment } = {};
    const cwd = canonicalPath(opts.cwd);
    const network = opts.network ?? { mode: 'none' };
    validateNetworkPolicy(network);
    const ownsTmp = !opts.tmpDir;
    // Path is fixed now (the policy needs it); the directory is created lazily on first exec.
    const tmpDir = canonicalPath(opts.tmpDir ?? path.join(os.tmpdir(), `hforge-${kind}-${randomBytes(6).toString('hex')}`));
    super({
      ...opts,
      cwd,
      kind,
      // In-process ops are governed by the policy, not by cwd confinement.
      confineToRoot: opts.confineToRoot ?? false,
      wrapCommand: (command, dir) => holder.self!.wrap(command, dir),
    });
    holder.self = this;
    this.sbOpts = opts;
    this.ownsTmp = ownsTmp;
    this.tmpDir = tmpDir;
    this.filesystemPolicy = opts.filesystem ?? workspaceWritePolicy();
    this.networkPolicy = network;
    this.resolvedFs = resolveFilesystemPolicy(this.filesystemPolicy, { cwd, home: opts.home, extraWriteRoots: [tmpDir] });
  }

  /** Build the sandboxed [file, args] for a shell command. */
  protected abstract wrap(command: string, cwd: string): [string, string[]];

  /** Called whenever the network policy (or proxy port) changes, e.g. to drop a cached profile. */
  protected onPolicyChange(): void {}

  get network(): NetworkPolicy {
    return this.networkPolicy;
  }

  get policy(): ResolvedFilesystemPolicy {
    return this.resolvedFs;
  }

  /** Port of the running egress proxy (allowlist mode), else undefined. */
  get proxyPort(): number | undefined {
    return this.proxy?.running ? this.proxy.port : undefined;
  }

  get egressLog(): readonly EgressLogEntry[] {
    return this.proxy?.log ?? [];
  }

  /** Switch network policy at runtime; takes effect for the next command. */
  async setNetworkPolicy(policy: NetworkPolicy): Promise<void> {
    validateNetworkPolicy(policy);
    this.networkPolicy = policy;
    if (policy.mode === 'allowlist') {
      this.proxy?.setPolicy(policy);
    } else if (this.proxy) {
      await this.proxy.close();
      this.proxy = null;
    }
    this.onPolicyChange();
  }

  protected async ensureProxy(): Promise<void> {
    if (this.networkPolicy.mode !== 'allowlist') return;
    if (!this.proxy) {
      this.proxy = new EgressProxy({ policy: this.networkPolicy, onDecision: this.sbOpts.onEgress, resolve: this.sbOpts.proxyResolve });
    }
    if (!this.proxy.running) {
      await this.proxy.start();
      this.onPolicyChange();
    }
  }

  /** Create the private session tmp dir (0700) on first use. */
  protected ensureTmpDir(): void {
    if (this.tmpReady) return;
    if (!this.ownsTmp) fs.mkdirSync(this.tmpDir, { recursive: true });
    else {
      try {
        fs.mkdirSync(this.tmpDir, { mode: 0o700 });
      } catch (e) {
        const st = (e as NodeJS.ErrnoException).code === 'EEXIST' ? fs.statSync(this.tmpDir) : null;
        if (!st || (typeof process.getuid === 'function' && st.uid !== process.getuid())) throw e;
      }
    }
    this.tmpReady = true;
  }

  /** Extra env for sandboxed commands. */
  protected commandEnv(): Record<string, string> {
    const env: Record<string, string> = { TMPDIR: this.tmpDir };
    if (this.proxy?.running) Object.assign(env, proxyEnv(this.proxy.url));
    return env;
  }

  async exec(command: string, o: ExecOptions = {}): Promise<ExecResult> {
    if (this.disposed) throw new Error(`${this.kind} environment ${this.id} is disposed`);
    this.ensureTmpDir();
    await this.ensureProxy();
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    if (o.signal?.aborted) ctl.abort();
    o.signal?.addEventListener('abort', onAbort, { once: true });
    this.inflight.add(ctl);
    const since = Date.now();
    try {
      const r = await super.exec(command, { ...o, env: { ...this.commandEnv(), ...(o.env ?? {}) }, signal: ctl.signal });
      return this.annotate(r, since);
    } finally {
      o.signal?.removeEventListener('abort', onAbort);
      this.inflight.delete(ctl);
    }
  }

  /** Background processes run inside the same sandbox, tmp dir and proxy env as exec(); dispose() kills them. */
  async spawnProcess(command: string, o: SpawnProcessOptions = {}): Promise<ChildProcess> {
    if (this.disposed) throw new Error(`${this.kind} environment ${this.id} is disposed`);
    this.ensureTmpDir();
    await this.ensureProxy();
    const child = await super.spawnProcess(command, { ...o, env: { ...this.commandEnv(), ...(o.env ?? {}) } });
    this.background.add(child); // kept after the leader exits: other members of its process group may still run
    return child;
  }

  /** Append policy explanations to stderr when a command hit the sandbox. */
  protected annotate(r: ExecResult, since: number): ExecResult {
    const hints: string[] = [];
    const out = `${r.stderr}\n${r.stdout}`;
    if (this.denialPattern.test(r.stderr)) {
      const roots = this.resolvedFs.writeAllow.join(', ') || 'nothing';
      hints.push(
        `[sandbox] Operation not permitted — blocked by sandbox policy: writes are allowed only under ${roots}; protected paths (.git/hooks, .git/config, shell rc files, .claude/, .vscode/, …) are read-only${this.resolvedFs.readDeny.length ? `; reads denied under ${this.resolvedFs.readDeny.join(', ')}` : ''}. Use a path inside the workspace or $TMPDIR instead of retrying.`,
      );
    }
    const blocked = (this.proxy?.log ?? []).filter((e) => !e.allowed && e.ts >= since);
    if (blocked.length) {
      const hosts = [...new Set(blocked.map((b) => `${b.host}:${b.port}`))];
      hints.push(`[sandbox] network request blocked by the sandbox proxy: ${hosts.join(', ')} (${blocked[0].reason}). Only allowlisted hosts are reachable.`);
    } else if (this.networkPolicy.mode !== 'all' && r.exitCode !== 0 && NET_FAILURE.test(out)) {
      hints.push(
        this.networkPolicy.mode === 'none'
          ? '[sandbox] network access is disabled by sandbox policy (mode none); outbound connections and DNS lookups fail.'
          : `[sandbox] direct network connections are blocked; traffic must go through the sandbox proxy (HTTP_PROXY/HTTPS_PROXY are set) and only reaches: ${this.networkPolicy.allow.join(', ')}.`,
      );
    }
    if (!hints.length) return r;
    return { ...r, stderr: `${r.stderr}${r.stderr.endsWith('\n') || !r.stderr ? '' : '\n'}${hints.join('\n')}` };
  }

  protected enforce(d: PolicyDecision, op: string, p: string): void {
    if (!d.allowed) {
      throw new SandboxPolicyError(`${op} "${p}" denied by sandbox policy: ${d.reason}. Writable roots: ${this.resolvedFs.writeAllow.join(', ') || 'none'}.`);
    }
  }

  async readFile(p: string): Promise<string> {
    this.enforce(checkRead(this.resolvedFs, this.resolve(p)), 'read', p);
    return super.readFile(p);
  }

  async writeFile(p: string, content: string): Promise<void> {
    this.enforce(checkWrite(this.resolvedFs, this.resolve(p)), 'write', p);
    return super.writeFile(p, content);
  }

  async deleteFile(p: string): Promise<void> {
    this.enforce(checkDelete(this.resolvedFs, this.resolve(p)), 'delete', p);
    return super.deleteFile(p);
  }

  async listDir(p: string): Promise<DirEntry[]> {
    this.enforce(checkRead(this.resolvedFs, this.resolve(p)), 'list', p);
    return super.listDir(p);
  }

  describe(): string {
    return [
      `${this.backendLabel}, workspace ${this.cwd}.`,
      `Filesystem — ${describeFilesystemPolicy(this.resolvedFs, { home: this.sbOpts.home })}.`,
      `Temporary files: use $TMPDIR (${this.tmpDir}); ${this.tmpNote}.`,
      `${describeNetworkPolicy(this.networkPolicy)}.`,
      'Operations outside this policy fail with "Operation not permitted" (or a 403 from the proxy); do not retry them — choose an allowed path/host or report that access is needed.',
    ].join('\n');
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const c of this.inflight) c.abort();
    this.inflight.clear();
    for (const p of this.background) {
      try {
        if (p.pid) process.kill(-p.pid, 'SIGKILL');
      } catch {
        p.kill('SIGKILL');
      }
    }
    this.background.clear();
    if (this.proxy) await this.proxy.close();
    this.proxy = null;
    if (this.ownsTmp) await fs.promises.rm(this.tmpDir, { recursive: true, force: true });
  }
}
