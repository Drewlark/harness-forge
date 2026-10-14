/**
 * Stuck detection + recovery ladder.
 *
 * Long autonomous runs rarely crash; they spin. Signals:
 *  - repeat:       identical tool call (name + input) N times in a sliding window (tools annotated `repeatable` are exempt)
 *  - error-loop:   the same error text returned repeatedly
 *  - error-streak: many consecutive failing tool calls
 *  - oscillation:  a file returns to a previous content state (A→B→A edits)
 *  - no-progress:  many turns with no file changes / todo progress / verifier improvement
 *  - stop-churn:   the agent keeps trying to stop while gates keep refusing
 *
 * Recovery escalates: nudge → replan → fresh context (handoff) → stronger model → stop & notify.
 */
import { createHash } from 'node:crypto';
import type { HarnessPlugin, HookOutcome, ModelProvider, SessionHandle } from '../core/types.ts';
import { stableStringify } from '../core/util.ts';
import { getTodos } from '../tools/todo.ts';

export type StuckSignal = 'repeat' | 'error-loop' | 'error-streak' | 'oscillation' | 'no-progress' | 'stop-churn';

export type RecoveryStep =
  | { kind: 'nudge'; message?: string }
  | { kind: 'replan'; message?: string }
  | { kind: 'reset-context'; reason?: string }
  | { kind: 'escalate-model'; model: string; provider?: ModelProvider }
  | { kind: 'stop'; notify?: boolean };

export interface StuckDetectorOptions {
  repeatThreshold?: number; // default 3 identical calls
  repeatWindow?: number; // last N calls considered, default 12
  errorLoopThreshold?: number; // same error text, default 3
  errorStreakThreshold?: number; // consecutive errors, default 6
  noProgressTurns?: number; // default 25 (0 disables)
  stopChurnThreshold?: number; // default 4 stop attempts without progress
  /** Ladder executed in order on successive detections. */
  ladder?: RecoveryStep[];
  /** Turns to wait after a recovery step before escalating again. Default 4. */
  cooldownTurns?: number;
}

const hash = (v: unknown) => createHash('sha1').update(typeof v === 'string' ? v : stableStringify(v)).digest('hex').slice(0, 16);

export const DEFAULT_LADDER: RecoveryStep[] = [
  { kind: 'nudge' },
  { kind: 'replan' },
  { kind: 'reset-context' },
  { kind: 'stop', notify: true },
];

const MESSAGES: Record<StuckSignal, string> = {
  repeat: 'You have made the same tool call several times with identical arguments and are not making progress.',
  'error-loop': 'You keep hitting the same error.',
  'error-streak': 'Your last several tool calls all failed.',
  oscillation: 'You are undoing and redoing the same change (a file returned to an earlier state).',
  'no-progress': 'Many steps have passed without measurable progress (no file changes, todo updates, or verification improvements).',
  'stop-churn': 'You have repeatedly tried to finish while verification keeps failing.',
};

export function stuckDetector(opts: StuckDetectorOptions = {}): HarnessPlugin {
  const repeatThreshold = opts.repeatThreshold ?? 3;
  const repeatWindow = opts.repeatWindow ?? 12;
  const errorLoopThreshold = opts.errorLoopThreshold ?? 3;
  const errorStreakThreshold = opts.errorStreakThreshold ?? 6;
  const noProgressTurns = opts.noProgressTurns ?? 25;
  const stopChurnThreshold = opts.stopChurnThreshold ?? 4;
  const ladder = opts.ladder ?? DEFAULT_LADDER;
  const cooldown = opts.cooldownTurns ?? 4;

  // Per session: one plugin instance may be reused across sessions (e.g. outer-loop episodes).
  const fresh = () => ({
    recentCalls: [] as string[],
    errorCounts: new Map<string, number>(),
    errorStreak: 0,
    fileHistory: new Map<string, string[]>(),
    lastProgressTurn: 0,
    lastTodoHash: '',
    stopAttemptsSinceProgress: 0,
    level: 0,
    lastRecoveryTurn: -Infinity,
  });
  const states = new WeakMap<SessionHandle, ReturnType<typeof fresh>>();
  const stateOf = (session: SessionHandle) => {
    let st = states.get(session);
    if (!st) states.set(session, (st = fresh()));
    return st;
  };

  const progress = (st: ReturnType<typeof fresh>, turn: number) => {
    st.lastProgressTurn = turn;
    st.stopAttemptsSinceProgress = 0;
    // Identical calls only count as a loop when nothing changed in between (edit → test → edit → test is progress).
    st.recentCalls.length = 0;
  };

  const fileHash = async (session: SessionHandle, f: string) => {
    try {
      return hash(await session.config.env.readFile(f));
    } catch {
      return 'deleted';
    }
  };

  function recover(signal: StuckSignal, detail: string, session: SessionHandle): HookOutcome | void {
    const st = stateOf(session);
    if (session.turn - st.lastRecoveryTurn < cooldown) return;
    st.lastRecoveryTurn = session.turn;
    const step = ladder[Math.min(st.level, ladder.length - 1)];
    st.level++;
    session.emit({ type: 'custom', sessionId: session.id, agentPath: session.agentPath, ts: Date.now(), name: 'stuck', data: { signal, detail, step: step.kind, level: st.level } });
    const base = `${MESSAGES[signal]} ${detail}`.trim();
    switch (step.kind) {
      case 'nudge':
        return { addContext: step.message ?? `${base}\nStop and think: what exactly is failing and why? State a hypothesis, then try a materially different approach instead of repeating the last action.` };
      case 'replan':
        return {
          addContext:
            step.message ??
            `${base}\nYour current approach is not working. Write down (1) what you have learned, (2) at least two alternative strategies, (3) which one you will try and why. Update your todo list accordingly, then proceed. If a sub-problem is blocking, isolate it with a minimal reproduction.`,
        };
      case 'reset-context':
        session.requestContextReset(`stuck:${signal}`);
        return { addContext: `${base}\nThe harness is restarting your context with a summary of progress so far. Record anything essential in your notes or todo list now.` };
      case 'escalate-model':
        session.setModel(step.model, step.provider);
        return { addContext: `${base}\nA stronger model has taken over this task. Re-examine the problem from first principles.` };
      case 'stop':
        return { stopSession: { reason: `stuck (${signal}): ${detail}`, status: 'stuck' } };
    }
  }

  return {
    name: 'stuck-detector',
    hooks: [
      {
        event: 'tool.call',
        name: 'stuck:seed-history',
        tier: 'observer',
        handler: async ({ payload, session }) => {
          // Record a file's content before its first edit so a revert to the original (A→B→A) counts as oscillation.
          const { call } = payload;
          const p = (call.input as { path?: unknown } | undefined)?.path;
          if (typeof p !== 'string' || call.tool?.annotations?.readOnly) return;
          const st = stateOf(session);
          const f = session.config.env.resolve(p);
          if (st.fileHistory.has(f)) return;
          const h = await fileHash(session, f);
          if (h !== 'deleted') st.fileHistory.set(f, [h]);
        },
      },
      {
        event: 'tool.result',
        name: 'stuck:tool',
        priority: 850,
        handler: async ({ payload, session }) => {
          const { call, result } = payload;
          const st = stateOf(session);
          const key = hash({ n: call.name, i: call.input });
          st.recentCalls.push(key);
          if (st.recentCalls.length > repeatWindow) st.recentCalls.shift();
          // ToolAnnotations.repeatable (polling: sleep/think/wait) is exempt from repeat detection; errors still count below.
          if (call.tool?.annotations?.repeatable !== true) {
            recentCalls.push(key);
            if (recentCalls.length > repeatWindow) recentCalls.shift();
          }

          const changed = (result.meta?.filesChanged as string[] | undefined) ?? [];
          if (changed.length && !result.isError) {
            let mutated = false;
            for (const f of changed) {
              const h = await fileHash(session, f);
              const hist = st.fileHistory.get(f) ?? [];
              if (hist.at(-1) === h) continue; // rewritten with identical content: not a change
              mutated = true;
              const seenBefore = hist.includes(h);
              hist.push(h);
              if (hist.length > 20) hist.shift();
              st.fileHistory.set(f, hist);
              if (seenBefore) return recover('oscillation', `File: ${f}.`, session);
            }
            if (mutated) progress(st, session.turn);
          }
          if (call.name === 'todo_write') {
            const th = hash(getTodos(session).map((t) => [t.id, t.status]));
            if (th !== st.lastTodoHash && getTodos(session).some((t) => t.status === 'completed')) progress(st, session.turn);
            st.lastTodoHash = th;
          }

          if (result.isError) {
            st.errorStreak++;
            const text = typeof result.content === 'string' ? result.content : JSON.stringify(result.content);
            const ek = hash(`${call.name}:${text.slice(0, 400)}`);
            const n = (st.errorCounts.get(ek) ?? 0) + 1;
            st.errorCounts.set(ek, n);
            if (n >= errorLoopThreshold) {
              st.errorCounts.set(ek, 0);
              return recover('error-loop', `Tool ${call.name}: ${text.slice(0, 200)}`, session);
            }
            if (st.errorStreak >= errorStreakThreshold) {
              st.errorStreak = 0;
              return recover('error-streak', '', session);
            }
          } else st.errorStreak = 0;

          const repeats = st.recentCalls.filter((k) => k === key).length;
          if (repeats >= repeatThreshold && call.tool?.annotations?.readOnly !== false) {
            st.recentCalls.length = 0;
            return recover('repeat', `Repeated call: ${call.name}(${stableStringify(call.input).slice(0, 160)}).`, session);
          }
        },
      },
      {
        event: 'turn.end',
        name: 'stuck:progress',
        priority: 850,
        handler: ({ payload, session }) => {
          const st = stateOf(session);
          if (noProgressTurns > 0 && payload.turn - st.lastProgressTurn >= noProgressTurns) {
            st.lastProgressTurn = payload.turn;
            return recover('no-progress', `(${noProgressTurns} turns)`, session);
          }
        },
      },
      {
        event: 'stop',
        name: 'stuck:stop-churn',
        priority: 50,
        handler: ({ session }) => {
          const st = stateOf(session);
          st.stopAttemptsSinceProgress++;
          if (st.stopAttemptsSinceProgress >= stopChurnThreshold) {
            st.stopAttemptsSinceProgress = 0;
            const outcome = recover('stop-churn', '', session);
            // Let the stop gate still decide; just attach context / escalations.
            if (outcome && 'addContext' in outcome) return { addContext: outcome.addContext };
            return outcome ?? undefined;
          }
        },
      },
      {
        event: 'compact.after',
        name: 'stuck:reset-window',
        handler: ({ session }) => {
          const st = stateOf(session);
          st.errorCounts.clear();
          st.errorStreak = 0;
          progress(st, session.turn);
        },
      },
    ],
  };
}
