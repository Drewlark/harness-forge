/**
 * Nudge policies — replace the human who would otherwise type "keep going".
 *
 * autoContinue: when the agent stops to ask a question, seek permission, or
 * hand work back ("let me know if you'd like me to…"), refuse the stop and tell
 * it to decide, record the assumption, and continue.
 *
 * evidenceNudge: when the final message claims success with hedged language
 * and no verification evidence in recent turns, ask it to verify first.
 */
import type { HarnessPlugin, Message, SessionHandle } from '../core/types.ts';
import { textOf } from '../core/util.ts';

const QUESTION_PATTERNS = [
  /\b(should|shall|would you like|do you want|want me to|may i|can i|could you)\b[^.?!]*\?/i,
  /\blet me know\b/i,
  /\b(please )?(confirm|advise|clarify)\b[^.]*\b(before|whether|if|which)\b/i,
  /\bwaiting for (your|further) (input|instructions|confirmation)\b/i,
  /\b(next steps?|remaining work) (would|could) (be|include)\b/i,
  /\bif you('d| would) like\b/i,
  /\bI (can|could) (also|then|next)\b[^.]*\bif\b/i,
];

const HEDGE_PATTERNS = [/\bshould (now )?work\b/i, /\bI believe (this|it) (is|should)\b/i, /\bprobably (works|fixed)\b/i, /\bnot (been )?(tested|verified)\b/i, /\bin theory\b/i];

export function looksLikeHandBack(text: string): boolean {
  const tail = text.slice(-1500);
  return QUESTION_PATTERNS.some((p) => p.test(tail));
}

export function looksUnverified(text: string): boolean {
  return HEDGE_PATTERNS.some((p) => p.test(text.slice(-2000)));
}

export interface AutoContinueOptions {
  maxNudges?: number;
  /** Where the agent should record assumptions. */
  decisionsFile?: string;
  message?: string;
  /** Also nudge when the final message is hedged/unverified. Default true. */
  requireEvidence?: boolean;
}

export function autoContinue(opts: AutoContinueOptions = {}): HarnessPlugin {
  const max = opts.maxNudges ?? 5;
  // Per session: one plugin instance may be reused across sessions (e.g. outer-loop episodes).
  const nudges = new WeakMap<SessionHandle, number>();
  const decisions = opts.decisionsFile ?? 'DECISIONS.md';
  return {
    name: 'auto-continue',
    systemSections: [
      {
        id: 'autonomy',
        order: 100,
        text: [
          'You are running autonomously. No human is watching and nobody will answer questions mid-task.',
          `When something is ambiguous, choose the most reasonable interpretation consistent with the task, record the assumption in ${decisions}, and continue.`,
          'Do not stop to ask for permission or confirmation. Only finish when the task is complete and verified, or when it is truly impossible (explain why).',
        ].join(' '),
      },
    ],
    hooks: [
      {
        event: 'stop',
        name: 'auto-continue',
        priority: 100,
        handler: ({ payload, session }) => {
          const n = nudges.get(session) ?? 0;
          if (n >= max) return;
          // The goal tracker already resolved the run (verified complete / blocked / impossible): let it close.
          const goal = session.state.get('goal.state') as { status?: string } | undefined;
          if (goal && goal.status !== 'active') return;
          const text = payload.finalText;
          if (looksLikeHandBack(text)) {
            nudges.set(session, n + 1);
            return {
              decision: 'block',
              reason:
                opts.message ??
                `No human is available to answer. Make the most reasonable decision yourself, note the assumption in ${decisions}, and continue until the task is fully done.`,
            };
          }
          if ((opts.requireEvidence ?? true) && looksUnverified(text)) {
            nudges.set(session, n + 1);
            return { decision: 'block', reason: 'Your summary suggests the result has not been verified. Run the relevant checks (tests, build, or a direct reproduction) and confirm the outcome before finishing.' };
          }
        },
      },
    ],
  };
}

/** Detects when the model ends a turn with no tool calls and no real content (empty or filler). */
export function emptyTurnGuard(opts: { maxNudges?: number; /** Shorter final text counts as empty. Default 5; 1 for chat, where "3" is an answer. */ minChars?: number } = {}): HarnessPlugin {
  const nudges = new WeakMap<SessionHandle, number>();
  return {
    name: 'empty-turn-guard',
    hooks: [
      {
        // the allowance is per request: a new user prompt (a follow-up in a chat) resets it
        event: 'prompt.submit',
        name: 'empty-turn-guard:reset',
        handler: ({ session }) => void nudges.delete(session),
      },
      {
        event: 'stop',
        name: 'empty-turn-guard',
        priority: 90,
        handler: ({ payload, session }) => {
          const n = nudges.get(session) ?? 0;
          if (n >= (opts.maxNudges ?? 3)) return;
          if (payload.finalText.trim().length < (opts.minChars ?? 5)) {
            nudges.set(session, n + 1);
            return { decision: 'block', reason: 'Your last response was empty. Continue the task, or if it is complete, give a final summary.' };
          }
        },
      },
    ],
  };
}

export function lastAssistantText(messages: readonly Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'assistant') return textOf(messages[i].content);
  return '';
}
