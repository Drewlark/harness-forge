#!/usr/bin/env node
/**
 * harness-forge kill-switch — PreToolUse (and UserPromptSubmit) operator stop that needs no cooperation.
 *
 * Overlay twin of src/autonomy/integrity.ts killSwitch; CwC `kill-switch.sh` (research/02 §P15):
 * while `./AGENT_STOP` exists every tool call is denied. By default it also returns
 * `continue: false` so Claude Code halts instead of burning turns on denied calls (in-session
 * equivalent: stop with status 'aborted'). Stop events are never blocked (the agent may finish).
 *
 * Usage: `touch AGENT_STOP` to stop an overnight run; `rm AGENT_STOP` to re-enable.
 * Config: `killSwitch: { file?='AGENT_STOP', halt?=true }`. Env: HFORGE_KILL_FILE. Fails CLOSED.
 */
import path from 'node:path';
import { killEngaged, killSwitchFile, logEvent, runHook } from './_lib.mjs';

await runHook(
  'kill-switch',
  async (ctx) => {
    if (!killEngaged(ctx)) return;
    const file = path.relative(ctx.projectDir, killSwitchFile(ctx)) || 'AGENT_STOP';
    const halt = ctx.cfg.killSwitch?.halt ?? true;
    const reason = `Kill switch engaged (${file} exists).`;
    const haltFields = halt ? { continue: false, stopReason: `kill switch file ${file} present` } : {};
    logEvent(ctx, { decision: 'deny', file, halt });
    switch (ctx.event) {
      case 'Stop':
      case 'SubagentStop':
        return;
      case 'UserPromptSubmit':
        return { decision: 'block', reason };
      case 'PreToolUse':
      case '':
        return { ...haltFields, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `${reason} An operator has stopped this run; do not retry. Stop now.` } };
      default:
        return halt ? haltFields : undefined;
    }
  },
  { failClosed: true, defaultEvent: 'PreToolUse' },
);
