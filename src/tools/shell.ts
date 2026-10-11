/**
 * Shell tools. `bash` for foreground commands; `bash_background` / `bash_output`
 * / `bash_kill` for long-running processes (dev servers, watchers, long builds)
 * so the agent loop is never blocked on them. Both run through the environment,
 * so OS sandboxes apply to background processes too.
 */
import type { ChildProcess } from 'node:child_process';
import { s } from '../core/schema.ts';
import type { ExecResult, SessionHandle, Tool } from '../core/types.ts';
import { newId, truncateMiddle } from '../core/util.ts';
import { canSpawnProcesses } from '../env/local.ts';
import { defineTool, fail, ok } from './define.ts';

export interface BashToolOptions {
  defaultTimeoutMs?: number;
  maxTimeoutMs?: number;
  maxOutputChars?: number;
  /** Extra guidance appended to the description (e.g. "network is disabled"). */
  notes?: string;
}

export function formatExec(r: ExecResult, maxChars: number): string {
  const parts: string[] = [];
  if (r.stdout) parts.push(r.stdout.trimEnd());
  if (r.stderr) parts.push(`[stderr]\n${r.stderr.trimEnd()}`);
  let body = parts.join('\n') || '(no output)';
  body = truncateMiddle(body, maxChars, 'of output truncated').text;
  const status = r.timedOut ? `timed out after ${r.durationMs}ms` : `exit code ${r.exitCode}`;
  return `${body}\n[${status}${r.truncated ? ', output capped' : ''}]`;
}

export function bashTool(opts: BashToolOptions = {}): Tool {
  const def = opts.defaultTimeoutMs ?? 120_000;
  const max = opts.maxTimeoutMs ?? 600_000;
  return defineTool<{ command: string; timeout_ms?: number; cwd?: string; description?: string }>({
    name: 'bash',
    description: [
      'Run a shell command in the workspace and return stdout/stderr and the exit code.',
      `Default timeout ${def / 1000}s (max ${max / 1000}s). Each call is a fresh shell: cd/export do not persist — use cwd or chain with &&.`,
      'Prefer dedicated tools (read/edit/grep/glob) for file inspection and edits. Do not start servers or watchers here; use bash_background.',
      opts.notes ?? '',
    ]
      .filter(Boolean)
      .join(' '),
    inputSchema: s.object({
      command: s.string('The command to run'),
      timeout_ms: s.optional(s.integer('Timeout in milliseconds', { minimum: 1000, maximum: max })),
      cwd: s.optional(s.string('Working directory relative to the workspace root')),
      description: s.optional(s.string('5-10 word description of what the command does (for logs/approvals)')),
    }),
    annotations: { destructive: true, openWorld: true },
    async execute({ command, timeout_ms, cwd }, ctx) {
      const r = await ctx.env.exec(command, { timeoutMs: Math.min(timeout_ms ?? def, max), cwd, signal: ctx.signal });
      const text = formatExec(r, opts.maxOutputChars ?? 30_000);
      return r.exitCode === 0 && !r.timedOut ? ok(text, { exitCode: r.exitCode }) : { content: text, isError: r.timedOut || r.exitCode !== 0, meta: { exitCode: r.exitCode } };
    },
  });
}

interface BgProc {
  id: string;
  command: string;
  proc: ChildProcess;
  out: string;
  cursor: number;
  exitCode: number | null;
  startedAt: number;
}

const live = new Set<BgProc>();
let exitHookInstalled = false;

/**
 * Signal the whole process group, even after the leader exited: `bash -c 'server &'`
 * leaves the server running in the group. Linux/macOS do not reuse a pid while a
 * process group with that id still has members.
 */
function killGroup(p: BgProc, signal: NodeJS.Signals): void {
  live.delete(p);
  try {
    if (p.proc.pid) process.kill(-p.proc.pid, signal);
  } catch {
    p.proc.kill(signal);
  }
}

/** Remember a session's process so the end of that session (and, as a last resort, host exit) kills it. */
function track(entry: BgProc, session: SessionHandle): void {
  live.add(entry); // kept after the leader exits: other group members may still run
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once('exit', () => {
      for (const p of [...live]) killGroup(p, 'SIGKILL');
    });
  }
  let mine = session.state.get('bg.procs') as Map<string, BgProc> | undefined;
  if (!mine) {
    mine = new Map();
    session.state.set('bg.procs', mine);
    const off = session.subscribe((e) => {
      if (e.type !== 'session.end' || e.sessionId !== session.id) return; // child sessions' events bubble up
      off();
      killBackground(session.state);
    });
  }
  mine.set(entry.id, entry);
}

/**
 * Background process tools. Commands start through the environment's `spawnProcess`
 * (env/local.ts): the same shell, OS-sandbox wrapping and base environment variables
 * as `bash`, in their own process group. Supported where the environment provides it
 * (local, seatbelt, bwrap, and worktrees over those); memory/docker/remote envs return
 * an error. Processes still running when the session ends are killed (and, as a last
 * resort, when the host process exits).
 */
export function backgroundShellTools(opts: { maxBufferChars?: number } = {}): Tool[] {
  const procs = new Map<string, BgProc>();
  const maxBuf = opts.maxBufferChars ?? 200_000;

  const start = defineTool<{ command: string; cwd?: string }>({
    name: 'bash_background',
    description:
      'Start a long-running command (dev server, watcher, long build) in the background. Returns a process id; poll with bash_output and stop with bash_kill. Runs in the same sandbox as bash; processes still running when the session ends are killed.',
    inputSchema: s.object({ command: s.string(), cwd: s.optional(s.string('Working directory relative to the workspace root')) }),
    annotations: { destructive: true, openWorld: true },
    async execute({ command, cwd }, ctx) {
      if (!canSpawnProcesses(ctx.env)) return fail(`bash_background is not supported in ${ctx.env.kind} environments. Run the command with bash (with a timeout) instead.`);
      let proc: ChildProcess;
      try {
        proc = await ctx.env.spawnProcess(command, { cwd });
      } catch (e) {
        return fail(`Could not start the background process: ${(e as Error).message}${cwd ? `. Check that cwd "${cwd}" exists in the workspace.` : ''}`);
      }
      const id = newId('bg');
      const entry: BgProc = { id, command, proc, out: '', cursor: 0, exitCode: null, startedAt: Date.now() };
      const append = (text: string) => {
        entry.out += text;
        if (entry.out.length > maxBuf) {
          const drop = entry.out.length - maxBuf;
          entry.out = entry.out.slice(drop);
          entry.cursor = Math.max(0, entry.cursor - drop);
        }
      };
      proc.stdout?.on('data', (c: Buffer) => append(c.toString('utf8')));
      proc.stderr?.on('data', (c: Buffer) => append(c.toString('utf8')));
      // Without a listener, a process error would be an uncaughtException that kills the harness.
      proc.on('error', (err) => append(`\n[process error: ${err.message}]\n`));
      proc.on('close', (code, signal) => (entry.exitCode = code ?? (signal ? 128 : -1)));
      procs.set(id, entry);
      track(entry, ctx.session);
      return ok(`Started ${id}: ${command}`);
    },
  });

  const output = defineTool<{ id: string }>({
    name: 'bash_output',
    description: 'Get new output from a background process since the last call, plus its status.',
    inputSchema: s.object({ id: s.string('Process id from bash_background') }),
    annotations: { readOnly: true },
    async execute({ id }) {
      const p = procs.get(id);
      if (!p) return fail(`No background process ${id}. Known: ${[...procs.keys()].join(', ') || 'none'}`);
      const chunk = p.out.slice(p.cursor);
      p.cursor = p.out.length;
      const status = p.exitCode === null ? `running for ${Math.round((Date.now() - p.startedAt) / 1000)}s` : `exited with code ${p.exitCode}`;
      return ok(`${truncateMiddle(chunk, 30_000).text || '(no new output)'}\n[${status}]`);
    },
  });

  const kill = defineTool<{ id: string }>({
    name: 'bash_kill',
    description: 'Terminate a background process.',
    inputSchema: s.object({ id: s.string() }),
    async execute({ id }, ctx) {
      const p = procs.get(id);
      if (!p) return fail(`No background process ${id}`);
      killGroup(p, 'SIGTERM');
      procs.delete(id);
      (ctx.session.state.get('bg.procs') as Map<string, BgProc> | undefined)?.delete(id);
      return ok(`Killed ${id}`);
    },
  });

  return [start, output, kill];
}

/** Kill all background processes started in a session. Runs automatically when that session ends. */
export function killBackground(state: Map<string, unknown>): void {
  const procs = state.get('bg.procs') as Map<string, BgProc> | undefined;
  for (const p of procs?.values() ?? []) killGroup(p, 'SIGKILL');
  procs?.clear();
}
