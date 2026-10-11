/**
 * Decision ledger — per-session record of what each guardrail decided for a tool call.
 *
 * Why: the HookBus folds decisions by severity (deny/block > defer > ask > allow, matching
 * Claude Code's "a hook allow does not override deny/ask rules", research/07 §2.2, §3.7),
 * but a hook only sees the folded result, not which guardrail produced it or why.
 * Guardrail components write their verdicts here so later guardrails (command hooks
 * mapping a Claude-format `allow`, the action monitor skipping already-denied calls) can
 * take earlier ones into account.
 * Bounded to the most recent 500 calls per session.
 */
import type { SessionHandle } from '../core/types.ts';

export type LedgerDecision = 'allow' | 'ask' | 'deny' | 'defer' | 'none';

export interface LedgerEntry {
  source: string;
  decision: LedgerDecision;
  reason?: string;
  /** Explicit rule match (vs. a default); explicit asks must not be loosened by hook allows. */
  explicit?: boolean;
  forbidden?: boolean;
  ts: number;
}

const KEY = 'guardrails.ledger';
const MAX = 500;

function ledger(session: SessionHandle): Map<string, LedgerEntry[]> {
  let m = session.state.get(KEY) as Map<string, LedgerEntry[]> | undefined;
  if (!m) {
    m = new Map();
    session.state.set(KEY, m);
  }
  return m;
}

export function recordDecision(session: SessionHandle, callId: string, entry: Omit<LedgerEntry, 'ts'>): void {
  const m = ledger(session);
  const list = m.get(callId) ?? [];
  list.push({ ...entry, ts: Date.now() });
  m.delete(callId);
  m.set(callId, list);
  if (m.size > MAX) m.delete(m.keys().next().value!);
}

export function decisionsFor(session: SessionHandle, callId: string): readonly LedgerEntry[] {
  return ledger(session).get(callId) ?? [];
}

export function wasDenied(session: SessionHandle, callId: string): boolean {
  return decisionsFor(session, callId).some((e) => e.decision === 'deny');
}

/** An earlier hook (not a rules engine) approved this call — Claude Code hook `allow` semantics. */
export function hookApproved(session: SessionHandle, callId: string): LedgerEntry | undefined {
  return decisionsFor(session, callId).find((e) => e.decision === 'allow' && e.source.startsWith('command-hook'));
}

export function emitCustom(session: SessionHandle, name: string, data: unknown): void {
  session.emit({ type: 'custom', sessionId: session.id, agentPath: session.agentPath, ts: Date.now(), name, data });
}
