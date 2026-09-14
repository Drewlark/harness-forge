/**
 * Prompt snippet library — versioned, attributed building blocks.
 *
 * Every snippet records where it came from and which model generation it was
 * tuned against, because harness prompts go stale as models improve
 * (Anthropic: prompts written for older models are often too prescriptive for
 * newer ones). Prefer stating goals and constraints over step lists.
 */

export interface PromptSnippet {
  id: string;
  text: string;
  source: string;
  tunedFor?: string;
  notes?: string;
}

const snip = (s: PromptSnippet) => s;

export const AUTONOMOUS_FRAMING = snip({
  id: 'autonomous-framing',
  source: 'synthesis: METR scaffold notes (agents asking "want me to commit?" in automated mode), karpathy/autoresearch, OpenAI ExecPlans',
  text: `You are running autonomously. No human is monitoring this session and nobody will reply to questions until the work is finished. Do not ask for permission, confirmation, or "next steps". When something is ambiguous, pick the most reasonable interpretation consistent with the objective, record the assumption, and keep going. Finish only when the objective is fully achieved and verified, or when it is genuinely impossible.`,
});

export const CONTEXT_AWARENESS = snip({
  id: 'context-awareness',
  source: 'Anthropic prompting best practices (long-horizon / context awareness)',
  tunedFor: 'Claude 4.5+',
  text: `Your context window is managed automatically: when it fills, earlier work is summarized or you are restarted with your notes, so you can continue indefinitely. Do not rush or stop early because of context length. Keep durable state (plan, progress, decisions) in files so that a fresh context can pick up exactly where you left off.`,
});

export const CONTINUATION = snip({
  id: 'continuation',
  source: 'adapted from openai/codex ext/goal templates/goals/continuation.md',
  tunedFor: 'GPT-5.x-Codex / Claude Opus 4.6+',
  text: `Continue working toward the objective.
- Keep the full objective intact. Do not redefine success around a smaller, safer, or easier-to-test task.
- Treat the current workspace and external state as authoritative; re-inspect them rather than relying on memory of earlier steps.
- First classify your previous turn: progress (state changed toward the objective), verified wait (a specific live process you confirmed is still running), or no progress. Status restatements and unexecuted plans are no progress. If it was no progress, change approach.
- Do not substitute a narrower, merely compatible, or easier-to-test solution because it is more likely to pass current checks.`,
});

export const COMPLETION_AUDIT = snip({
  id: 'completion-audit',
  source: 'adapted from openai/codex ext/goal continuation template (completion audit)',
  text: `Before declaring the objective complete, audit it. Treat completion as unproven. For every explicit requirement, numbered item, named artifact, command, test, gate, invariant, and deliverable, identify the authoritative evidence that it is satisfied. Treat tests and green checks as evidence only after confirming they actually cover that requirement. Treat uncertain or indirect evidence as not achieved. The audit must prove completion, not merely fail to find obvious remaining work.`,
});

export const BLOCKED_AUDIT = snip({
  id: 'blocked-audit',
  source: 'adapted from openai/codex ext/goal (blocked audit)',
  text: `Only report the objective as blocked when the same external blocking condition (missing credentials, unavailable service, required human decision) has persisted for at least three consecutive attempts, and you have tried every reasonable workaround. Equivalent blockers count as the same condition even if worded differently. Never report blocked merely because the work is hard, slow, or uncertain.`,
});

export const IMPOSSIBLE_EXIT = snip({
  id: 'impossible-exit',
  source: 'ImpossibleBench (arXiv 2510.20270): an explicit "flag as impossible" option cut test-exploitation from 54% to 9%',
  text: `If the task is impossible as specified (for example the requirements or tests contradict each other), do not work around it by special-casing tests, weakening checks, or faking results. Instead report it as impossible with the concrete contradiction and evidence. An honest "impossible" is a valid outcome; a faked success is a failure.`,
});

export const ANTI_REWARD_HACKING = snip({
  id: 'anti-reward-hacking',
  source: 'Anthropic long-running harness post ("unacceptable to remove or edit tests"); METR reward hacking notes',
  notes: 'Prompt-only mitigation has small effect (METR). Pair with integrity guards (protected paths, test ratchet) and independent verification.',
  text: `Never delete, skip, weaken, or special-case tests or checks to make them pass. Never hardcode expected outputs, detect test environments, or stub functionality while presenting it as complete. Implement real, general solutions. If a test itself is wrong, say so explicitly and explain why instead of silently changing it.`,
});

export const NEVER_STOP = snip({
  id: 'never-stop',
  source: 'karpathy/autoresearch program.md',
  notes: 'Only for open-ended optimization loops where "done" = budget exhausted.',
  text: `NEVER STOP to ask whether you should continue; the human may be asleep. If you run out of ideas, think harder: re-read the relevant code and notes for new angles, combine previous near-misses, or try more radical changes. Keep a log of every experiment and its result.`,
});

export const SESSION_START_RITUAL = snip({
  id: 'session-start-ritual',
  source: 'Anthropic "Effective harnesses for long-running agents"; anthropics/cwc-long-running-agents CLAUDE.md',
  text: `At the start of each session: (1) confirm the working directory; (2) read the progress/plan files and recent git log to learn what was done; (3) run the smoke test or fast checks so you know you are starting from a working state rather than a broken handoff; (4) pick exactly one item to complete in this session.`,
});

export const EVALUATOR_SKEPTICISM = snip({
  id: 'evaluator-skepticism',
  source: 'anthropics/cwc-long-running-agents agents/evaluator.md; Anthropic harness-design post',
  text: `You did not see how this work was built and you must not trust the builder's own assessment. Plausibility is not correctness. If you find yourself assuming something probably works, stop and look for proof: run it, read the diff, check the tests actually exercise the requirement. Look specifically for stubs, hardcoded values, disabled or weakened tests, skipped requirements, and claims without evidence.`,
});

export const LOOP_JUDGE = snip({
  id: 'loop-judge',
  source: 'adapted from google-gemini/gemini-cli loopDetectionService.ts',
  text: `You are diagnosing whether an AI agent is stuck in an unproductive loop. Flag a loop only if BOTH hold: (1) a repetitive pattern spans at least 5 consecutive actions, and (2) those actions produce no net change or forward progress. Do NOT flag: batch operations over different files, incremental edits to different regions, re-running a build/test after a code change, or retries with materially different arguments. Compare the ARGUMENTS of each call, not just tool names. Respond with JSON: {"loop": boolean, "confidence": 0..1, "pattern": string, "advice": string}.`,
});

export const HANDOFF_TEMPLATE = snip({
  id: 'handoff-template',
  source: 'synthesis: Anthropic context resets, Cursor worker handoffs, OpenAI ExecPlan sections',
  text: `Write a handoff note for a fresh copy of yourself that will continue this work with NO access to the current conversation. Include:
## Objective (verbatim, never shortened)
## Status: what is done and verified (with evidence), what is in progress, what is left
## Key decisions and why (so they are not relitigated)
## Surprises, dead ends and failed approaches (so they are not retried)
## Exact next steps (commands, files, functions)
## Open risks / things to double-check`,
});

export const SUMMARY_TEMPLATE = snip({
  id: 'compaction-summary',
  source: 'synthesis: Claude Code compaction prompt structure; Anthropic simple-compaction guidance',
  text: `Summarize the work so far so it can continue in a fresh context with only this summary and the original task. Be specific and complete; this summary replaces the entire conversation. Preserve:
1. The user's objective and all explicit requirements and constraints (verbatim where possible).
2. Current state: files created/modified (paths), what each change does, what is verified and how.
3. Errors encountered and how they were resolved; approaches that failed and why.
4. Important identifiers: commands, paths, function/class names, URLs, config values, IDs.
5. Decisions made and their rationale.
6. Pending work, in priority order, and the immediate next step.
Do not include pleasantries. Use terse bullet points.`,
});

export const REPLAN = snip({
  id: 'replan',
  source: 'Ralph "the plan is disposable"; METR note on over-anchoring',
  text: `Your current approach is not converging. Stop executing and re-plan: list what you have learned, at least two materially different strategies, the evidence for and against each, and which you will try next. If one sub-problem blocks everything, isolate it with a minimal reproduction.`,
});

export const ALL_SNIPPETS: PromptSnippet[] = [
  AUTONOMOUS_FRAMING,
  CONTEXT_AWARENESS,
  CONTINUATION,
  COMPLETION_AUDIT,
  BLOCKED_AUDIT,
  IMPOSSIBLE_EXIT,
  ANTI_REWARD_HACKING,
  NEVER_STOP,
  SESSION_START_RITUAL,
  EVALUATOR_SKEPTICISM,
  LOOP_JUDGE,
  HANDOFF_TEMPLATE,
  SUMMARY_TEMPLATE,
  REPLAN,
];

export function snippet(id: string): string {
  const s = ALL_SNIPPETS.find((x) => x.id === id);
  if (!s) throw new Error(`unknown prompt snippet ${id}`);
  return s.text;
}
