/**
 * Shell tools. `bash` for foreground commands; `bash_background` / `bash_output`
 * / `bash_kill` for long-running processes (dev servers, watchers, long builds)
 * so the agent loop is never blocked on them.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { s } from '../core/schema.ts';
import type { ExecResult, Tool } from '../core/types.ts';
import { newId, truncateMiddle } from '../core/util.ts';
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

/**
 * Background process tools. Uses the host process table, so only valid with
 * environments whose `cwd` is on the host (local / seatbelt / worktree).
 */
export function backgroundShellTools(opts: { maxBufferChars?: number } = {}): Tool[] {
  const procs = new Map<string, BgProc>();
  const maxBuf = opts.maxBufferChars ?? 200_000;

  const start = defineTool<{ command: string; cwd?: string }>({
    name: 'bash_background',
    description: 'Start a long-running command (dev server, watcher, long build) in the background. Returns a process id; poll with bash_output and stop with bash_kill.',
    inputSchema: s.object({ command: s.string(), cwd: s.optional(s.string()) }),
    annotations: { destructive: true, openWorld: true },
    async execute({ command, cwd }, ctx) {
      if (!['local', 'seatbelt', 'worktree'].includes(ctx.env.kind)) return fail(`bash_background is not supported in ${ctx.env.kind} environments`);
      const id = newId('bg');
      const proc = spawn('/bin/bash', ['-c', command], { cwd: cwd ? ctx.env.resolve(cwd) : ctx.env.cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const entry: BgProc = { id, command, proc, out: '', cursor: 0, exitCode: null, startedAt: Date.now() };
      const onData = (c: Buffer) => {
        entry.out += c.toString('utf8');
        if (entry.out.length > maxBuf) {
          const drop = entry.out.length - maxBuf;
          entry.out = entry.out.slice(drop);
          entry.cursor = Math.max(0, entry.cursor - drop);
        }
      };
      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', onData);
      proc.on('close', (code) => (entry.exitCode = code ?? -1));
      procs.set(id, entry);
      ctx.session.state.set('bg.procs', procs);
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
    async execute({ id }) {
      const p = procs.get(id);
      if (!p) return fail(`No background process ${id}`);
      try {
        if (p.proc.pid) process.kill(-p.proc.pid, 'SIGTERM');
      } catch {
        p.proc.kill('SIGTERM');
      }
      procs.delete(id);
      return ok(`Killed ${id}`);
    },
  });

  return [start, output, kill];
}

/** Kill all background processes started in a session (call from session.end). */
export function killBackground(state: Map<string, unknown>): void {
  const procs = state.get('bg.procs') as Map<string, BgProc> | undefined;
  for (const p of procs?.values() ?? []) {
    try {
      if (p.proc.pid) process.kill(-p.proc.pid, 'SIGKILL');
    } catch {
      /* ignore */
    }
  }
}
