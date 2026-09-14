/**
 * RemoteEnvironment — a generic Environment over a small `RemoteSandboxClient`
 * interface, so E2B / Daytona / Modal / Vercel / Cloudflare / Runloop adapters can be
 * written in a few dozen lines without SDK dependencies.
 *
 * Why: every cloud sandbox exposes the same core (create, exec, file read/write/list,
 * snapshot, destroy) behind different SDKs (research/03 §1.8.1); prior art (Harbor
 * `BaseEnvironment`, OpenAI Agents SDK sandbox clients) normalizes exactly this surface
 * (§1.8.3). The harness keeps approvals/tracing; the sandbox owns commands and files.
 *
 * Semantics:
 *  - The sandbox is created lazily on first use (or attached via `handle`).
 *  - Timeouts and output caps are enforced client-side too (providers differ), and the
 *    abort signal is threaded to the client.
 *  - `restore()` uses `client.restore` when present, else destroy + create({fromSnapshot});
 *    `fork()` uses `client.fork` (live CoW on Vercel/Daytona/Morph) or snapshot + create.
 *  - Network policy modes the client does not declare support for fail closed at
 *    construction (research/03 §7.3).
 * No concrete fetch-based adapter ships here: provider APIs (e.g. E2B's envd protocol)
 * could not be implemented accurately without their SDKs/docs at hand. `InMemorySandboxClient`
 * is a deterministic fake for tests.
 */
import posix from 'node:path/posix';
import type { DirEntry, Environment, ExecOptions, ExecResult, FileStat } from '../core/types.ts';
import { newId } from '../core/util.ts';
import { describeNetworkPolicy, type NetworkPolicy } from './policy.ts';

export interface RemoteSandboxSpec {
  image?: string;
  workdir?: string;
  env?: Record<string, string>;
  network?: NetworkPolicy;
  resources?: { vcpus?: number; memoryMb?: number; diskMb?: number };
  /** Max lifetime in ms (provider idle/max timeout). */
  lifetimeMs?: number;
  labels?: Record<string, string>;
  /** Create from a snapshot id previously returned by `snapshot`. */
  fromSnapshot?: string;
}

export interface RemoteSandboxHandle {
  id: string;
  workdir: string;
}

export interface RemoteExecRequest {
  command: string;
  cwd: string;
  env?: Record<string, string>;
  timeoutMs: number;
  stdin?: string;
  signal?: AbortSignal;
}

export interface RemoteExecResponse {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
}

export interface RemoteSandboxClient {
  /** Provider id, e.g. "e2b", "daytona". */
  readonly provider: string;
  readonly capabilities?: { networkModes?: Array<NetworkPolicy['mode']>; snapshot?: boolean; fork?: 'none' | 'via-snapshot' | 'live-cow' };
  create(spec: RemoteSandboxSpec): Promise<RemoteSandboxHandle>;
  exec(id: string, req: RemoteExecRequest): Promise<RemoteExecResponse>;
  readFile(id: string, path: string): Promise<string>;
  writeFile(id: string, path: string, content: string): Promise<void>;
  list(id: string, path: string): Promise<DirEntry[]>;
  stat?(id: string, path: string): Promise<FileStat | null>;
  remove?(id: string, path: string): Promise<void>;
  snapshot?(id: string, label?: string): Promise<string>;
  restore?(id: string, snapshotId: string): Promise<void>;
  fork?(id: string, label?: string): Promise<RemoteSandboxHandle>;
  destroy(id: string): Promise<void>;
}

export interface RemoteEnvironmentOptions {
  spec?: RemoteSandboxSpec;
  /** Attach to an existing sandbox instead of creating one. */
  handle?: RemoteSandboxHandle;
  defaultTimeoutMs?: number;
  maxOutputBytes?: number;
  /** Destroy the sandbox on dispose (default true). */
  destroyOnDispose?: boolean;
}

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function capBytes(s: string, room: number): { text: string; used: number; truncated: boolean } {
  const buf = Buffer.from(s, 'utf8');
  if (buf.length <= room) return { text: s, used: buf.length, truncated: false };
  return { text: buf.subarray(0, Math.max(0, room)).toString('utf8'), used: Math.max(0, room), truncated: true };
}

export class RemoteEnvironment implements Environment {
  readonly id = newId('env');
  readonly kind: string;
  readonly client: RemoteSandboxClient;
  private o: RemoteEnvironmentOptions;
  private handle: RemoteSandboxHandle | null;
  private creating: Promise<RemoteSandboxHandle> | null = null;
  private disposed = false;

  constructor(client: RemoteSandboxClient, opts: RemoteEnvironmentOptions = {}) {
    this.client = client;
    this.o = opts;
    this.kind = `remote:${client.provider}`;
    this.handle = opts.handle ?? null;
    const mode = opts.spec?.network?.mode;
    const modes = client.capabilities?.networkModes;
    if (mode && modes && !modes.includes(mode)) {
      throw new Error(`${client.provider} sandbox cannot enforce network mode "${mode}" (supports: ${modes.join(', ')}); refusing to create a weaker sandbox`);
    }
  }

  /** Workspace root (the spec workdir until the sandbox reports its own). */
  get cwd(): string {
    return this.handle?.workdir ?? this.o.spec?.workdir ?? '/workspace';
  }

  get sandboxId(): string | null {
    return this.handle?.id ?? null;
  }

  async start(): Promise<RemoteSandboxHandle> {
    if (this.disposed) throw new Error(`remote environment ${this.id} is disposed`);
    if (this.handle) return this.handle;
    if (!this.creating) {
      this.creating = this.client
        .create(this.o.spec ?? {})
        .then((h) => (this.handle = h))
        .finally(() => (this.creating = null));
    }
    return this.creating;
  }

  describe(): string {
    const net = this.o.spec?.network ? `; ${describeNetworkPolicy(this.o.spec.network)}` : '';
    return `remote ${this.client.provider} sandbox${this.o.spec?.image ? ` (image ${this.o.spec.image})` : ''}, workspace ${this.cwd}${net}`;
  }

  resolve(p: string): string {
    return posix.resolve(this.cwd, p);
  }

  async exec(command: string, o: ExecOptions = {}): Promise<ExecResult> {
    const h = await this.start();
    const started = Date.now();
    const timeoutMs = o.timeoutMs ?? this.o.defaultTimeoutMs ?? 120_000;
    const ctl = new AbortController();
    let settle!: (v: 'timeout' | 'aborted') => void;
    const interrupted = new Promise<'timeout' | 'aborted'>((resolve) => (settle = resolve));
    const timer = setTimeout(() => {
      ctl.abort();
      settle('timeout');
    }, timeoutMs);
    const onAbort = () => {
      ctl.abort();
      settle('aborted');
    };
    if (o.signal?.aborted) onAbort();
    else o.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await Promise.race([
        this.client.exec(h.id, { command, cwd: o.cwd ? this.resolve(o.cwd) : this.cwd, env: { ...(this.o.spec?.env ?? {}), ...(o.env ?? {}) }, timeoutMs, stdin: o.stdin, signal: ctl.signal }),
        interrupted,
      ]).catch((e: Error): RemoteExecResponse => ({ exitCode: 1, stdout: '', stderr: `remote exec failed: ${e.message}` }));
      if (res === 'timeout') return { exitCode: 124, stdout: '', stderr: `[killed: timed out after ${timeoutMs}ms]`, timedOut: true, durationMs: Date.now() - started };
      if (res === 'aborted') return { exitCode: 130, stdout: '', stderr: '[aborted]', durationMs: Date.now() - started };
      const max = o.maxOutputBytes ?? this.o.maxOutputBytes ?? 2_000_000;
      const out = capBytes(res.stdout, max);
      const err = capBytes(res.stderr, max - out.used);
      return {
        exitCode: res.exitCode,
        stdout: out.text,
        stderr: res.timedOut ? `${err.text}\n[killed: timed out after ${timeoutMs}ms]` : err.text,
        timedOut: res.timedOut ?? false,
        truncated: out.truncated || err.truncated,
        durationMs: Date.now() - started,
      };
    } finally {
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
    }
  }

  async readFile(p: string): Promise<string> {
    return this.client.readFile((await this.start()).id, this.resolve(p));
  }

  async writeFile(p: string, content: string): Promise<void> {
    return this.client.writeFile((await this.start()).id, this.resolve(p), content);
  }

  async deleteFile(p: string): Promise<void> {
    const h = await this.start();
    if (this.client.remove) return this.client.remove(h.id, this.resolve(p));
    const r = await this.exec(`rm -rf -- ${shq(this.resolve(p))}`);
    if (r.exitCode !== 0) throw new Error(`delete ${p} failed: ${r.stderr.trim()}`);
  }

  async exists(p: string): Promise<boolean> {
    return (await this.stat(p)) !== null;
  }

  async stat(p: string): Promise<FileStat | null> {
    const h = await this.start();
    const abs = this.resolve(p);
    if (this.client.stat) return this.client.stat(h.id, abs);
    if (abs === '/') return { size: 0, mtimeMs: 0, isDir: true };
    const entries = await this.client.list(h.id, posix.dirname(abs)).catch(() => null);
    const e = entries?.find((x) => x.name === posix.basename(abs));
    return e ? { size: 0, mtimeMs: 0, isDir: e.isDir } : null;
  }

  async listDir(p: string): Promise<DirEntry[]> {
    const entries = await this.client.list((await this.start()).id, this.resolve(p));
    return [...entries].sort((a, b) => a.name.localeCompare(b.name));
  }

  async snapshot(label?: string): Promise<string> {
    if (!this.client.snapshot) throw new Error(`${this.client.provider} sandboxes do not support snapshots`);
    return this.client.snapshot((await this.start()).id, label);
  }

  async restore(snapshotId: string): Promise<void> {
    const h = await this.start();
    if (this.client.restore) return this.client.restore(h.id, snapshotId);
    const fresh = await this.client.create({ ...(this.o.spec ?? {}), fromSnapshot: snapshotId });
    await this.client.destroy(h.id);
    this.handle = fresh;
  }

  async fork(label?: string): Promise<Environment> {
    const h = await this.start();
    let child: RemoteSandboxHandle;
    if (this.client.fork) child = await this.client.fork(h.id, label);
    else if (this.client.snapshot) child = await this.client.create({ ...(this.o.spec ?? {}), fromSnapshot: await this.client.snapshot(h.id, label ?? 'fork') });
    else throw new Error(`${this.client.provider} sandboxes support neither fork nor snapshot`);
    return new RemoteEnvironment(this.client, { ...this.o, handle: child });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    if (this.creating) await this.creating.catch(() => undefined);
    this.disposed = true;
    if (this.handle && (this.o.destroyOnDispose ?? true)) await this.client.destroy(this.handle.id);
    this.handle = null;
  }
}

// ---------------------------------------------------------------------------
// In-memory fake client (tests / examples)
// ---------------------------------------------------------------------------

export interface FakeSandbox {
  id: string;
  workdir: string;
  files: Map<string, string>;
  spec: RemoteSandboxSpec;
}

export type FakeExecHandler = (req: RemoteExecRequest, sandbox: FakeSandbox) => RemoteExecResponse | Promise<RemoteExecResponse> | undefined;

/** Deterministic in-memory RemoteSandboxClient. Records every call in `calls`. */
export class InMemorySandboxClient implements RemoteSandboxClient {
  readonly provider = 'memory';
  readonly capabilities = { networkModes: ['none', 'all', 'allowlist'] as Array<NetworkPolicy['mode']>, snapshot: true, fork: 'live-cow' as const };
  readonly sandboxes = new Map<string, FakeSandbox>();
  readonly snapshots = new Map<string, Map<string, string>>();
  readonly calls: Array<{ op: string; id?: string; arg?: unknown }> = [];
  private handlers: FakeExecHandler[] = [];

  onExec(handler: FakeExecHandler): this {
    this.handlers.push(handler);
    return this;
  }

  private get(id: string): FakeSandbox {
    const s = this.sandboxes.get(id);
    if (!s) throw new Error(`sandbox ${id} not found (destroyed?)`);
    return s;
  }

  async create(spec: RemoteSandboxSpec): Promise<RemoteSandboxHandle> {
    this.calls.push({ op: 'create', arg: spec });
    const id = newId('sbx');
    const workdir = spec.workdir ?? '/workspace';
    const files = new Map<string, string>(spec.fromSnapshot ? this.snapshots.get(spec.fromSnapshot) ?? [] : []);
    if (spec.fromSnapshot && !this.snapshots.has(spec.fromSnapshot)) throw new Error(`unknown snapshot ${spec.fromSnapshot}`);
    this.sandboxes.set(id, { id, workdir, files, spec });
    return { id, workdir };
  }

  async exec(id: string, req: RemoteExecRequest): Promise<RemoteExecResponse> {
    this.calls.push({ op: 'exec', id, arg: req.command });
    const sb = this.get(id);
    for (const h of this.handlers) {
      const r = await h(req, sb);
      if (r) return r;
    }
    return { exitCode: 127, stdout: '', stderr: `memory sandbox: no handler for command: ${req.command}` };
  }

  async readFile(id: string, p: string): Promise<string> {
    this.calls.push({ op: 'readFile', id, arg: p });
    const c = this.get(id).files.get(p);
    if (c === undefined) throw new Error(`ENOENT: no such file: ${p}`);
    return c;
  }

  async writeFile(id: string, p: string, content: string): Promise<void> {
    this.calls.push({ op: 'writeFile', id, arg: p });
    this.get(id).files.set(p, content);
  }

  async list(id: string, p: string): Promise<DirEntry[]> {
    this.calls.push({ op: 'list', id, arg: p });
    const prefix = p === '/' ? '/' : p + '/';
    const seen = new Map<string, boolean>();
    for (const k of this.get(id).files.keys()) {
      if (!k.startsWith(prefix)) continue;
      const [head, ...tail] = k.slice(prefix.length).split('/');
      seen.set(head, (seen.get(head) ?? false) || tail.length > 0);
    }
    return [...seen].map(([name, isDir]) => ({ name, isDir }));
  }

  async stat(id: string, p: string): Promise<FileStat | null> {
    const files = this.get(id).files;
    const c = files.get(p);
    if (c !== undefined) return { size: Buffer.byteLength(c), mtimeMs: 0, isDir: false };
    const prefix = p === '/' ? '/' : p + '/';
    for (const k of files.keys()) if (k.startsWith(prefix)) return { size: 0, mtimeMs: 0, isDir: true };
    return null;
  }

  async remove(id: string, p: string): Promise<void> {
    this.calls.push({ op: 'remove', id, arg: p });
    const files = this.get(id).files;
    for (const k of [...files.keys()]) if (k === p || k.startsWith(p + '/')) files.delete(k);
  }

  async snapshot(id: string, label = 'snap'): Promise<string> {
    this.calls.push({ op: 'snapshot', id, arg: label });
    const snap = newId(label);
    this.snapshots.set(snap, new Map(this.get(id).files));
    return snap;
  }

  async restore(id: string, snapshotId: string): Promise<void> {
    this.calls.push({ op: 'restore', id, arg: snapshotId });
    const s = this.snapshots.get(snapshotId);
    if (!s) throw new Error(`unknown snapshot ${snapshotId}`);
    const sb = this.get(id);
    sb.files.clear();
    for (const [k, v] of s) sb.files.set(k, v);
  }

  async fork(id: string): Promise<RemoteSandboxHandle> {
    this.calls.push({ op: 'fork', id });
    const src = this.get(id);
    const child = newId('sbx');
    this.sandboxes.set(child, { id: child, workdir: src.workdir, files: new Map(src.files), spec: src.spec });
    return { id: child, workdir: src.workdir };
  }

  async destroy(id: string): Promise<void> {
    this.calls.push({ op: 'destroy', id });
    this.sandboxes.delete(id);
  }
}
