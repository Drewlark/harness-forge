/**
 * CLI engine plumbing — spawn a headless agent CLI, stream its JSONL stdout line by line, and make
 * cancellation reliable.
 *
 * Agent CLIs spawn their own children (shells, MCP servers, hook scripts), so killing only the
 * direct child leaks processes. The child runs in its own process group (`detached`) and abort /
 * timeout sends SIGTERM to the whole group, then SIGKILL after a grace period (research/02 §P14:
 * per-iteration watchdogs; research/05: "cancellation incomplete" is a recurring framework bug).
 *
 * `CliRunner` is the engine-neutral episode contract used by runCliOuterLoop:
 * `(prompt, { cwd, signal, sinks, timeoutMs, maxBudgetUsd }) => Promise<RunResult>`.
 */
import { spawn } from 'node:child_process';
import type { AgentEvent, AgentEventSink, RunResult } from '../core/types.ts';

export interface CliRunOptions {
  cwd?: string;
  signal?: AbortSignal;
  sinks?: AgentEventSink[];
  /** Wall-clock limit for this episode. */
  timeoutMs?: number;
  /** Dollar cap for this episode (engines that support it pass it to the CLI). */
  maxBudgetUsd?: number;
  env?: Record<string, string>;
  /** Agent path for emitted events. Default [engine name]. */
  agentPath?: string[];
}

export type CliRunner = (prompt: string, opts?: CliRunOptions) => Promise<RunResult>;

export interface ProcessExit {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  /** Last ~64 KB of stderr. */
  stderr: string;
  durationMs: number;
  spawnError?: string;
}

export interface SpawnLinesOptions {
  cwd: string;
  env?: Record<string, string | undefined>;
  stdin?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Delay between SIGTERM and SIGKILL. Default 5000. */
  killGraceMs?: number;
  /**
   * After the CLI exits, how long to wait for its stdout/stderr to close before killing whatever is
   * left in its process group (background helpers that inherited the pipes) and settling with the
   * real exit code. Default 2000.
   */
  exitGraceMs?: number;
  onLine: (line: string) => void;
  onStderr?: (chunk: string) => void;
}

const STDERR_CAP = 64_000;

export function spawnLines(file: string, args: string[], opts: SpawnLinesOptions): Promise<ProcessExit> {
  return new Promise((resolve) => {
    const started = Date.now();
    let stderr = '';
    let buf = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let spawnError: string | undefined;
    let killTimer: NodeJS.Timeout | undefined;

    if (opts.signal?.aborted) {
      resolve({ exitCode: null, signal: null, timedOut: false, aborted: true, stderr: '', durationMs: 0 });
      return;
    }
    const child = spawn(file, args, { cwd: opts.cwd, env: (opts.env ?? process.env) as NodeJS.ProcessEnv, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });

    const killGroup = (sig: NodeJS.Signals) => {
      if (!child.pid) return;
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {
        try {
          child.kill(sig);
        } catch {}
      }
    };
    const terminate = () => {
      killGroup('SIGTERM');
      killTimer ??= setTimeout(() => killGroup('SIGKILL'), opts.killGraceMs ?? 5000);
      killTimer.unref?.();
    };
    const timeout = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          terminate();
        }, opts.timeoutMs)
      : undefined;
    const onAbort = () => {
      aborted = true;
      terminate();
    };
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.trim()) safeLine(line);
      }
    });
    const safeLine = (line: string) => {
      try {
        opts.onLine(line);
      } catch {}
    };
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-STDERR_CAP);
      opts.onStderr?.(chunk);
    });
    const settle = (code: number | null, sig: string | null) => {
      if (settled) return;
      settled = true;
      if (buf.trim()) safeLine(buf);
      if (timeout) clearTimeout(timeout);
      if (killTimer) clearTimeout(killTimer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ exitCode: code, signal: sig, timedOut, aborted, stderr, durationMs: Date.now() - started, spawnError });
    };
    child.on('error', (err) => {
      spawnError = err.message;
      // a failed spawn (ENOENT) may never emit 'close'
      setTimeout(() => settle(null, null), 50);
    });
    child.stdin.on('error', () => {});
    child.on('close', (code, sig) => settle(code, sig));
    // 'close' waits for every holder of stdout/stderr — including grandchildren the CLI left running
    // in the background (MCP servers, dev servers, hooks) — so a finished run could otherwise sit
    // until the timeout (reported as timed out) or forever. Once the CLI itself has exited, give the
    // pipes a short grace to drain, then reap its process group and settle with the real exit code.
    child.on('exit', (code, sig) => {
      if (timeout) clearTimeout(timeout);
      setTimeout(() => {
        if (settled) return;
        killGroup('SIGTERM');
        setTimeout(() => killGroup('SIGKILL'), opts.killGraceMs ?? 5000).unref?.();
        child.stdout.destroy();
        child.stderr.destroy();
        settle(code, sig);
      }, opts.exitGraceMs ?? 2000);
    });
    if (opts.stdin !== undefined) child.stdin.end(opts.stdin);
    else child.stdin.end();
  });
}

/** Fan an event out to sinks; a throwing sink never breaks the run. */
export function makeEmitter(sinks: AgentEventSink[] | undefined): (e: AgentEvent) => void {
  const list = sinks ?? [];
  return (e) => {
    for (const s of list) {
      try {
        s(e);
      } catch {}
    }
  };
}

export function tail(text: string, n = 1500): string {
  return text.length > n ? `…${text.slice(-n)}` : text;
}
