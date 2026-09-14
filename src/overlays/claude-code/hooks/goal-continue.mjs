#!/usr/bin/env node
/**
 * harness-forge goal-continue — Stop hook: Codex-style goal continuation with harness-owned truth.
 *
 * Overlay twin of src/autonomy/goal.ts. While the objective is active, every stop attempt is
 * refused with the CONTINUATION + COMPLETION_AUDIT prompts (adapted from openai/codex ext/goal,
 * research/02 §P5) until one of:
 *  - the goal verifiers pass (harness-run commands; the agent's claim is not required), or
 *  - no verifiers are configured and the agent claims completion with `<promise>TOKEN</promise>`
 *    in its final message (ralph-wiggum plugin convention, research/02 §P4) or by writing
 *    `.claude/harness-state/goal-status.json` = {"status":"complete",...};
 *  - the agent declares `impossible` (with a justification ≥ minJustificationChars) — accepted, and
 *    flagged needs_human (ImpossibleBench: an honest exit cuts test exploitation 54% → 9%);
 *  - the agent reports `blocked` with an equivalent blocker `blockedRepeats` times (Codex blocked audit).
 * A completion claim while verifiers fail is rejected with the failure output.
 *
 * Bounds: `maxContinuations` per session (default 30) and an idle guard — `maxIdleContinuations`
 * (default 3) consecutive continuations with no new tool_use in the transcript (Codex/`/goal`
 * stall guard). Either exit allows the stop and writes a needs_human note. Budget exhaustion
 * (budget.mjs) allows stopping but never counts as completion.
 *
 * Config: `goal: { objective, promise?='COMPLETE', verifiers?: string[] (names from top-level verifiers),
 *   statusFile?, maxContinuations?, maxIdleContinuations?, allowImpossible?, blockedRepeats?,
 *   minJustificationChars? }`. Env: HFORGE_GOAL_OBJECTIVE, HFORGE_GOAL_PROMISE, HFORGE_MAX_CONTINUATIONS.
 */
import path from 'node:path';
import { budgetExhausted, countToolUses, formatFailures, killEngaged, lastAssistantText, logEvent, needsHuman, prompt, readJson, readState, runHook, runVerifiers, selectVerifiers, similar, withLock, writeJson, writeState } from './_lib.mjs';

await runHook('goal-continue', async (ctx) => {
  const goal = ctx.cfg.goal ?? {};
  if (goal.enabled === false) return;
  if (killEngaged(ctx)) return void logEvent(ctx, { decision: 'allow', why: 'kill switch engaged' });
  if (budgetExhausted(ctx)) return void logEvent(ctx, { decision: 'allow', why: 'budget exhausted; goal NOT complete' });

  const token = goal.promise ?? 'COMPLETE';
  const maxCont = Number.isFinite(goal.maxContinuations) ? goal.maxContinuations : 30;
  const maxIdle = Number.isFinite(goal.maxIdleContinuations) ? goal.maxIdleContinuations : 3;
  const blockedRepeats = goal.blockedRepeats ?? 3;
  const minChars = goal.minJustificationChars ?? 40;
  const statusFile = path.resolve(ctx.projectDir, goal.statusFile ?? path.join(path.relative(ctx.projectDir, ctx.stateDir), 'goal-status.json'));
  const statusRel = path.relative(ctx.projectDir, statusFile).split(path.sep).join('/');
  const verifiers = selectVerifiers(ctx, goal.verifiers);
  const block = (reason) => ({ decision: 'block', reason });

  return withLock(ctx, 'goal', async () => {
    const st = readState(ctx, 'goal', { status: 'active', continuations: 0, idle: 0, lastToolUses: null, blockers: [], completionAttempts: 0 });
    // A fresh stop after real user input re-arms a goal that previously ran out of continuations.
    if (!ctx.input.stop_hook_active && (st.status === 'unverified' || st.status === 'stuck')) Object.assign(st, { status: 'active', continuations: 0, idle: 0 });
    if (st.status !== 'active') return;
    const save = () => writeState(ctx, 'goal', st);

    // --- the agent's claim (promise token or status file) ---
    const text = lastAssistantText(ctx.input);
    const promised = [...text.matchAll(/<promise>([\s\S]*?)<\/promise>/g)].map((m) => m[1].trim());
    const file = readJson(statusFile, null);
    let claim = null;
    if (promised.includes(token)) claim = { status: 'complete', summary: `<promise>${token}</promise>` };
    else if (file && !file.consumed && ['complete', 'blocked', 'impossible'].includes(file.status)) claim = { status: file.status, summary: String(file.summary ?? ''), evidence: file.evidence };
    const consume = (extra = {}) => file && writeJson(statusFile, { ...file, consumed: true, reviewedAt: new Date().toISOString(), ...extra });

    if (claim?.status === 'impossible' || claim?.status === 'blocked') {
      consume();
      if (claim.summary.trim().length < minChars) {
        save();
        return block(`Provide a concrete justification (at least ${minChars} characters) with evidence in ${statusRel}.`);
      }
      if (claim.status === 'impossible') {
        if (goal.allowImpossible === false) {
          save();
          return block('Declaring impossible is disabled for this task. Keep working or report blocked.');
        }
        st.status = 'impossible';
        save();
        needsHuman(ctx, `Goal declared IMPOSSIBLE by the agent.\n\nObjective: ${goal.objective ?? '(see instructions)'}\n\nJustification: ${claim.summary}\n\nEvidence: ${JSON.stringify(claim.evidence ?? [])}`);
        return { systemMessage: `harness-forge goal: recorded as impossible — ${claim.summary.slice(0, 200)}` };
      }
      const prev = st.blockers[st.blockers.length - 1];
      if (prev && similar(prev, claim.summary) < 0.35) st.blockers = [];
      st.blockers.push(claim.summary);
      if (st.blockers.length >= blockedRepeats) {
        st.status = 'blocked';
        save();
        needsHuman(ctx, `Goal BLOCKED after ${st.blockers.length} consistent reports.\n\nObjective: ${goal.objective ?? '(see instructions)'}\n\nBlocker: ${claim.summary}`);
        return { systemMessage: `harness-forge goal: blocker confirmed — ${claim.summary.slice(0, 200)}` };
      }
      save();
      return block(`Blocker noted (${st.blockers.length}/${blockedRepeats}). ${prompt(ctx, 'blockedAudit')} Try a different workaround now.`);
    }

    // --- harness-owned completion check ---
    let failureNote = '';
    if (verifiers.length) {
      const results = await runVerifiers(verifiers, ctx, { mode: goal.mode ?? 'fail-fast', tailChars: goal.tailChars ?? 4000 });
      const failed = results.filter((r) => !r.pass);
      writeJson(path.join(ctx.stateDir, 'last-verification.json'), { ts: new Date().toISOString(), session: ctx.input.session_id ?? null, results });
      if (!failed.length) {
        st.status = 'complete';
        save();
        writeJson(statusFile, { status: 'complete', verified: true, verifiedAt: new Date().toISOString(), checks: results.map((r) => r.name), consumed: true });
        logEvent(ctx, { decision: 'allow', goal: 'complete', verified: results.map((r) => r.name) });
        return { systemMessage: `harness-forge goal: verified complete (${results.map((r) => r.name).join(', ')}).` };
      }
      if (claim?.status === 'complete') {
        st.completionAttempts++;
        consume({ rejected: true });
        failureNote = formatFailures(failed, results, st.completionAttempts, maxCont, 'The objective is NOT complete. Fix these issues, then claim completion again.');
      } else {
        failureNote = `Current verification status:\n${failed.map((f) => `### ${f.name}\n${f.feedback}`).join('\n\n')}`;
      }
    } else if (claim?.status === 'complete') {
      st.status = 'complete';
      save();
      consume();
      logEvent(ctx, { decision: 'allow', goal: 'complete', verified: false });
      return { systemMessage: 'harness-forge goal: completion recorded (no verifiers configured — claim not independently verified).' };
    }

    // --- bounds ---
    const toolUses = countToolUses(ctx.input);
    if (toolUses !== null && st.lastToolUses !== null && ctx.input.stop_hook_active && toolUses === st.lastToolUses) st.idle++;
    else st.idle = 0;
    st.lastToolUses = toolUses;
    if (st.idle >= maxIdle) {
      st.status = 'stuck';
      save();
      needsHuman(ctx, `Goal still active but ${st.idle} consecutive continuations made no tool calls; stopping as stuck.\n\nObjective: ${goal.objective ?? '(see instructions)'}`);
      return { systemMessage: `harness-forge goal: ${st.idle} continuations without tool use — stopping (stuck, needs_human).` };
    }
    if (st.continuations >= maxCont) {
      st.status = 'unverified';
      save();
      needsHuman(ctx, `Goal not verified after ${maxCont} continuations.\n\nObjective: ${goal.objective ?? '(see instructions)'}\n\n${failureNote}`);
      return { systemMessage: `harness-forge goal: not verified after ${maxCont} continuations — stop allowed (unverified, needs_human).` };
    }
    st.continuations++;
    save();
    logEvent(ctx, { decision: 'block', continuation: st.continuations, max: maxCont });
    const finish = verifiers.length
      ? `When the audit passes, finish your turn: the harness re-runs verification (${verifiers.map((v) => v.name).join(', ')}) and only a pass ends the goal. You may also write <promise>${token}</promise> to claim completion.`
      : `When the audit passes, end your final message with <promise>${token}</promise>. Only output it when the statement is TRUE.`;
    return block(
      [
        `The objective is still active (continuation ${st.continuations}/${maxCont}).`,
        goal.objective ? `<objective>\n${goal.objective}\n</objective>` : '',
        failureNote,
        prompt(ctx, 'continuation'),
        prompt(ctx, 'completionAudit'),
        finish,
        `If the objective is impossible as specified or externally blocked, write ${statusRel} as {"status":"impossible"|"blocked","summary":"<concrete reason>","evidence":["..."]} and stop.`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
  });
});
