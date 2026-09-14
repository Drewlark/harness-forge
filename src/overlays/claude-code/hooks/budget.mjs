#!/usr/bin/env node
/**
 * harness-forge budget — per-session wall-clock and tool-call governor (PreToolUse + PostToolUse).
 *
 * Overlay twin of src/autonomy/budget.ts, three stages (research/02 §P15: soft warning → wrap-up →
 * hard stop; "a budget must never count as completion"):
 *  - PostToolUse: count the call; at each `warnAt` fraction (default 0.5, 0.8) add a one-time
 *    `additionalContext` budget check.
 *  - PreToolUse at/after the limit: deny the call with the BUDGET EXHAUSTED wrap-up instruction and
 *    mark `exhausted: true` in state (stop-gate / goal-continue then let the agent stop). After
 *    `graceDenials` (default 3) further denied calls, return `continue: false` to halt.
 * Dollar budgets are not visible to hooks: use `claude -p --max-budget-usd` (ralph.sh does).
 *
 * State: `.claude/harness-state/budget-<session>.json` ({startedAt, toolCalls, warned, exhausted}).
 * Config: `budget: { maxWallClockMin?, maxToolCalls?, warnAt?: number[], graceDenials?=3 }`.
 * Env: HFORGE_MAX_MINUTES, HFORGE_MAX_TOOL_CALLS.
 */
import { logEvent, readState, runHook, withLock, writeState } from './_lib.mjs';

function usage(st, b) {
  const out = [];
  if (b.maxToolCalls) out.push({ dimension: 'toolCalls', used: st.toolCalls, limit: b.maxToolCalls, ratio: st.toolCalls / b.maxToolCalls });
  if (b.maxWallClockMin) {
    const min = (Date.now() - Date.parse(st.startedAt)) / 60000;
    out.push({ dimension: 'wallClockMin', used: min, limit: b.maxWallClockMin, ratio: min / b.maxWallClockMin });
  }
  return out;
}

const describe = (u) => u.map((d) => (d.dimension === 'wallClockMin' ? `wall clock: ${Math.round(d.used)}m/${d.limit}m` : `tool calls: ${d.used}/${d.limit}`)).join(', ');

await runHook(
  'budget',
  async (ctx) => {
    const b = ctx.cfg.budget ?? {};
    if (b.enabled === false || (!b.maxToolCalls && !b.maxWallClockMin)) return;
    const warnAt = [...(b.warnAt ?? [0.5, 0.8])].sort((x, y) => x - y);
    const grace = b.graceDenials ?? 3;
    return withLock(ctx, 'budget', async () => {
      const st = readState(ctx, 'budget', { startedAt: new Date().toISOString(), toolCalls: 0, warned: [], exhausted: false, denials: 0 });
      const u = usage(st, b);
      const worst = u.reduce((w, d) => (!w || d.ratio > w.ratio ? d : w), null);
      const event = ctx.event || 'PreToolUse';

      if (event === 'PreToolUse') {
        if (!worst || worst.ratio < 1) return void writeState(ctx, 'budget', st);
        if (!st.exhausted) logEvent(ctx, { level: 'warn', budget: 'exhausted', dimension: worst.dimension, used: worst.used, limit: worst.limit });
        st.exhausted = true;
        st.denials++;
        writeState(ctx, 'budget', st);
        const reason = `BUDGET EXHAUSTED (${describe(u)}). Stop starting new work. In your next response, save any essential state (notes/todos), then give a final summary of what is done, what is not, and the next steps.`;
        const out = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
        if (st.denials > grace) return { ...out, continue: false, stopReason: `budget exhausted: ${worst.dimension} ${Math.round(worst.used)}/${worst.limit}` };
        return out;
      }

      // PostToolUse / PostToolUseFailure: account and warn
      st.toolCalls++;
      const after = usage(st, b);
      const w = after.reduce((acc, d) => (!acc || d.ratio > acc.ratio ? d : acc), null);
      let out;
      if (w && w.ratio < 1) {
        for (const t of warnAt) {
          if (w.ratio >= t && !st.warned.includes(t)) {
            st.warned.push(t);
            out = {
              hookSpecificOutput: {
                hookEventName: event,
                additionalContext: `Budget check: ${Math.round(w.ratio * 100)}% of ${w.dimension} used (${describe(after)}). ${t >= 0.8 ? 'Prioritize the most important remaining work and plan to finish soon.' : 'Stay focused on the core task.'}`,
              },
            };
          }
        }
      }
      writeState(ctx, 'budget', st);
      return out;
    });
  },
  { defaultEvent: 'PreToolUse' },
);
