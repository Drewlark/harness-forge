#!/usr/bin/env node
/**
 * harness-forge protect-paths — PreToolUse policy hook: deny writes to tests, graders and harness files.
 *
 * Overlay twin of src/autonomy/integrity.ts protectedPaths. Structural defense against reward
 * hacking (research/07 §6.2; Anthropic long-running harness: "unacceptable to remove or edit tests"):
 * prompts alone have a small effect (METR), so the harness refuses the write.
 *
 * Targets: Write/Edit/MultiEdit (`file_path`), NotebookEdit (`notebook_path`), Codex `apply_patch`
 * patch headers, and Bash write targets from the shellWriteTargets heuristic (redirections, tee,
 * sed -i, rm/unlink/truncate, mv/cp, git checkout/restore). Heuristic only — pair with Claude Code
 * `permissions.deny` Edit(...) rules and an OS sandbox for enforcement.
 *
 * Output: `hookSpecificOutput.permissionDecision = "deny"` with an actionable reason. Fails CLOSED
 * (exit 2) if the hook itself crashes.
 *
 * Config: `protectedPaths: { patterns: string[] (globs relative to the project root), allow?: string[],
 *   reason?, shell?=true }`. Env: HFORGE_PROTECTED="tests/**,**\/*.test.ts".
 */
import { globToRegExp, logEvent, relPath, runHook, writeTargets } from './_lib.mjs';

await runHook(
  'protect-paths',
  async (ctx) => {
    const pp = ctx.cfg.protectedPaths ?? {};
    const globs = Array.isArray(pp) ? pp : pp.patterns ?? [];
    if (!globs.length) return;
    // project-relative globs match paths inside the project; absolute globs ("/etc/**") match absolute paths
    const relPatterns = globs.filter((g) => !g.startsWith('/')).map(globToRegExp);
    const absPatterns = globs.filter((g) => g.startsWith('/')).map(globToRegExp);
    const allow = (pp.allow ?? []).map(globToRegExp);
    const targets = writeTargets(ctx.input.tool_name, ctx.input.tool_input, { shell: pp.shell ?? true }).filter((t) => !/^\/dev\//.test(t));
    const isProtected = (t) => {
      const { abs, rawAbs, rel, inside } = relPath(ctx, t);
      const [candidates, patterns] = inside ? [[rel, t.replace(/^\.\//, '')], relPatterns] : [[rawAbs, abs], absPatterns];
      return candidates.some((c) => patterns.some((r) => r.test(c))) && !candidates.some((c) => allow.some((r) => r.test(c)));
    };
    const hit = targets.find(isProtected);
    if (!hit) return;
    logEvent(ctx, { decision: 'deny', tool: ctx.input.tool_name, target: hit });
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: `${hit} is protected (${pp.reason ?? 'integrity policy'}). Change the implementation, not the checks.`,
      },
    };
  },
  { failClosed: true },
);
