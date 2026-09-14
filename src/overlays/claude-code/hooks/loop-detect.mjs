#!/usr/bin/env node
/**
 * harness-forge loop-detect — PostToolUse / PostToolUseFailure doom-loop detector.
 *
 * Overlay twin of src/autonomy/stuck.ts (repeat, error-loop and error-streak signals). Thresholds
 * follow research/02 §6.4: identical tool call 3 (warn) / 5 (act) — opencode 3, Gemini CLI 5,
 * OpenHands 4; same error signature 3; consecutive failures 6.
 *
 * Persists per session in `.claude/harness-state/loop-detect-<session>.json`:
 *  - a sliding window of hashes of (tool_name, tool_input). Non-edit calls are hashed together
 *    with an "edit epoch" that advances on every successful Write/Edit/MultiEdit/NotebookEdit, so
 *    re-running `npm test` after a code change is NOT a repeat (Gemini loop-judge guidance);
 *  - counts of error signatures (tool + first 400 chars of the error) and the failure streak.
 *
 * Soft threshold → `additionalContext` nudge ("state a hypothesis, try a materially different
 * approach"). Hard threshold → `decision: "block"` with the REPLAN prompt; the window resets after
 * each hard signal. Polling tools (TaskOutput, BashOutput, Monitor, …) are exempt.
 *
 * Config: `loopDetect: { repeatWarn?=3, repeatBlock?=5, window?=20, errorWarn?=3, errorBlock?=5,
 *   streakBlock?=6, exemptTools?: string[] }`. Env: HFORGE_LOOP_WARN, HFORGE_LOOP_BLOCK.
 */
import { hash, logEvent, prompt, readState, runHook, stableStringify, withLock, WRITE_TOOLS, writeState } from './_lib.mjs';

const DEFAULT_EXEMPT = ['TaskOutput', 'BashOutput', 'Monitor', 'ScheduleWakeup', 'TaskGet', 'TaskList', 'write_stdin'];

function errorText(input) {
  if (input.hook_event_name === 'PostToolUseFailure') return String(input.error ?? 'tool failed');
  const r = input.tool_response;
  if (r && typeof r === 'object' && (r.is_error === true || r.isError === true)) return typeof r.content === 'string' ? r.content : JSON.stringify(r.content ?? r);
  return null;
}

await runHook(
  'loop-detect',
  async (ctx) => {
    const ld = ctx.cfg.loopDetect ?? {};
    if (ld.enabled === false) return;
    const { tool_name: tool, tool_input: toolInput } = ctx.input;
    if (!tool || (ld.exemptTools ?? DEFAULT_EXEMPT).includes(tool)) return;
    const repeatWarn = ld.repeatWarn ?? 3;
    const repeatBlock = ld.repeatBlock ?? 5;
    const windowSize = ld.window ?? 20;
    const errorWarn = ld.errorWarn ?? 3;
    const errorBlock = ld.errorBlock ?? 5;
    const streakBlock = ld.streakBlock ?? 6;
    const event = ctx.event || 'PostToolUse';

    return withLock(ctx, 'loop-detect', async () => {
      const st = readState(ctx, 'loop-detect', { calls: [], errors: {}, streak: 0, editEpoch: 0, warned: {} });
      const err = errorText(ctx.input);
      const isEdit = WRITE_TOOLS.has(tool);
      const key = hash(isEdit ? { n: tool, i: toolInput } : { n: tool, i: toolInput, e: st.editEpoch });
      st.calls.push(key);
      if (st.calls.length > windowSize) st.calls.splice(0, st.calls.length - windowSize);
      if (isEdit && !err) st.editEpoch++;

      let signal = null;
      let severity = null;
      let detail = '';
      if (err) {
        st.streak++;
        const sig = hash(`${tool}:${err.slice(0, 400)}`);
        const n = (st.errors[sig] ?? 0) + 1;
        st.errors[sig] = n;
        if (n >= errorBlock) {
          signal = 'error-loop';
          severity = 'block';
          detail = `You keep hitting the same error (${n} times). Tool ${tool}: ${err.slice(0, 200)}`;
          st.errors[sig] = 0;
        } else if (n >= errorWarn && !st.warned[sig]) {
          signal = 'error-loop';
          severity = 'warn';
          detail = `You keep hitting the same error (${n} times). Tool ${tool}: ${err.slice(0, 200)}`;
          st.warned[sig] = true;
        } else if (st.streak >= streakBlock) {
          signal = 'error-streak';
          severity = 'block';
          detail = `Your last ${st.streak} tool calls all failed.`;
          st.streak = 0;
        }
      } else st.streak = 0;

      if (!signal) {
        const repeats = st.calls.filter((k) => k === key).length;
        const desc = `${tool}(${stableStringify(toolInput ?? {}).slice(0, 160)})`;
        if (repeats >= repeatBlock) {
          signal = 'repeat';
          severity = 'block';
          detail = `You have made the same tool call ${repeats} times with identical arguments and are not making progress: ${desc}.`;
          st.calls = [];
        } else if (repeats >= repeatWarn && !st.warned[key]) {
          signal = 'repeat';
          severity = 'warn';
          detail = `You have made the same tool call ${repeats} times with identical arguments: ${desc}.`;
          st.warned[key] = true;
        }
      }
      // keep the warned map bounded
      const warnedKeys = Object.keys(st.warned);
      if (warnedKeys.length > 200) for (const k of warnedKeys.slice(0, warnedKeys.length - 200)) delete st.warned[k];
      writeState(ctx, 'loop-detect', st);
      if (!signal) return;
      logEvent(ctx, { signal, severity, detail: detail.slice(0, 300) });
      if (severity === 'warn') {
        return { hookSpecificOutput: { hookEventName: event, additionalContext: `${detail}\nStop and think: what exactly is failing and why? State a hypothesis, then try a materially different approach instead of repeating the last action.` } };
      }
      return { decision: 'block', reason: `${detail}\n${prompt(ctx, 'replan')}` };
    });
  },
  { defaultEvent: 'PostToolUse' },
);
