#!/usr/bin/env node
/**
 * harness-forge commit-on-stop — Stop / SessionEnd hook that checkpoints work in git. Never blocks.
 *
 * CwC `commit-on-stop.sh` (research/02 §P14): `git commit -am "session checkpoint: <date>"` at Stop,
 * tracked files only so screenshots/logs stay out. Claude Code's own checkpoints don't track
 * Bash-made changes ("not a replacement for version control"); git does. Overlay twin of
 * src/autonomy/checkpoint.ts gitCheckpoints({ on: ['stop'] }).
 *
 * Skips silently outside a git repository, when nothing changed, or while a merge/rebase is in
 * progress. Uses `--no-verify` so a slow pre-commit hook can't stall the agent.
 * Config: `commitOnStop: { messagePrefix?='session checkpoint', includeUntracked?=false,
 *   author?: {name, email} }`.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { logEvent, runCommand, runHook, shellQuote } from './_lib.mjs';

await runHook('commit-on-stop', async (ctx) => {
  const c = ctx.cfg.commitOnStop ?? {};
  if (c.enabled === false) return;
  const cwd = ctx.projectDir;
  const top = await runCommand('git rev-parse --show-toplevel', { cwd, timeoutSec: 15 });
  if (top.exitCode !== 0) return;
  const gitDir = path.join(top.output.trim(), '.git');
  if (['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD'].some((f) => existsSync(path.join(gitDir, f)))) return;
  const a = c.author ?? { name: 'harness-forge', email: 'harness@localhost' };
  const msg = `${c.messagePrefix ?? 'session checkpoint'}: ${new Date().toISOString()}${ctx.input.session_id ? ` (session ${String(ctx.input.session_id).slice(0, 8)})` : ''}`;
  const add = c.includeUntracked ? 'git add -A' : 'git add -u';
  const r = await runCommand(`${add} && (git diff --cached --quiet || git -c user.name=${shellQuote(a.name)} -c user.email=${shellQuote(a.email)} commit -q --no-verify -m ${shellQuote(msg)})`, { cwd, timeoutSec: 60 });
  logEvent(ctx, { commit: r.exitCode === 0 ? 'ok' : 'failed', output: r.output.slice(0, 300) });
  return { suppressOutput: true };
});
