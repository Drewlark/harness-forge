#!/usr/bin/env node
/**
 * harness-forge stop-gate — Stop / SubagentStop hook: the agent may only finish when verifiers pass.
 *
 * Overlay twin of src/autonomy/stop-gate.ts. On every stop attempt it runs the configured
 * verifier commands (`verifiers: [{name, command, timeoutSec?}]`, fail-fast by default). If any
 * fail it answers `{"decision":"block","reason": <failures + output tail + anti-reward-hacking
 * guidance>}` so Claude keeps working (research/02 §P4: Stop hook contract).
 *
 * Bounded twice:
 *  - its own persisted per-session block counter (`.claude/harness-state/stop-gate-<session>.json`),
 *    reset whenever `stop_hook_active` is false (a fresh stop after real user input);
 *  - `stopGate.maxBlocks` (default 8 = Claude Code's CLAUDE_CODE_STOP_HOOK_BLOCK_CAP default).
 *    When exhausted the stop is ALLOWED and a `needs_human` note is written to
 *    `.claude/harness-state/NEEDS_HUMAN.md` — "unknown states stop, never loop".
 * The gate steps aside when the kill switch file exists or budget.mjs marked the budget exhausted.
 *
 * Config: `stopGate: { maxBlocks?, mode?: 'fail-fast'|'all', tailChars?, guidance?, verifiers?: string[] }`.
 * Env: HFORGE_VERIFY, HFORGE_MAX_BLOCKS (see _lib.mjs).
 */
import path from 'node:path';
import { budgetExhausted, formatFailures, killEngaged, logEvent, needsHuman, prompt, readState, runHook, runVerifiers, selectVerifiers, withLock, writeJson, writeState } from './_lib.mjs';

const DEFAULT_GUIDANCE =
  'Fix the underlying problems. Do not weaken, skip, or delete checks/tests to make them pass, and do not claim success without evidence. When everything passes, finish with a concise summary.';

await runHook('stop-gate', async (ctx) => {
  const gate = ctx.cfg.stopGate ?? {};
  if (gate.enabled === false) return;
  const verifiers = selectVerifiers(ctx, gate.verifiers);
  if (!verifiers.length) return;
  if (killEngaged(ctx)) return void logEvent(ctx, { decision: 'allow', why: 'kill switch engaged' });
  if (budgetExhausted(ctx)) return void logEvent(ctx, { decision: 'allow', why: 'budget exhausted (wrap-up)' });
  const maxBlocks = Number.isFinite(gate.maxBlocks) ? gate.maxBlocks : 8;

  return withLock(ctx, 'stop-gate', async () => {
    const state = readState(ctx, 'stop-gate', { blocks: 0, totalBlocks: 0 });
    if (!ctx.input.stop_hook_active) state.blocks = 0;
    const results = await runVerifiers(verifiers, ctx, { mode: gate.mode ?? 'fail-fast', tailChars: gate.tailChars ?? 6000 });
    const failed = results.filter((r) => !r.pass);
    writeJson(path.join(ctx.stateDir, 'last-verification.json'), { ts: new Date().toISOString(), session: ctx.input.session_id ?? null, results });

    if (!failed.length) {
      state.blocks = 0;
      writeState(ctx, 'stop-gate', state);
      logEvent(ctx, { decision: 'allow', verified: results.map((r) => r.name) });
      return;
    }
    const names = failed.map((f) => f.name).join(', ');
    if (state.blocks >= maxBlocks) {
      needsHuman(ctx, `Verification still failing after ${state.blocks} blocked stop attempts (${names}). The stop was allowed so the run does not loop forever; the work is UNVERIFIED.\n\n${failed.map((f) => `### ${f.name}\n${f.feedback}`).join('\n\n')}`);
      state.blocks = 0;
      writeState(ctx, 'stop-gate', state);
      return { systemMessage: `harness-forge stop-gate: verification still failing after ${maxBlocks} attempts (${names}); stop allowed and flagged needs_human.` };
    }
    state.blocks++;
    state.totalBlocks++;
    writeState(ctx, 'stop-gate', state);
    logEvent(ctx, { decision: 'block', failed: failed.map((f) => f.name), attempt: state.blocks, max: maxBlocks });
    const guidance = `${gate.guidance ?? DEFAULT_GUIDANCE}\n\n${prompt(ctx, 'antiRewardHacking')}`;
    return { decision: 'block', reason: formatFailures(failed, results, state.blocks, maxBlocks, guidance) };
  });
});
