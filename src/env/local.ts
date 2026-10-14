/**
 * LocalEnvironment — runs commands as child processes on the host.
 *
 * No isolation by itself. Wrap with SeatbeltEnvironment / BwrapEnvironment /
 * DockerEnvironment, or confine file ops with `confineToRoot`, when the agent
 * should not be trusted with the whole machine.
 */
import { spawn } from 'node:child_process';
import { promises as fs, statSync } from 'node:fs';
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

/**
 * Why a command cannot start in `cwd`, or null. spawn() blames the program for a bad cwd
 * (`spawn /bin/bash ENOENT`, or `spawn bwrap ENOENT` under a sandbox) and throws ENOTDIR
 * synchronously for a file, which made exec() reject instead of resolving an ExecResult.
 */
function describeBadCwd(cwd: string): string | null {
  const st = statSync(cwd, { throwIfNoEntry: false });
  if (!st) return `no such working directory: ${cwd} (the command was not run)`;
  if (!st.isDirectory()) return `working directory is not a directory: ${cwd} (the command was not run)`;
  return null;
}

export function spawnCapture(
  file: string,
  args: string[],
  opts: { cwd: string; env: Record<string, string | undefined>; timeoutMs: number; stdin?: string; signal?: AbortSignal; maxOutputBytes: number },
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    // An already-aborted signal must not start the command (same result as RemoteEnvironment).
    if (opts.signal?.aborted) {
      resolve({ exitCode: 130, stdout: '', stderr: '[aborted]', timedOut: false, truncated: false, durationMs: 0 });
      return;
    }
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
    // A command that exits without reading all of its stdin (`true`, `head -c 5`, a timeout
    // kill) makes the pending write emit EPIPE on child.stdin; unhandled, that is an uncaught
    // exception that kills the whole harness process. Report it and let the result land.
    let stdinFailed = false;
    child.stdin.on('error', (err: NodeJS.ErrnoException) => {
      if (stdinFailed) return;
      stdinFailed = true;
      stderr += `\n[stdin: ${err.code === 'EPIPE' || err.code === 'ERR_STREAM_DESTROYED' ? 'the command closed stdin before consuming all of it' : `write failed (${err.code ?? err.message})`}]`;
    });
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

export class LocalEnvironment implements Environment {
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

  async exec(command: string, o: ExecOptions = {}): Promise<ExecResult> {
    const cwd = o.cwd ? this.resolve(o.cwd) : this.cwd;
    const shell = this.opts.shell ?? '/bin/bash';
    const [file, args] = this.opts.wrapCommand ? this.opts.wrapCommand(command, cwd) : [shell, ['-c', command]];
    const badCwd = describeBadCwd(cwd);
    if (badCwd) return { exitCode: 1, stdout: '', stderr: badCwd, timedOut: false, truncated: false, durationMs: 0 };
    return spawnCapture(file, args, {
      cwd,
      env: { ...(this.opts.env ?? process.env), ...(o.env ?? {}) },
      timeoutMs: o.timeoutMs ?? this.opts.defaultTimeoutMs ?? 120_000,
      stdin: o.stdin,
      signal: o.signal,
      maxOutputBytes: o.maxOutputBytes ?? this.opts.maxOutputBytes ?? 2_000_000,
    });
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
