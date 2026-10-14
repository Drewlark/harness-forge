/**
 * MemoryEnvironment — in-memory filesystem with a pluggable fake `exec`.
 * For unit tests of tools/hooks/harness logic and for "pure text" agents that
 * should never touch the host.
 */
import path from 'node:path/posix';
import type { DirEntry, Environment, ExecOptions, ExecResult, FileStat } from '../core/types.ts';
import { newId } from '../core/util.ts';

export type FakeExec = (command: string, env: MemoryEnvironment, opts: ExecOptions) => ExecResult | Promise<ExecResult> | undefined;

export class MemoryEnvironment implements Environment {
  readonly id = newId('env');
  readonly kind = 'memory';
  readonly cwd: string;
  readonly files = new Map<string, { content: string; mtimeMs: number }>();
  readonly commands: string[] = [];
  private handlers: FakeExec[] = [];
  private snapshots = new Map<string, Map<string, { content: string; mtimeMs: number }>>();

  constructor(files: Record<string, string> = {}, cwd = '/workspace') {
    this.cwd = cwd;
    for (const [p, c] of Object.entries(files)) this.files.set(this.resolve(p), { content: c, mtimeMs: Date.now() });
  }

  describe(): string {
    return 'in-memory virtual filesystem (commands are simulated)';
  }

  onExec(handler: FakeExec): this {
    this.handlers.push(handler);
    return this;
  }

  resolve(p: string): string {
    return path.resolve(this.cwd, p);
  }

  /**
   * Honours the cancellation contract of the real providers (spawnCapture, RemoteEnvironment):
   * an already-aborted signal never reaches a handler, and an abort or `timeoutMs` during a
   * handler stops the wait with the same 130 / timed-out result a killed process gives.
   */
  async exec(command: string, opts: ExecOptions = {}): Promise<ExecResult> {
    this.commands.push(command);
    const aborted = (durationMs: number): ExecResult => ({ exitCode: 130, stdout: '', stderr: '[aborted]', timedOut: false, truncated: false, durationMs });
    if (opts.signal?.aborted) return aborted(0);
    const started = Date.now();
    const run = (async (): Promise<ExecResult> => {
      for (const h of this.handlers) {
        const r = await h(command, this, opts);
        if (r) return r;
      }
      return { exitCode: 127, stdout: '', stderr: `memory env: no handler for command: ${command}`, durationMs: 0 };
    })();
    if (!opts.signal && opts.timeoutMs === undefined) return run;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort = () => {};
    const interrupted = new Promise<ExecResult>((resolve) => {
      onAbort = () => resolve(aborted(Date.now() - started));
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      if (opts.timeoutMs !== undefined) {
        const ms = opts.timeoutMs;
        timer = setTimeout(() => resolve({ exitCode: 124, stdout: '', stderr: `[killed: timed out after ${ms}ms]`, timedOut: true, truncated: false, durationMs: Date.now() - started }), ms);
      }
    });
    run.catch(() => undefined); // the caller may stop waiting; never leave it unhandled
    try {
      return await Promise.race([run, interrupted]);
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    }
  }

  async readFile(p: string): Promise<string> {
    const f = this.files.get(this.resolve(p));
    if (!f) throw new Error(`ENOENT: no such file: ${p}`);
    return f.content;
  }

  async writeFile(p: string, content: string): Promise<void> {
    this.files.set(this.resolve(p), { content, mtimeMs: Date.now() });
  }

  async deleteFile(p: string): Promise<void> {
    const abs = this.resolve(p);
    for (const k of [...this.files.keys()]) if (k === abs || k.startsWith(abs + '/')) this.files.delete(k);
  }

  async exists(p: string): Promise<boolean> {
    return (await this.stat(p)) !== null;
  }

  async stat(p: string): Promise<FileStat | null> {
    const abs = this.resolve(p);
    const f = this.files.get(abs);
    if (f) return { size: f.content.length, mtimeMs: f.mtimeMs, isDir: false };
    for (const k of this.files.keys()) if (k.startsWith(abs === '/' ? '/' : abs + '/')) return { size: 0, mtimeMs: 0, isDir: true };
    return null;
  }

  async listDir(p: string): Promise<DirEntry[]> {
    const abs = this.resolve(p);
    const prefix = abs === '/' ? '/' : abs + '/';
    const seen = new Map<string, boolean>();
    for (const k of this.files.keys()) {
      if (!k.startsWith(prefix)) continue;
      const rest = k.slice(prefix.length);
      const [head, ...tail] = rest.split('/');
      seen.set(head, (seen.get(head) ?? false) || tail.length > 0);
    }
    return [...seen.entries()].map(([name, isDir]) => ({ name, isDir })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async snapshot(label = 'snap'): Promise<string> {
    const id = newId(label);
    this.snapshots.set(id, new Map([...this.files.entries()].map(([k, v]) => [k, { ...v }])));
    return id;
  }

  async restore(id: string): Promise<void> {
    const s = this.snapshots.get(id);
    if (!s) throw new Error(`unknown snapshot ${id}`);
    this.files.clear();
    for (const [k, v] of s) this.files.set(k, { ...v });
  }

  async fork(): Promise<Environment> {
    const child = new MemoryEnvironment({}, this.cwd);
    for (const [k, v] of this.files) child.files.set(k, { ...v });
    for (const h of this.handlers) child.onExec(h);
    return child;
  }

  async dispose(): Promise<void> {}
}
