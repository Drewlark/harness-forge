#!/usr/bin/env node
/**
 * harness-forge post-edit-check — PostToolUse (Write|Edit|MultiEdit) lint-on-edit feedback.
 *
 * SWE-agent's linter-gated editor showed that immediate syntax/lint feedback after each edit
 * prevents error cascades; Claude Code's LSP `<new-diagnostics>` reminder and OpenAI's "lint error
 * messages inject remediation instructions" (research/01 §2.1–2.2) are the production versions.
 * After an edit, runs every configured check whose glob matches the edited file; failures come
 * back as `additionalContext` (or `decision:"block"` when `block: true`) with a truncated tail.
 *
 * `{file}` in a command is replaced by the shell-quoted project-relative path; `{abs}` by the
 * absolute path. Files outside the project are ignored.
 * Config: `postEditCheck: { checks: [{ name, glob, command, timeoutSec?=60 }], maxChars?=3000, block?=false }`.
 * Env: HFORGE_POST_EDIT_CMD="npx eslint {file}".
 */
import { globToRegExp, logEvent, relPath, runCommand, runHook, shellQuote, truncateMiddle, writeTargets } from './_lib.mjs';

await runHook(
  'post-edit-check',
  async (ctx) => {
    const pe = ctx.cfg.postEditCheck ?? {};
    const checks = pe.checks ?? [];
    if (!checks.length) return;
    if (ctx.event === 'PostToolUseFailure') return;
    const files = writeTargets(ctx.input.tool_name, ctx.input.tool_input, { shell: false });
    const problems = [];
    for (const f of files) {
      const { abs, rel, inside } = relPath(ctx, f);
      if (!inside) continue;
      for (const c of checks) {
        if (c.glob && !globToRegExp(c.glob).test(rel)) continue;
        const cmd = c.command.replaceAll('{file}', shellQuote(rel)).replaceAll('{abs}', shellQuote(abs));
        const r = await runCommand(cmd, { cwd: ctx.projectDir, timeoutSec: c.timeoutSec ?? 60 });
        if (r.exitCode !== 0 || r.timedOut) problems.push(`### ${c.name ?? 'check'}: ${rel}\n\`${cmd}\` exited ${r.exitCode}${r.timedOut ? ' (timed out)' : ''}\n${truncateMiddle(r.output, pe.maxChars ?? 3000, 'of output omitted')}`);
      }
    }
    if (!problems.length) return;
    logEvent(ctx, { problems: problems.length, files });
    const text = `Automatic checks reported problems after your edit:\n\n${problems.join('\n\n')}\n\nFix these before moving on (do not silence the checker).`;
    if (pe.block) return { decision: 'block', reason: text };
    return { hookSpecificOutput: { hookEventName: ctx.event || 'PostToolUse', additionalContext: text } };
  },
  { defaultEvent: 'PostToolUse' },
);
