/**
 * Stop gate — the agent may only finish when verifiers pass.
 *
 * This is the in-session equivalent of a Claude Code Stop hook that exits 2:
 * when the model tries to end its turn, run the checks; if they fail, refuse
 * the stop and feed back exactly what failed. Bounded by maxBlocks so a task
 * that genuinely cannot pass doesn't loop forever.
 */
import type { HarnessPlugin, RunStatus, SessionHandle } from '../core/types.ts';
import { runVerifiers, type VerificationResult, type Verifier } from './verifiers.ts';

export interface StopGateOptions {
  verifiers: Verifier[];
  /** How many times the gate may refuse a stop. Default 8. */
  maxBlocks?: number;
  /** When blocks are exhausted: end with status 'unverified' (default) or allow completion. */
  onExhausted?: 'unverified' | 'allow';
  mode?: 'all' | 'fail-fast';
  /** Extra instruction appended to failure feedback. */
  guidance?: string;
  /**
   * During a budget wrap-up, verify once without blocking: a failure ends the run as 'budget_exceeded'
   * instead of asking for more work. Default true. Completion is never reported without passing checks.
   */
  respectBudgetWrapUp?: boolean;
}

export const GATE_STATE = 'stopGate.lastResults';

export function stopGate(opts: StopGateOptions): HarnessPlugin {
  const maxBlocks = opts.maxBlocks ?? 8;
  // Per session: one plugin instance may be reused across sessions (e.g. outer-loop episodes).
  const blockCounts = new WeakMap<SessionHandle, number>();
  const guidance =
    opts.guidance ??
    'Fix the underlying problems. Do not weaken, skip, or delete checks/tests to make them pass, and do not claim success without evidence. When everything passes, finish with a concise summary.';
  return {
    name: 'stop-gate',
    systemSections: [
      {
        id: 'stop-gate',
        order: 900,
        text: `Your work is verified automatically when you try to finish: ${opts.verifiers.map((v) => v.name).join(', ')}. If verification fails you will receive the failures and must keep working.`,
      },
    ],
    hooks: [
      {
        event: 'stop',
        name: 'stop-gate',
        priority: 500,
        handler: async ({ payload, session }) => {
          const blocks = blockCounts.get(session) ?? 0;
          const results = await runVerifiers(opts.verifiers, { env: session.config.env, session, finalText: payload.finalText, signal: undefined }, opts.mode ?? 'fail-fast');
          session.state.set(GATE_STATE, results);
          const failed = results.filter((r) => !r.pass);
          session.emit({ type: 'custom', sessionId: session.id, agentPath: session.agentPath, ts: Date.now(), name: 'stop-gate', data: { results, blocks } });
          if (!failed.length) return;
          if ((opts.respectBudgetWrapUp ?? true) && session.state.get('budget.wrapUp')) {
            return { stopSession: { reason: `budget exhausted with verification failing: ${failed.map((f) => f.name).join(', ')}`, status: 'budget_exceeded' } };
          }
          if (blocks >= maxBlocks) {
            if ((opts.onExhausted ?? 'unverified') === 'allow') return;
            const status: RunStatus = 'unverified';
            return { stopSession: { reason: `verification still failing after ${blocks} attempts: ${failed.map((f) => f.name).join(', ')}`, status } };
          }
          blockCounts.set(session, blocks + 1);
          return { decision: 'block', reason: formatFailures(failed, results, blocks + 1, maxBlocks, guidance) };
        },
      },
    ],
  };
}

export function formatFailures(failed: VerificationResult[], all: VerificationResult[], attempt: number, max: number, guidance: string): string {
  const header = `Verification failed (${failed.length}/${all.length} checks run failed; attempt ${attempt}/${max}).`;
  const body = failed.map((f) => `### ${f.name}\n${f.feedback}`).join('\n\n');
  return `${header}\n\n${body}\n\n${guidance}`;
}
