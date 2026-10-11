/**
 * Journal — append-only JSONL event log for crash recovery, audit, replay and reports.
 *
 * The session's own messages are the source of truth for resume: we rebuild the
 * last epoch from `message` events. Tool calls that were issued but never got
 * results are resolved according to their declared `effect`:
 *   none / idempotent        → marked "interrupted; safe to re-run"
 *   at-least-once / unknown  → "interrupted; state unknown — verify before retrying"
 *   requires-compensation    → same, plus an explicit instruction not to repeat blindly
 */
import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import type { AgentEvent, AgentEventSink, Message, RunResult, Tool } from '../core/types.ts';

export interface JournalOptions {
  /** Include streaming deltas (large). Default false. */
  deltas?: boolean;
  /** Redact function applied to each serialized line. */
  redact?: (line: string) => string;
}

export function jsonlJournal(file: string, opts: JournalOptions = {}): AgentEventSink {
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  return (e: AgentEvent) => {
    if (e.type === 'model.delta' && !opts.deltas) return;
    let line = JSON.stringify(e, (_k, v) => (v instanceof Error ? { message: v.message, stack: v.stack } : v));
    if (opts.redact) line = opts.redact(line);
    appendFileSync(file, line + '\n');
  };
}

export interface LoadedJournal {
  sessionId?: string;
  agentPath?: string[];
  epochs: Map<number, Message[]>;
  lastEpoch: number;
  result?: RunResult;
  events: number;
}

/**
 * Load one session's transcript from a journal. A journal can hold several root sessions
 * (`hforge resume` appends the resumed session to the same file and re-emits its input at
 * epoch 0), so without `sessionId` this loads the LAST root session that recorded messages;
 * mixing sessions would duplicate tool_call ids or pick a stale epoch.
 */
export function loadJournal(file: string, opts: { sessionId?: string; rootOnly?: boolean } = {}): LoadedJournal {
  const out: LoadedJournal = { epochs: new Map(), lastEpoch: 0, events: 0 };
  if (!existsSync(file)) return out;
  const events: AgentEvent[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line));
    } catch {
      continue; // torn final line after a crash
    }
  }
  let sessionId = opts.sessionId;
  if (!sessionId) {
    const isRoot = (e: AgentEvent) => (e.agentPath?.length ?? 1) <= 1;
    sessionId = events.findLast((e) => isRoot(e) && e.type === 'message')?.sessionId ?? events.findLast(isRoot)?.sessionId;
  }
  for (const e of events) {
    if (opts.rootOnly !== false && e.agentPath?.length > 1) continue;
    if (sessionId && e.sessionId !== sessionId) continue;
    out.events++;
    out.sessionId = e.sessionId;
    out.agentPath = e.agentPath;
    if (e.type === 'message') {
      if (!out.epochs.has(e.epoch)) out.epochs.set(e.epoch, []);
      out.epochs.get(e.epoch)!.push(e.message);
      out.lastEpoch = Math.max(out.lastEpoch, e.epoch);
    } else if (e.type === 'session.end') out.result = e.result;
  }
  return out;
}

/**
 * Build the input for a new Session that resumes an interrupted run.
 * Returns null if the journal shows the run already finished.
 */
export function resumeInput(journal: LoadedJournal, opts: { tools?: Tool[]; note?: string; force?: boolean; /** 'execute' re-runs pending calls (deferred approvals); 'interrupt' marks them interrupted. */ pending?: 'interrupt' | 'execute' } = {}): Message[] | null {
  if (journal.result && !opts.force) return null;
  const msgs = [...(journal.epochs.get(journal.lastEpoch) ?? [])];
  if (!msgs.length) return null;
  const tools = new Map((opts.tools ?? []).map((t) => [t.name, t]));
  const last = msgs[msgs.length - 1];
  const notes: string[] = [];
  if (last.role === 'assistant') {
    const calls = last.content.filter((p) => p.type === 'tool_call') as Array<{ type: 'tool_call'; id: string; name: string; input: unknown }>;
    if (calls.length && opts.pending === 'execute') return msgs; // the session executes pending calls first
    if (calls.length) {
      msgs.push({
        role: 'user',
        meta: { kind: 'tool_results', source: 'resume' },
        content: calls.map((c) => {
          const effect = tools.get(c.name)?.annotations?.effect ?? (tools.get(c.name)?.annotations?.readOnly ? 'none' : undefined);
          const safe = effect === 'none' || effect === 'idempotent';
          return {
            type: 'tool_result' as const,
            callId: c.id,
            isError: true,
            content: safe
              ? `[interrupted] The harness restarted before ${c.name} finished. It is safe to re-run.`
              : `[interrupted] The harness restarted while ${c.name} may have been running. Its effects are unknown — inspect the current state before retrying.${effect === 'requires-compensation' ? ' Do NOT repeat this action without verifying it did not already happen.' : ''}`,
          };
        }),
      });
    }
  }
  notes.push(opts.note ?? 'The session was interrupted and has been resumed. Re-inspect the workspace (files, git status, running processes) before continuing, since some state may have changed.');
  msgs.push({ role: 'user', meta: { kind: 'reminder', source: 'resume' }, content: [{ type: 'text', text: `<system-reminder>\n${notes.join('\n')}\n</system-reminder>` }] });
  return msgs;
}
