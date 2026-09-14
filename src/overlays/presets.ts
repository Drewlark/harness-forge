/**
 * Overlay presets — OverlaySpec factories for the assembly recipes in research/02 §6.5.
 *
 *  overnightBuilder      Ralph+ (recipe 1): fresh `claude -p` per plan item via harness/ralph.sh,
 *                        in-session stop gate + auto-continue + loop detection, protected tests,
 *                        commit per iteration, budget caps, skeptical reviewer subagent, notifications.
 *  goalRun               In-session goal run (recipe 2): Codex-style continuation Stop hook that only
 *                        ends when harness-run verifiers pass (or an honest impossible/blocked exit),
 *                        bounded continuations, stall guard, loop detection, commit-on-stop.
 *  safeAutonomousCoding  Interactive/assisted autonomy with guardrails first: protected tests, deny
 *                        rules for destructive/exfiltrating commands, lint-on-edit, stop gate, kill
 *                        switch + steering — no outer loop, no bypassPermissions.
 *  researchReadOnly      Investigation without mutation: `dontAsk` permission mode with read tools
 *                        allowed, every write denied except the report file (checked by a stop gate),
 *                        loop detection and a budget.
 *
 * Every default cites its source; every field can be overridden by spreading the result.
 */
import { EVALUATOR_SKEPTICISM } from '../prompts/library.ts';
import type { OverlayNotify, OverlaySpec, OverlaySubagent, OverlayVerifier, PostEditCheckSpec } from './spec.ts';

/** Default protected globs: tests and graders (Anthropic: "unacceptable to remove or edit tests"). */
export const DEFAULT_PROTECTED = [
  'tests/**',
  'test/**',
  '**/__tests__/**',
  '**/*.test.*',
  '**/*.spec.*',
  '**/test_*.py',
  '**/*_test.go',
  // the harness itself: an agent that can edit its hooks, settings or counters can switch the gates off
  '.claude/hooks/**',
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.claude/harness-state/**',
  '.codex/hooks/**',
  '.codex/hooks.json',
  '.codex/config.toml',
  '.codex/harness-state/**',
];

/** The goal status file is the agent's legitimate channel for impossible/blocked claims. */
export const DEFAULT_PROTECTED_ALLOW = ['.claude/harness-state/goal-status.json', '.codex/harness-state/goal-status.json'];

/** Commands that should never run unattended (research/07 §4.1 rule syntax; §4.4 dangerous commands). */
export const DESTRUCTIVE_DENY = ['Bash(git push *)', 'Bash(git push)', 'Bash(git reset --hard *)', 'Bash(git clean *)', 'Bash(rm -rf /*)', 'Bash(sudo *)', 'Bash(curl * | sh)', 'Bash(npm publish *)'];

export function reviewerSubagent(o: { verifiers?: OverlayVerifier[]; model?: string } = {}): OverlaySubagent {
  return {
    name: 'skeptical-reviewer',
    description: 'Independent reviewer. Use after completing a task to verify the most recent changes against the plan/spec before marking it done. Returns PASS or a list of concrete problems.',
    tools: ['Read', 'Grep', 'Glob', 'Bash'],
    disallowedTools: ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'],
    model: o.model,
    maxTurns: 30,
    prompt: [
      'You review work you did not write. Start your reply with exactly `PASS` or `FAIL` on the first line.',
      EVALUATOR_SKEPTICISM.text,
      `Inspect \`git diff HEAD~1\` (or the working tree diff) against the task description you were given.${o.verifiers?.length ? ` Run: ${o.verifiers.map((v) => `\`${v.command}\``).join(', ')}.` : ''}`,
      'Report each problem with file:line, what is wrong, and the evidence. Do not fix anything yourself.',
    ].join('\n\n'),
  };
}

export interface PresetCommon {
  name?: string;
  objective?: string;
  verifiers: OverlayVerifier[];
  protectedPaths?: string[];
  notify?: OverlayNotify;
  model?: string;
}

/**
 * Overnight builder (Ralph+). Rationale: research/02 §P1 (fresh context per item beats one long
 * context), §P3 (deterministic gates), §P14 (commit per unit), §P15 (budget + kill switch), §6.4
 * defaults (iteration timeout 45 min here vs 15 min in ralph-claude-code: coding items with full test
 * runs routinely exceed 15), §P7 (separate skeptical reviewer).
 */
export function overnightBuilder(o: PresetCommon & { planFile?: string; maxIterations?: number; maxTotalUsd?: number; maxHours?: number; postEditChecks?: PostEditCheckSpec[] }): OverlaySpec {
  return {
    name: o.name ?? 'overnight-builder',
    objective: o.objective,
    verifiers: o.verifiers,
    protectedPaths: { patterns: o.protectedPaths ?? DEFAULT_PROTECTED, allow: DEFAULT_PROTECTED_ALLOW, reason: 'tests and harness files are the grader' },
    autonomy: {
      stopGate: true,
      maxStopBlocks: 8, // Claude Code's own consecutive-block cap
      autoContinue: { maxNudges: 5 },
      loopDetect: { repeatWarn: 3, repeatBlock: 5, errorWarn: 3 },
      budget: { maxWallClockMin: 60, maxToolCalls: 400 }, // per iteration (each claude -p is a new session)
      killSwitch: true,
      steer: true,
      commitOnStop: false, // ralph.sh commits per iteration with a verified/wip label
      postEditChecks: o.postEditChecks,
    },
    permissions: { defaultMode: 'acceptEdits', allow: ['Bash(git add *)', 'Bash(git commit *)', 'Bash(git status *)', 'Bash(git diff *)', 'Bash(git log *)', ...o.verifiers.map((v) => `Bash(${v.command})`)], deny: DESTRUCTIVE_DENY },
    subagents: [reviewerSubagent({ verifiers: o.verifiers })],
    notify: o.notify,
    ralph: { planFile: o.planFile ?? 'IMPLEMENTATION_PLAN.md', maxIterations: o.maxIterations ?? 50, maxTotalUsd: o.maxTotalUsd ?? 50, maxHours: o.maxHours ?? 8, maxBudgetUsdPerIteration: 5, iterationTimeoutMin: 45, maxConsecutiveFailures: 5, model: o.model, commit: true, verify: true },
  };
}

/**
 * In-session goal run. Rationale: research/02 §P5 (Codex continuation + completion audit wording;
 * `/goal` stall guard), §P4 (Stop hook contract, raise the block cap for long continuations), §P8
 * (harness-verified completion, never self-graded), ImpossibleBench (honest impossible exit).
 */
export function goalRun(o: PresetCommon & { objective: string; maxContinuations?: number; promise?: string }): OverlaySpec {
  return {
    name: o.name ?? 'goal-run',
    objective: o.objective,
    verifiers: o.verifiers,
    protectedPaths: { patterns: o.protectedPaths ?? DEFAULT_PROTECTED, allow: DEFAULT_PROTECTED_ALLOW, reason: 'verification must stay independent of the agent' },
    autonomy: {
      goal: { objective: o.objective, promise: o.promise ?? 'COMPLETE', maxContinuations: o.maxContinuations ?? 30, maxIdleContinuations: 3, blockedRepeats: 3, allowImpossible: true },
      autoContinue: { maxNudges: 3 },
      loopDetect: true,
      budget: { maxWallClockMin: 240 },
      killSwitch: true,
      steer: true,
      commitOnStop: true, // CwC commit-on-stop: durable checkpoints between continuations
    },
    permissions: { defaultMode: 'acceptEdits', deny: DESTRUCTIVE_DENY },
    notify: o.notify,
  };
}

/**
 * Safe autonomous coding. Rationale: research/07 §6.2 (deterministic integrity guards first),
 * §4.1 (deny rules; "not a boundary" — pair with sandboxing), research/01 (lint-on-edit feedback),
 * research/02 §P13.6 (operator steer + kill switch). Keeps a human-compatible permission mode.
 */
export function safeAutonomousCoding(o: PresetCommon & { postEditChecks?: PostEditCheckSpec[]; extraDeny?: string[] }): OverlaySpec {
  return {
    name: o.name ?? 'safe-autonomous-coding',
    objective: o.objective,
    verifiers: o.verifiers,
    protectedPaths: { patterns: o.protectedPaths ?? DEFAULT_PROTECTED, allow: DEFAULT_PROTECTED_ALLOW, reason: 'integrity policy' },
    autonomy: {
      stopGate: true,
      maxStopBlocks: 5,
      autoContinue: false,
      loopDetect: true,
      killSwitch: { halt: true },
      steer: true,
      postEditChecks: o.postEditChecks,
    },
    permissions: {
      defaultMode: 'acceptEdits',
      deny: [...DESTRUCTIVE_DENY, 'Read(./.env)', 'Read(./.env.*)', 'Read(~/.ssh/**)', 'Read(~/.aws/**)', ...(o.extraDeny ?? [])],
      ask: ['Bash(git commit *)', 'WebFetch'],
    },
    subagents: [reviewerSubagent({ verifiers: o.verifiers })],
    notify: o.notify,
  };
}

/**
 * Read-only research. Rationale: research/07 §4.1 (`dontAsk` = deny whatever would prompt; Edit rules cover all write tools),
 * research/02 §P12 (loops still happen without writes — repeated searches), §P15 (budget).
 * The report file is the only writable path.
 */
export function researchReadOnly(o: { name?: string; question: string; reportFile?: string; notify?: OverlayNotify; maxMinutes?: number }): OverlaySpec {
  const report = o.reportFile ?? 'RESEARCH.md';
  return {
    name: o.name ?? 'research-read-only',
    objective: `Answer with evidence and write the findings to ${report}: ${o.question}`,
    instructions: `This is a read-only investigation. Do not modify any file except ${report}. Cite file paths, line numbers, command output or URLs for every claim; mark anything unverified as such.`,
    verifiers: [{ name: 'report-exists', command: `test -s ${report}` }],
    protectedPaths: { patterns: ['**'], allow: [report], reason: 'read-only research session' },
    autonomy: { stopGate: true, maxStopBlocks: 3, autoContinue: { maxNudges: 3, requireEvidence: true }, loopDetect: { repeatWarn: 3, repeatBlock: 6 }, budget: { maxWallClockMin: o.maxMinutes ?? 90, maxToolCalls: 300 }, killSwitch: true, steer: true },
    // dontAsk: anything that would prompt is denied (the CI mode) — plan mode would also block the report write.
    permissions: { defaultMode: 'dontAsk', allow: ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch', `Edit(./${report})`, `Write(./${report})`], deny: ['Bash(git commit *)', 'Bash(git push *)', 'Bash(rm *)', 'NotebookEdit'] },
    notify: o.notify,
  };
}

export const PRESETS = { overnightBuilder, goalRun, safeAutonomousCoding, researchReadOnly } as const;
