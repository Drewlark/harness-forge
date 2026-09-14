#!/usr/bin/env node
/**
 * harness-forge steer — inject operator guidance from STEER.md at the next boundary, then clear it.
 *
 * Overlay twin of src/autonomy/integrity.ts steerFile; CwC `steer.sh` (research/02 §P13.6):
 * the operator writes STEER.md, the next UserPromptSubmit / PostToolUse / SessionStart hook
 * appends "OPERATOR STEERING: … Pause what you were about to do, incorporate this guidance,
 * then continue." as `additionalContext` (appended, never spliced into history). On Stop the
 * guidance is delivered with `decision: "block"` so a finishing agent picks it up.
 *
 * The file is consumed atomically (renamed into `.claude/harness-state/steer-consumed-*.md`, then
 * recreated empty) so parallel PostToolUse firings inject it exactly once.
 * Config: `steer: { file?='STEER.md' }`. Env: HFORGE_STEER_FILE.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { logEvent, runHook } from './_lib.mjs';

const CONTEXT_EVENTS = new Set(['UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'SessionStart', 'PreToolUse', 'Notification']);

await runHook(
  'steer',
  async (ctx) => {
    const rel = ctx.cfg.steer?.file ?? 'STEER.md';
    const file = path.resolve(ctx.projectDir, rel);
    if (!existsSync(file)) return;
    if (!readFileSync(file, 'utf8').trim()) return;
    mkdirSync(ctx.stateDir, { recursive: true });
    const consumed = path.join(ctx.stateDir, `steer-consumed-${Date.now()}-${process.pid}.md`);
    try {
      renameSync(file, consumed);
    } catch {
      return; // another hook instance consumed it first
    }
    try {
      writeFileSync(file, '', { flag: 'wx' });
    } catch {}
    const text = readFileSync(consumed, 'utf8').trim();
    if (!text) return;
    const msg = `OPERATOR STEERING (from ${rel}): ${text}\nPause what you were about to do, incorporate this guidance, then continue.`;
    logEvent(ctx, { steer: text.slice(0, 500) });
    if (ctx.event === 'Stop' || ctx.event === 'SubagentStop') return { decision: 'block', reason: msg };
    if (CONTEXT_EVENTS.has(ctx.event)) return { hookSpecificOutput: { hookEventName: ctx.event, additionalContext: msg } };
    return { systemMessage: msg };
  },
  { defaultEvent: 'PostToolUse' },
);
