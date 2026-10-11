/**
 * LocalEnvironment — runs commands as child processes on the host.
 *
 * No isolation by itself. Wrap with SeatbeltEnvironment / BwrapEnvironment /
 * DockerEnvironment, or confine file ops with `confineToRoot`, when the agent
 * should not be trusted with the whole machine.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { DirEntry, Environment, ExecOptions, ExecResult, FileStat } from '../core/types.ts';
import { newId } from '../core/util.ts';
import { canonicalPath, isWithin } from './policy.ts';

export interface LocalEnvironmentOptions {
  cwd: string;
  /** Reject file operations that resolve outside cwd (+ extraRoots). Default true. */
  confineToRoot?: boolean;
  extraRoots?: string[];
  /** Base environment variables for commands (default: process.env). */
  env?: Record<string, string | undefined>;
  shell?: string;
  defaultTimeoutMs?: number;
  maxOutputBytes?: number;
  /** Wrap every command (used by OS sandboxes): returns [file, args]. */
  wrapCommand?: (command: string, cwd: string) => [string, string[]];
  kind?: string;
  description?: string;
}

export interface SpawnProcessOptions {
  /** Working directory relative to the workspace root. */
  cwd?: string;
  env?: Record<string, string>;
}

/**
 * Optional Environment capability (not part of the core port): start a long-running
 * command the way `exec()` runs it — same shell, sandbox wrapping, base environment
 * variables and cwd resolution — without waiting for it. The process gets its own
 * process group, stdin ignored, stdout/stderr piped. Resolves once it has started and
 * rejects when it cannot start (e.g. ENOENT for a missing cwd). The caller owns the
 * process: listen for 'error' and kill its group (`process.kill(-pid)`) when done.
 */
export interface ProcessSpawner {
  spawnProcess(command: string, opts?: SpawnProcessOptions): Promise<ChildProcess>;
}

export function canSpawnProcesses(env: Environment): env is Environment & ProcessSpawner {
  return typeof (env as Partial<ProcessSpawner>).spawnProcess === 'function';
}

export function spawnCapture(
  file: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string | undefined>; timeoutMs: number; stdin?: string; signal?: AbortSignal; maxOutputBytes: number },
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(file, args, { cwd: opts.cwd, env: opts.env as NodeJS.ProcessEnv, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let truncated = false;
    let timedOut = false;
    const cap = (chunk: Buffer, which: 'out' | 'err') => {
      if (bytes >= opts.maxOutputBytes) {
        truncated = true;
        return;
      }
      const room = opts.maxOutputBytes - bytes;
      const s = chunk.length > room ? chunk.subarray(0, room).toString('utf8') : chunk.toString('utf8');
      if (chunk.length > room) truncated = true;
      bytes += Math.min(chunk.length, room);
      if (which === 'out') stdout += s;
      else stderr += s;
    };
    child.stdout.on('data', (c: Buffer) => cap(c, 'out'));
    child.stderr.on('data', (c: Buffer) => cap(c, 'err'));
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, opts.timeoutMs);
    const onAbort = () => kill();
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (err) => {
      stderr += String(err.message);
    });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({
        exitCode: code ?? (sig ? 128 : 1),
        stdout,
        stderr: timedOut ? `${stderr}\n[killed: timed out after ${opts.timeoutMs}ms]` : stderr,
        timedOut,
        truncated,
        durationMs: Date.now() - started,
      });
    });
    if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

export class LocalEnvironment implements Environment, ProcessSpawner {
  readonly id = newId('env');
  readonly kind: string;
  readonly cwd: string;
  protected opts: LocalEnvironmentOptions;

  constructor(opts: LocalEnvironmentOptions) {
    this.opts = opts;
    this.cwd = path.resolve(opts.cwd);
    this.kind = opts.kind ?? 'local';
  }

  describe(): string {
    return this.opts.description ?? `local host process (no isolation), workspace ${this.cwd}`;
  }

  resolve(p: string): string {
    const abs = path.resolve(this.cwd, p);
    if (this.opts.confineToRoot ?? true) {
      const roots = [this.cwd, ...(this.opts.extraRoots ?? []).map((r) => path.resolve(r))];
      if (!roots.some((r) => abs === r || abs.startsWith(r + path.sep))) {
        throw new Error(`path "${p}" resolves outside the workspace (${this.cwd})`);
      }
    }
    return abs;
  }

  /** The [file, args] a shell command runs as (OS sandboxes wrap it). */
  protected commandFor(command: string, cwd: string): [string, string[]] {
    return this.opts.wrapCommand ? this.opts.wrapCommand(command, cwd) : [this.opts.shell ?? '/bin/bash', ['-c', command]];
  }

  async exec(command: string, o: ExecOptions = {}): Promise<ExecResult> {
    const cwd = o.cwd ? this.resolve(o.cwd) : this.cwd;
    const [file, args] = this.commandFor(command, cwd);
    return spawnCapture(file, args, {
      cwd,
      env: { ...(this.opts.env ?? process.env), ...(o.env ?? {}) },
      timeoutMs: o.timeoutMs ?? this.opts.defaultTimeoutMs ?? 120_000,
      stdin: o.stdin,
      signal: o.signal,
      maxOutputBytes: o.maxOutputBytes ?? this.opts.maxOutputBytes ?? 2_000_000,
    });
  }

  async spawnProcess(command: string, o: SpawnProcessOptions = {}): Promise<ChildProcess> {
    const cwd = o.cwd ? this.resolve(o.cwd) : this.cwd;
    const [file, args] = this.commandFor(command, cwd);
    const child = spawn(file, args, { cwd, env: { ...(this.opts.env ?? process.env), ...(o.env ?? {}) } as NodeJS.ProcessEnv, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    await once(child, 'spawn'); // rejects with the spawn error (e.g. ENOENT for a missing cwd)
    return child;
  }

  async readFile(p: string): Promise<string> {
    return fs.readFile(this.resolve(p), 'utf8');
  }

  /**
   * Writes must not escape the roots through symlinks (e.g. `ln -s /etc link; write link/x`).
   * `resolve()` is lexical; this re-checks the real path. Reads through symlinks stay allowed.
   */
  protected assertRealPathConfined(p: string, abs: string): void {
    if (!(this.opts.confineToRoot ?? true)) return;
    const real = canonicalPath(abs);
    const roots = [this.cwd, ...(this.opts.extraRoots ?? [])].map((r) => canonicalPath(r));
    if (!roots.some((r) => isWithin(real, r))) {
      throw new Error(`path "${p}" resolves (through a symlink) to ${real}, outside the workspace (${this.cwd})`);
    }
  }

  async writeFile(p: string, content: string): Promise<void> {
    const abs = this.resolve(p);
    this.assertRealPathConfined(p, abs);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }

  async deleteFile(p: string): Promise<void> {
    const abs = this.resolve(p);
    this.assertRealPathConfined(p, path.dirname(abs));
    await fs.rm(abs, { force: true, recursive: true });
  }

  async exists(p: string): Promise<boolean> {
    try {
      await fs.access(this.resolve(p));
      return true;
    } catch {
      return false;
    }
  }

  async stat(p: string): Promise<FileStat | null> {
    try {
      const s = await fs.stat(this.resolve(p));
      return { size: s.size, mtimeMs: s.mtimeMs, isDir: s.isDirectory() };
    } catch {
      return null;
    }
  }

  async listDir(p: string): Promise<DirEntry[]> {
    const entries = await fs.readdir(this.resolve(p), { withFileTypes: true });
    return entries.map((e) => ({ name: e.name, isDir: e.isDirectory() })).sort((a, b) => a.name.localeCompare(b.name));
  }

  async dispose(): Promise<void> {}
}
