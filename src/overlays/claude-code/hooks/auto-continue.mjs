#!/usr/bin/env node
/**
 * harness-forge auto-continue — Stop hook that replaces the human who would type "keep going".
 *
 * Overlay twin of src/autonomy/nudge.ts (autoContinue + emptyTurnGuard). Inspects
 * `last_assistant_message` (falls back to the transcript) and, when the agent hands work back
 * ("let me know if…", "should I…?", "would you like me to…") or finishes with hedged, unverified
 * claims ("should work", "not tested"), refuses the stop with the "no human is available" nudge.
 * Evidence: METR notes agents asking "want me to commit?" in automated mode; research/02 §P13
 * (anti-early-stop wording, auto-continue prompts).
 *
 * Bounded by `autoContinue.maxNudges` per session (default 5, persisted in
 * `.claude/harness-state/auto-continue-<session>.json`); after that it has no opinion. Steps aside
 * once goal-continue has resolved the goal (complete / blocked / impossible).
 *
 * Config: `autoContinue: { maxNudges?, decisionsFile?='DECISIONS.md', requireEvidence?=true,
 *   emptyGuard?=true, message? }`. Env: HFORGE_MAX_NUDGES.
 */
import { killEngaged, lastAssistantText, logEvent, looksLikeHandBack, looksUnverified, readJson, readState, runHook, statePath, withLock, writeState } from './_lib.mjs';

await runHook('auto-continue', async (ctx) => {
  const ac = ctx.cfg.autoContinue ?? {};
  if (ac.enabled === false || killEngaged(ctx)) return;
  // goal-continue already resolved the run (verified complete / blocked / impossible): let it close.
  const goal = readJson(statePath(ctx, 'goal'), null);
  if (goal && goal.status && goal.status !== 'active') return;
  const max = Number.isFinite(ac.maxNudges) ? ac.maxNudges : 5;
  const decisions = ac.decisionsFile ?? 'DECISIONS.md';
  return withLock(ctx, 'auto-continue', async () => {
    const st = readState(ctx, 'auto-continue', { nudges: 0 });
    if (st.nudges >= max) return;
    const text = lastAssistantText(ctx.input);
    let reason = null;
    let kind = null;
    if (looksLikeHandBack(text)) {
      kind = 'hand-back';
      reason = ac.message ?? `No human is available to answer. Make the most reasonable decision yourself, note the assumption in ${decisions}, and continue until the task is fully done.`;
    } else if ((ac.requireEvidence ?? true) && looksUnverified(text)) {
      kind = 'unverified';
      reason = 'Your summary suggests the result has not been verified. Run the relevant checks (tests, build, or a direct reproduction) and confirm the outcome before finishing.';
    } else if ((ac.emptyGuard ?? true) && typeof ctx.input.last_assistant_message === 'string' && text.trim().length < 5) {
      kind = 'empty';
      reason = 'Your last response was empty. Continue the task, or if it is complete, give a final summary.';
    }
    if (!reason) return;
    st.nudges++;
    writeState(ctx, 'auto-continue', st);
    logEvent(ctx, { decision: 'block', kind, nudge: st.nudges, max });
    return { decision: 'block', reason };
  });
});
