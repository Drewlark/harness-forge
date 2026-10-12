/**
 * Stuck detection + recovery ladder.
 *
 * Long autonomous runs rarely crash; they spin. Signals:
 *  - repeat:       identical tool call (name + input) that got an identical result, N times
 *                  in a sliding window. Re-running a check whose output changed is not a loop.
 *  - error-loop:   the same error text returned repeatedly
 *  - error-streak: many consecutive failing tool calls
 *  - oscillation:  a file returns to a previous content state (A→B→A edits)
 *  - no-progress:  many turns with no file changes / todo progress / verifier improvement
 *  - stop-churn:   the agent keeps trying to stop while gates keep refusing
 *
 * Recovery escalates: nudge → replan → fresh context (handoff) → stronger model → stop & notify.
 * Real progress (a file change, a completed todo) resets the ladder, so separate rough patches
 * in a long run each start again from a nudge instead of accumulating toward a stop.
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
  repeatThreshold?: number; // default 3 identical calls with identical results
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

  const recentCalls: string[] = [];
  const errorCounts = new Map<string, number>();
  let errorStreak = 0;
  const fileHistory = new Map<string, string[]>();
  let lastProgressTurn = 0;
  let lastTodoHash = '';
  let stopAttemptsSinceProgress = 0;
  let level = 0;
  let lastRecoveryTurn = -Infinity;

  const progress = (turn: number) => {
    lastProgressTurn = turn;
    stopAttemptsSinceProgress = 0;
    level = 0;
  };

  function recover(signal: StuckSignal, detail: string, session: SessionHandle): HookOutcome | void {
    if (session.turn - lastRecoveryTurn < cooldown) return;
    lastRecoveryTurn = session.turn;
    const step = ladder[Math.min(level, ladder.length - 1)];
    level++;
    session.emit({ type: 'custom', sessionId: session.id, agentPath: session.agentPath, ts: Date.now(), name: 'stuck', data: { signal, detail, step: step.kind, level } });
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
        event: 'tool.result',
        name: 'stuck:tool',
        priority: 850,
        handler: async ({ payload, session }) => {
          const { call, result } = payload;
          const key = hash({ n: call.name, i: call.input, r: hash(result.content ?? '') });
          recentCalls.push(key);
          if (recentCalls.length > repeatWindow) recentCalls.shift();

          const changed = (result.meta?.filesChanged as string[] | undefined) ?? [];
          if (changed.length && !result.isError) {
            for (const f of changed) {
              let h: string;
              try {
                h = hash(await session.config.env.readFile(f));
              } catch {
                h = 'deleted';
              }
              const hist = fileHistory.get(f) ?? [];
              const seenBefore = hist.slice(0, -1).includes(h);
              hist.push(h);
              if (hist.length > 20) hist.shift();
              fileHistory.set(f, hist);
              if (seenBefore) return recover('oscillation', `File: ${f}.`, session);
            }
            progress(session.turn);
          }
          if (call.name === 'todo_write') {
            const th = hash(getTodos(session).map((t) => [t.id, t.status]));
            if (th !== lastTodoHash && getTodos(session).some((t) => t.status === 'completed')) progress(session.turn);
            lastTodoHash = th;
          }

          if (result.isError) {
            errorStreak++;
            const text = typeof result.content === 'string' ? result.content : JSON.stringify(result.content);
            const ek = hash(`${call.name}:${text.slice(0, 400)}`);
            const n = (errorCounts.get(ek) ?? 0) + 1;
            errorCounts.set(ek, n);
            if (n >= errorLoopThreshold) {
              errorCounts.set(ek, 0);
              return recover('error-loop', `Tool ${call.name}: ${text.slice(0, 200)}`, session);
            }
            if (errorStreak >= errorStreakThreshold) {
              errorStreak = 0;
              return recover('error-streak', '', session);
            }
          } else errorStreak = 0;

          const repeats = recentCalls.filter((k) => k === key).length;
          if (repeats >= repeatThreshold && call.tool?.annotations?.readOnly !== false) {
            recentCalls.length = 0;
            return recover('repeat', `Repeated call: ${call.name}(${stableStringify(call.input).slice(0, 160)}).`, session);
          }
        },
      },
      {
        event: 'turn.end',
        name: 'stuck:progress',
        priority: 850,
        handler: ({ payload, session }) => {
          if (noProgressTurns > 0 && payload.turn - lastProgressTurn >= noProgressTurns) {
            lastProgressTurn = payload.turn;
            return recover('no-progress', `(${noProgressTurns} turns)`, session);
          }
        },
      },
      {
        event: 'stop',
        name: 'stuck:stop-churn',
        priority: 50,
        handler: ({ session }) => {
          stopAttemptsSinceProgress++;
          if (stopAttemptsSinceProgress >= stopChurnThreshold) {
            stopAttemptsSinceProgress = 0;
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
          recentCalls.length = 0;
          errorCounts.clear();
          errorStreak = 0;
          // A context reset is a recovery step, not progress: keep the ladder level so a
          // run that is still stuck afterwards escalates instead of starting over.
          lastProgressTurn = session.turn;
          stopAttemptsSinceProgress = 0;
        },
      },
    ],
  };
}
