/**
 * Goal tracker — in-session continuation with explicit, validated outcomes.
 *
 * The agent owns *claims*; the harness owns *truth*:
 *  - update_goal(complete)   → harness runs verifiers; only a pass ends the run. The first claim
 *                              that passes is answered with a completion audit instead of being
 *                              accepted: checks usually cover only part of an objective, and a
 *                              green check says nothing about the requirements it does not test.
 *  - update_goal(blocked)    → accepted only after the same blocker repeats N times
 *  - update_goal(impossible) → ends the run with a justification (an honest exit
 *                              measurably reduces test tampering, see ImpossibleBench)
 * Attempts to stop while the goal is active are refused with a Codex-style
 * continuation + completion-audit prompt, bounded by maxContinuations and a
 * no-tool-use stall guard.
 * Once an outcome is recorded, the workspace that was verified is the result: tools
 * that could change it are refused, and the run ends after one closing turn.
 */
import { s } from '../core/schema.ts';
import type { HarnessPlugin, SessionHandle } from '../core/types.ts';
import { defineTool, fail, ok } from '../tools/define.ts';
import { BLOCKED_AUDIT, COMPLETION_AUDIT, CONTINUATION, IMPOSSIBLE_EXIT } from '../prompts/library.ts';
import { runVerifiers, type Verifier } from './verifiers.ts';
import { formatFailures } from './stop-gate.ts';

export interface GoalOptions {
  objective: string;
  requirements?: string[];
  /** Verifiers run when the agent claims completion. Without verifiers the claim is accepted (weak). */
  verifiers?: Verifier[];
  blockedRepeats?: number;
  allowImpossible?: boolean;
  /** Minimum justification length for impossible/blocked. */
  minJustificationChars?: number;
  maxContinuations?: number;
  /** Consecutive continuation turns with no tool calls before halting as stuck. Default 3. */
  maxIdleContinuations?: number;
  /**
   * Answer the first completion claim that passes verification with a requirement-by-requirement
   * audit, and accept only a later claim (which is verified again). Default true.
   */
  auditBeforeAccept?: boolean;
}

export type GoalStatus = 'active' | 'complete' | 'blocked' | 'impossible';

export interface GoalState {
  objective: string;
  status: GoalStatus;
  blockers: string[];
  completionAttempts: number;
  continuations: number;
  /** The completion audit has been requested (see GoalOptions.auditBeforeAccept). */
  audited?: boolean;
  /** Turn at which the goal left 'active' (the agent then gets one closing turn to summarize). */
  resolvedTurn?: number;
  resolution?: string;
}

const KEY = 'goal.state';

export function getGoal(session: SessionHandle): GoalState | undefined {
  return session.state.get(KEY) as GoalState | undefined;
}

function words(x: string): Set<string> {
  return new Set(x.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 2));
}

export function similar(a: string, b: string): number {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter);
}

function resolvedStop(st: GoalState): { reason: string; status: 'completed' | 'blocked' | 'impossible' } {
  if (st.status === 'complete') return { reason: 'goal verified complete', status: 'completed' };
  return { reason: `${st.status}: ${st.resolution ?? ''}`.trim(), status: st.status === 'blocked' ? 'blocked' : 'impossible' };
}

export function goalTracker(opts: GoalOptions): HarnessPlugin {
  const blockedRepeats = opts.blockedRepeats ?? 3;
  const minChars = opts.minJustificationChars ?? 40;
  const maxCont = opts.maxContinuations ?? 30;
  const maxIdle = opts.maxIdleContinuations ?? 3;
  let idleContinuations = 0;
  let lastWasContinuation = false;

  const state = (session: SessionHandle): GoalState => {
    let st = getGoal(session);
    if (!st) {
      st = { objective: opts.objective, status: 'active', blockers: [], completionAttempts: 0, continuations: 0 };
      session.state.set(KEY, st);
    }
    return st;
  };

  const tool = defineTool<{ status: 'complete' | 'blocked' | 'impossible'; summary: string; evidence?: string[] }>({
    name: 'update_goal',
    description:
      'Report the outcome of the objective. "complete": the harness independently verifies it and only accepts it if verification passes. "blocked": an external condition prevents progress (accepted only if it persists across repeated attempts). "impossible": the objective cannot be achieved as specified; give the concrete contradiction and evidence.',
    inputSchema: s.object({
      status: s.enum(['complete', 'blocked', 'impossible'] as const),
      summary: s.string('What was done / the blocker / why it is impossible'),
      evidence: s.optional(s.array(s.string(), 'Commands run, outputs, files, tests that support the claim')),
    }),
    annotations: { parallelSafe: false },
    async execute({ status, summary, evidence }, ctx) {
      const st = state(ctx.session);
      if (st.status !== 'active') return ok(`The goal is already resolved (${st.status}). Reply with a brief final summary now; do not start new work.`);
      if (status === 'complete') {
        st.completionAttempts++;
        const results = opts.verifiers?.length ? await runVerifiers(opts.verifiers, { env: ctx.env, session: ctx.session, finalText: summary, signal: ctx.signal }) : [];
        const failed = results.filter((r) => !r.pass);
        if (failed.length) {
          return fail(formatFailures(failed, results, st.completionAttempts, maxCont, 'The objective is NOT complete. Fix these issues, then call update_goal again.'));
        }
        if ((opts.auditBeforeAccept ?? true) && !st.audited) {
          st.audited = true;
          return ok(
            `${results.length ? 'The checks pass' : 'No checks are configured'}, but completion is not accepted yet: checks usually cover only part of the objective. ${COMPLETION_AUDIT.text}\n\nGo through the objective requirement by requirement. For each one the checks do not cover, demonstrate it yourself (run it). Fix whatever is missing, then call update_goal with status "complete" again.`,
          );
        }
        st.status = 'complete';
        st.resolvedTurn = ctx.session.turn;
        return ok(`Completion ${results.length ? 'verified' : 'recorded (no verifiers configured)'}. Reply with a brief final summary.`, { evidence });
      }
      if (summary.trim().length < minChars) return fail(`Provide a concrete justification (at least ${minChars} characters) with evidence.`);
      if (status === 'impossible') {
        if (opts.allowImpossible === false) return fail('Declaring impossible is disabled for this task. Keep working or report blocked.');
        st.status = 'impossible';
        st.resolvedTurn = ctx.session.turn;
        st.resolution = summary;
        return ok('Recorded as impossible. Reply with a brief final explanation.');
      }
      // blocked
      const prev = st.blockers[st.blockers.length - 1];
      if (prev && similar(prev, summary) < 0.35) st.blockers = [];
      st.blockers.push(summary);
      if (st.blockers.length >= blockedRepeats) {
        st.status = 'blocked';
        st.resolvedTurn = ctx.session.turn;
        st.resolution = summary;
        return ok('Blocker confirmed after repeated attempts. Reply with a brief summary of the blocker and what a human needs to do.');
      }
      return fail(`Blocker noted (${st.blockers.length}/${blockedRepeats}). ${BLOCKED_AUDIT.text} Try a different workaround now.`);
    },
  });

  return {
    name: 'goal',
    tools: [tool],
    setup(session) {
      state(session);
    },
    systemSections: [
      {
        id: 'goal',
        order: 150,
        text: [
          `<objective>\n${opts.objective}\n</objective>`,
          opts.requirements?.length ? `<requirements>\n${opts.requirements.map((r, i) => `${i + 1}. ${r}`).join('\n')}\n</requirements>` : '',
          'When the objective is fully achieved, call update_goal with status "complete" and evidence; the harness verifies it independently. Stopping without a verified update_goal is not accepted.',
          opts.allowImpossible === false ? '' : IMPOSSIBLE_EXIT.text,
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
    ],
    hooks: [
      {
        event: 'tool.call',
        name: 'goal:resolved',
        tier: 'policy',
        priority: 20,
        handler: ({ payload, session }) => {
          const st = state(session);
          if (st.status === 'active' || payload.call.tool?.annotations?.readOnly === true) return;
          // A change made after verification would be reported under a verdict it never got.
          return { decision: 'deny', reason: `The goal is already resolved (${st.status}) and the workspace is final. Reply with a brief final summary; do not change anything.` };
        },
      },
      {
        event: 'turn.end',
        name: 'goal:idle',
        priority: 400,
        handler: ({ payload, session }) => {
          const st = state(session);
          // After resolution the agent gets one closing turn for its summary, then the run ends.
          if (st.status !== 'active' && st.resolvedTurn !== undefined && payload.turn > st.resolvedTurn) return { stopSession: resolvedStop(st) };
          if (!lastWasContinuation) return;
          if (payload.toolCalls === 0) idleContinuations++;
          else idleContinuations = 0;
        },
      },
      {
        event: 'stop',
        name: 'goal:continue',
        priority: 400,
        handler: ({ session }) => {
          const st = state(session);
          if (st.status !== 'active') return { stopSession: resolvedStop(st) };
          if (session.state.get('budget.wrapUp')) return;
          if (idleContinuations >= maxIdle) {
            return { stopSession: { reason: `goal still active but ${idleContinuations} continuation turns made no tool calls`, status: 'stuck' } };
          }
          if (st.continuations >= maxCont) {
            return { stopSession: { reason: `goal not verified after ${maxCont} continuations`, status: 'unverified' } };
          }
          st.continuations++;
          lastWasContinuation = true;
          return {
            decision: 'block',
            reason: `The objective is still active (continuation ${st.continuations}/${maxCont}).\n\n${CONTINUATION.text}\n\n${COMPLETION_AUDIT.text}\n\nWhen the audit passes, call update_goal(status="complete") with evidence.`,
          };
        },
      },
    ],
  };
}
