# Component catalog

_Generated from the registry (`node scripts/gen-docs.ts`). Use a component in a spec as `{ "use": "<name>", "with": { ...options } }`._

| Component | Category | Overhead | Summary |
|---|---|---|---|
| `autonomy/ask-human` | autonomy | low | ask_human tool answered by a real human channel (with timeout), else an oracle model with project context, else "decide yourself"; answers logged to a decisions file. |
| `autonomy/auto-continue` | autonomy | none | Tells the agent no human is present; blocks stops that ask questions / seek permission / hand work back, and hedged unverified completions. |
| `autonomy/budget` | autonomy | none | Hard/soft limits on cost, tokens, turns, tool calls, wall clock; states them to the agent up front with advice on batching, warns at 50/80%, one wrap-up turn, then stops with budget_exceeded. Shareable pool across subagents/episodes. |
| `autonomy/git-checkpoints` | autonomy | low | Git commits as checkpoints (on stop, after N file changes, per turn, before context resets). |
| `autonomy/goal` | autonomy | low | In-session goal tracking: the agent must call update_goal; completion is verified by the harness and audited once before it is accepted; blocked/impossible are explicit, validated exits; stopping early gets a Codex-style continuation + completion audit. |
| `autonomy/loop-judge` | autonomy | low | Periodic cheap-model judge for semantic loops that exact matching misses; advises, then forces a context reset on repeat confirmation. |
| `autonomy/notify` | autonomy | none | Notifications on completion / needs_human / errors via console, macOS, webhook (Slack-compatible), ntfy, or file. |
| `autonomy/operator-controls` | autonomy | none | Kill switch file (AGENT_STOP) that blocks all tool calls and stops the run + STEER.md operator steering injected at the next turn. |
| `autonomy/protected-paths` | autonomy | none | Policy-tier deny of writes (file tools + parsed shell write targets) to tests, graders, CI config, harness files. |
| `autonomy/stop-gate` | autonomy | moderate | Refuses to let the agent finish until verifiers pass (tests, builds, file checks, judges); feeds back failures; capped by maxBlocks → status "unverified". |
| `autonomy/stuck-detector` | autonomy | none | Detects repeated calls, error loops/streaks, edit oscillation, no progress, stop churn; escalates nudge → replan → context reset → (stronger model) → stop. |
| `context/artifact-tracker` | context | none | Deterministic record of files changed/read and commands run, injected into summaries and handoffs. |
| `context/awareness` | context | none | System note that context is managed automatically so the model does not wrap up early. |
| `guardrails/action-monitor` | guardrails | moderate | Trusted monitoring: a (cheaper) model scores risky actions reasoning-blind (task + action only) within an audit budget, and denies or flags suspicious ones. |
| `guardrails/claude-hooks` | guardrails | low | Runs hooks written for Claude Code (settings.json "hooks" block: PreToolUse/PostToolUse/Stop/UserPromptSubmit/SessionStart/…, JSON stdin, exit 2 = block) inside harness-forge sessions. |
| `guardrails/dangerous-commands` | guardrails | none | Deterministic shell analysis (compound commands, $(), bash -c, xargs, find -exec, wrappers) against the auto-mode hard-deny catalog: curl\|sh, force push, reset --hard, critical-path rm, metadata endpoints, reverse shells, --no-verify, credential printing; unparseable → ask. |
| `guardrails/permission-rules` | guardrails | none | Claude-Code-compatible allow/ask/deny/forbid rules (Bash(npm test *), Edit(src/**), Read(~/.ssh/**), WebFetch(domain:x), mcp__server__*), shell-aware (allow must cover every subcommand; deny matches any), with embedded rule tests validated at load. |
| `guardrails/rule-of-two` | guardrails | none | Tracks [A] untrusted input, [B] sensitive access, [C] external effects per session; denies (or asks) calls that would combine all three, and spotlights untrusted tool output as data, not instructions. |
| `guardrails/secrets` | guardrails | none | Redacts secrets (API keys, tokens, private keys, JWTs, env-var values) from tool results and model output before they enter the transcript or logs. |
| `integrations/instructions` | integrations | low | Hierarchical AGENTS.md / CLAUDE.md / GEMINI.md loading (root-first, byte budget, @imports) plus path-scoped rules injected when matching files are first read. |
| `integrations/mcp` | integrations | moderate | Connects MCP servers (stdio or streamable HTTP; 2025-06-18 → 2026-07-28 protocol) before the session starts and exposes their tools with allow/deny filters; untrusted servers get cautious annotations, and tools that change after list_changed are blocked. |
| `integrations/memory` | integrations | low | File-based long-term memory: MEMORY.md index in the prompt + typed topic files, with a memory tool (or Anthropic memory_20250818 command set) jailed to the memory dir. |
| `integrations/skills` | integrations | low | Agent Skills (SKILL.md) with progressive disclosure: budgeted name/description listing in the prompt, `skill` tool loads bodies and bundled files on demand. |
| `orchestration/subagents` | orchestration | high | Gives the agent a `task` tool to delegate to subagents with fresh contexts (read-only explorers, a skeptical reviewer, or isolated worktree workers); condensed results, shared budget, depth/concurrency limits. |
| `providers/resilience` | providers | none | Generous exponential-backoff retries for 429/529/5xx/network errors and a hard per-call timeout. |
| `telemetry/console` | telemetry | none | Live compact console rendering of turns, tool calls, hook decisions, compactions, budget and final summary (cost, tokens, cache hit rate). |
| `telemetry/otel` | telemetry | none | OpenTelemetry GenAI spans (invoke_agent → chat → execute_tool) exported over OTLP/HTTP JSON in the background; never blocks or breaks the run. |
| `telemetry/run-report` | telemetry | none | Writes a Markdown run report (status, cost, cache hit rate, timeline of compactions/verifier failures/stuck recoveries/denials, tool usage, attention-needed list) when the root session ends. |
| `tools/planning` | tools | low | todo_write tool with periodic recitation of the plan (attention anchor), optionally persisted to a file. |

## autonomy

### `autonomy/ask-human`

ask_human tool answered by a real human channel (with timeout), else an oracle model with project context, else "decide yourself"; answers logged to a decisions file.

- **Use when:** Tasks with genuine ambiguity where a delegate with the spec can answer (replaces human nudges).
- **Avoid when:** Fully specified tasks (it invites unnecessary questions).
- **Evidence:** Claude Agent SDK routes AskUserQuestion to canUseTool; 12-factor agents #7 (contact humans with tool calls).
- **Overhead:** low
- **Options:**
  - `oracle`: default true (uses utility model)
  - `decisionsFile`: default DECISIONS.md
  - `contextFiles`: files given to the oracle

### `autonomy/auto-continue`

Tells the agent no human is present; blocks stops that ask questions / seek permission / hand work back, and hedged unverified completions.

- **Use when:** Autonomous runs, especially with models that tend to ask "want me to…?".
- **Evidence:** METR: GPT-5/Codex asked "If you want, I can also commit these changes" in fully automated runs; karpathy autoresearch NEVER STOP clause.
- **Overhead:** none
- **Options:**
  - `maxNudges`: default 5
  - `decisionsFile`: default DECISIONS.md
  - `requireEvidence`: default true

### `autonomy/budget`

Hard/soft limits on cost, tokens, turns, tool calls, wall clock; states them to the agent up front with advice on batching, warns at 50/80%, one wrap-up turn, then stops with budget_exceeded. Shareable pool across subagents/episodes.

- **Use when:** Always for unattended runs (spec.limits adds it automatically).
- **Evidence:** Runaway multi-agent loops ($47k incident); Codex budget wrap-up template; ralph-orchestrator defaults.
- **Overhead:** none
- **Options:**
  - `maxCostUsd`
  - `maxTokens`
  - `maxTurns`
  - `maxToolCalls`
  - `maxWallClockMs`
  - `announce`: default true: state the limits in the system prompt

### `autonomy/git-checkpoints`

Git commits as checkpoints (on stop, after N file changes, per turn, before context resets).

- **Use when:** Any file-mutating autonomous run in a git repo (or with init:true).
- **Evidence:** Ralph/Anthropic commit per verified unit; Claude Code checkpoints miss bash-made changes.
- **Overhead:** low
- **Options:**
  - `on`: ['stop'|'files-changed'|'turn'|'compact']
  - `everyNChanges`: default 5
  - `init`: default false
  - `branch`: optional checkpoint branch

### `autonomy/goal`

In-session goal tracking: the agent must call update_goal; completion is verified by the harness and audited once before it is accepted; blocked/impossible are explicit, validated exits; stopping early gets a Codex-style continuation + completion audit.

- **Use when:** Any autonomous run with a checkable objective where you want the agent to keep going without human nudges.
- **Avoid when:** Interactive chat or tasks with no definable end state.
- **Evidence:** Codex /goal continuation template; ImpossibleBench (explicit impossible exit cut test tampering 54%→9%); Claude Code /goal.
- **Overhead:** low
- **Options:**
  - `objective`: defaults to the task prompt
  - `verifiers`: verifier names (default: all spec verifiers)
  - `maxContinuations`: default 30
  - `allowImpossible`: default true
  - `blockedRepeats`: default 3
  - `auditBeforeAccept`: default true: the first passing completion claim gets a requirement-by-requirement audit

### `autonomy/loop-judge`

Periodic cheap-model judge for semantic loops that exact matching misses; advises, then forces a context reset on repeat confirmation.

- **Use when:** Long runs (>30 turns) on open-ended tasks.
- **Avoid when:** Short tasks; tight budgets.
- **Evidence:** Gemini CLI loopDetectionService (after 30 turns, window 20, confidence ≥0.9).
- **Overhead:** low
- **Options:**
  - `afterTurns`: default 30
  - `threshold`: default 0.9

### `autonomy/notify`

Notifications on completion / needs_human / errors via console, macOS, webhook (Slack-compatible), ntfy, or file.

- **Use when:** Overnight runs where someone should find out what happened (and only be woken for needs_human).
- **Overhead:** none
- **Options:**
  - `channels`: list of 'console' | 'macos' | {webhook:url} | {ntfy:url} | {file:path}
  - `minLevel`: default 'done'

### `autonomy/operator-controls`

Kill switch file (AGENT_STOP) that blocks all tool calls and stops the run + STEER.md operator steering injected at the next turn.

- **Use when:** Every long unattended run — cheap out-of-band control without killing the process.
- **Evidence:** anthropics/cwc-long-running-agents kill-switch.sh and steer.sh.
- **Overhead:** none
- **Options:**
  - `killFile`: default AGENT_STOP
  - `steerFile`: default STEER.md

### `autonomy/protected-paths`

Policy-tier deny of writes (file tools + parsed shell write targets) to tests, graders, CI config, harness files.

- **Use when:** Coding tasks with existing tests you want preserved; any run where the agent could tamper with its own checks.
- **Avoid when:** The task legitimately requires editing those files (scope patterns narrowly).
- **Evidence:** ImpossibleBench: read-only tests remove modification-based cheating; METR: prompts alone have negligible effect.
- **Overhead:** none
- **Options:**
  - `patterns`: glob list, e.g. ["tests/**","**/*.test.ts"]
  - `shell`: default true

### `autonomy/stop-gate`

Refuses to let the agent finish until verifiers pass (tests, builds, file checks, judges); feeds back failures; capped by maxBlocks → status "unverified".

- **Use when:** Whenever "done" is checkable. Lighter than autonomy/goal (no tool, no audit prompt).
- **Avoid when:** Verifiers are slow relative to turn time and the agent stops often (use goal + verification on update_goal instead).
- **Evidence:** Claude Code Stop hooks (block cap 8); LangChain PreCompletionChecklist part of +13.7pp Terminal-Bench gains; MAST: objective verification +15.6%.
- **Overhead:** moderate
- **Options:**
  - `verifiers`: verifier names (default: all)
  - `maxBlocks`: default 8
  - `onExhausted`: 'unverified' | 'allow'

### `autonomy/stuck-detector`

Detects repeated calls, error loops/streaks, edit oscillation, no progress, stop churn; escalates nudge → replan → context reset → (stronger model) → stop.

- **Use when:** Every unattended run.
- **Evidence:** Thresholds from opencode (3), OpenHands (4/3/6), Gemini CLI (5); none of ADK/Mastra/LibreChat ship stuck detection.
- **Overhead:** none
- **Options:**
  - `ladder`: 'default' | 'patient' | 'strict'
  - `repeatThreshold`: default 3
  - `noProgressTurns`: default 25
  - `escalateModel`: model id to switch to before stopping

## context

### `context/artifact-tracker`

Deterministic record of files changed/read and commands run, injected into summaries and handoffs.

- **Use when:** Always with summarize/handoff/escalating context strategies.
- **Evidence:** Factory compaction probes: all LLM summarizers scored 2.2–2.5/5 on artifact trail.
- **Overhead:** none

### `context/awareness`

System note that context is managed automatically so the model does not wrap up early.

- **Use when:** Long runs with any context strategy; models showing "context anxiety".
- **Evidence:** Anthropic: Sonnet 4.5 context anxiety; context-awareness prompt in Claude prompting best practices.
- **Overhead:** none

## guardrails

### `guardrails/action-monitor`

Trusted monitoring: a (cheaper) model scores risky actions reasoning-blind (task + action only) within an audit budget, and denies or flags suspicious ones.

- **Use when:** High-stakes unattended runs where deterministic rules leave gray areas.
- **Avoid when:** As the only defense — monitors miss things (auto mode 17% FNR on real overeager actions).
- **Evidence:** AI control trusted monitoring 62% safety / 97% usefulness; Claude Code auto mode reasoning-blind classifier.
- **Overhead:** moderate
- **Options:**
  - `threshold`: 0..1 suspicion to act
  - `auditBudget`: max scored actions
  - `mode`: 'deny' | 'flag'

### `guardrails/claude-hooks`

Runs hooks written for Claude Code (settings.json "hooks" block: PreToolUse/PostToolUse/Stop/UserPromptSubmit/SessionStart/…, JSON stdin, exit 2 = block) inside harness-forge sessions.

- **Use when:** Reusing an existing Claude Code hook library (or overlay hook scripts) in a standalone harness.
- **Overhead:** low
- **Options:**
  - `settings`: path to settings.json or the object
  - `timeoutMs`: per hook

### `guardrails/dangerous-commands`

Deterministic shell analysis (compound commands, $(), bash -c, xargs, find -exec, wrappers) against the auto-mode hard-deny catalog: curl|sh, force push, reset --hard, critical-path rm, metadata endpoints, reverse shells, --no-verify, credential printing; unparseable → ask.

- **Use when:** Every harness with a bash tool that runs unattended.
- **Evidence:** Claude Code auto mode default block catalog; research/07 §4.4.
- **Overhead:** none
- **Options:**
  - `block`: labels to deny
  - `ask`: labels to ask
  - `unparseable`: 'ask' | 'deny' | 'allow'

### `guardrails/permission-rules`

Claude-Code-compatible allow/ask/deny/forbid rules (Bash(npm test *), Edit(src/**), Read(~/.ssh/**), WebFetch(domain:x), mcp__server__*), shell-aware (allow must cover every subcommand; deny matches any), with embedded rule tests validated at load.

- **Use when:** Any harness with shell/file/network tools where some actions must be denied or need approval.
- **Avoid when:** Treating rules as a security boundary — pair with an OS sandbox (rules match command text, not effects).
- **Evidence:** Claude Code permission semantics; Codex execpolicy match/not_match tests; research/07 §4.
- **Overhead:** none
- **Options:**
  - `allow`: rule list
  - `ask`: rule list
  - `deny`: rule list
  - `forbid`: rule list (never overridable)
  - `defaultDecision`: 'allow' | 'ask' | 'deny' (default 'ask')
  - `mode`: 'default' | 'acceptEdits' | 'plan' | 'dontAsk' | 'autonomous'

### `guardrails/rule-of-two`

Tracks [A] untrusted input, [B] sensitive access, [C] external effects per session; denies (or asks) calls that would combine all three, and spotlights untrusted tool output as data, not instructions.

- **Use when:** Agents that read web pages, issues, emails or third-party content AND have secrets or side-effect tools.
- **Avoid when:** Fully trusted inputs (it will block legitimate flows that combine the three legs).
- **Evidence:** Willison lethal trifecta; Meta Agents Rule of Two; adaptive attacks broke 12/12 detection defenses (arXiv 2510.09023).
- **Overhead:** none
- **Options:**
  - `sensitiveTools`
  - `sensitivePaths`
  - `untrustedTools`
  - `externalTools`
  - `onViolation`: 'deny' | 'ask'
  - `spotlight`: default true

### `guardrails/secrets`

Redacts secrets (API keys, tokens, private keys, JWTs, env-var values) from tool results and model output before they enter the transcript or logs.

- **Use when:** Agents that can read env files, configs, logs or CI output; any run whose journal is shared.
- **Evidence:** Auto mode blocks printing live credentials; LangChain PII middleware; research/07 §4.5.
- **Overhead:** none
- **Options:**
  - `scope`: ['tool.result','model.response']
  - `envVars`: names or map of env vars whose values are redacted

## integrations

### `integrations/instructions`

Hierarchical AGENTS.md / CLAUDE.md / GEMINI.md loading (root-first, byte budget, @imports) plus path-scoped rules injected when matching files are first read.

- **Use when:** Working in repositories that document conventions and commands for agents.
- **Avoid when:** Untrusted third-party repositories in autonomous runs (instruction files are attacker-controlled input) — set untrusted:true or omit.
- **Evidence:** OpenAI: ~100-line AGENTS.md as a map; Claude Code <200 lines guidance; instruction files as injection vector (research/07).
- **Overhead:** low
- **Options:**
  - `names`: default [AGENTS.md, CLAUDE.md, GEMINI.md]
  - `maxBytes`: default 32 KiB
  - `untrusted`: mark contents as untrusted

### `integrations/mcp`

Connects MCP servers (stdio or streamable HTTP; 2025-06-18 → 2026-07-28 protocol) before the session starts and exposes their tools with allow/deny filters; untrusted servers get cautious annotations, and tools that change after list_changed are blocked.

- **Use when:** The task needs capabilities that exist as MCP servers (issue trackers, databases, browsers, internal APIs).
- **Avoid when:** Large tool catalogs you do not need (definitions cost tokens on every call; filter with allow).
- **Evidence:** MCP tool poisoning / rug pulls (Invariant Labs); Playwright MCP alone ≈13.7K tokens of definitions (Zechner).
- **Overhead:** moderate
- **Options:**
  - `servers`: { name: {command,args,env} | {url,headers}, trusted?, allow?, deny? }

### `integrations/memory`

File-based long-term memory: MEMORY.md index in the prompt + typed topic files, with a memory tool (or Anthropic memory_20250818 command set) jailed to the memory dir.

- **Use when:** Agents that recur over sessions and should retain user preferences, feedback and project facts.
- **Avoid when:** One-off tasks; storing what the repo already records.
- **Evidence:** Claude Code auto-memory; Anthropic memory tool; ACE context-collapse warning (itemized updates, not monolithic rewrites).
- **Overhead:** low
- **Options:**
  - `dir`: default '.harness/memory'
  - `scope`: label
  - `commandSet`: 'neutral' | 'anthropic'
  - `readOnly`: default false

### `integrations/skills`

Agent Skills (SKILL.md) with progressive disclosure: budgeted name/description listing in the prompt, `skill` tool loads bodies and bundled files on demand.

- **Use when:** Reusable procedures or domain knowledge too long to put in the system prompt.
- **Evidence:** Agent Skills standard adopted by Claude Code, Codex, Gemini CLI, opencode, Cursor; listings budgeted at ~1% of context.
- **Overhead:** low
- **Options:**
  - `dirs`: skill directories (relative to workspace)
  - `budgetChars`: default 8000

## orchestration

### `orchestration/subagents`

Gives the agent a `task` tool to delegate to subagents with fresh contexts (read-only explorers, a skeptical reviewer, or isolated worktree workers); condensed results, shared budget, depth/concurrency limits.

- **Use when:** Wide read-only investigation (explorers), independent verification (reviewer), or separable changes in isolated worktrees (workers).
- **Avoid when:** Small tasks (a handful of tool calls) or tightly coupled writes — multi-agent hurts sequential work and multiplies tokens (~15× for research fan-out).
- **Evidence:** Anthropic multi-agent research +90.2% on breadth tasks; Cognition: writes stay single-threaded, clean-context reviewers find ~2 bugs/PR; arXiv 2512.08296: −39–70% on sequential planning.
- **Overhead:** high
- **Options:**
  - `preset`: 'readonly-explorers' | 'reviewer' | 'isolated-workers' (combine with a list)
  - `agents`: custom SubagentDefinition-like objects (system/description/readOnly/isolation/model)
  - `maxDepth`: default 2
  - `maxConcurrency`: default 8

## providers

### `providers/resilience`

Generous exponential-backoff retries for 429/529/5xx/network errors and a hard per-call timeout.

- **Use when:** Every long-running harness (overload/rate limits can last minutes).
- **Evidence:** CLAUDE_CODE_RETRY_WATCHDOG retries 429/529 indefinitely with ≤5 min backoff.
- **Overhead:** none
- **Options:**
  - `maxAttempts`: default 8
  - `callTimeoutMs`: default 15 min

## telemetry

### `telemetry/console`

Live compact console rendering of turns, tool calls, hook decisions, compactions, budget and final summary (cost, tokens, cache hit rate).

- **Use when:** Interactive runs and pilots (spec.telemetry.console enables it automatically).
- **Overhead:** none
- **Options:**
  - `verbose`: stream model text deltas

### `telemetry/otel`

OpenTelemetry GenAI spans (invoke_agent → chat → execute_tool) exported over OTLP/HTTP JSON in the background; never blocks or breaks the run.

- **Use when:** Fleet runs where traces go to Langfuse/Phoenix/Honeycomb/Datadog or any OTLP collector.
- **Evidence:** OTel GenAI semantic conventions (Development status — pinned attribute names); LibreChat #15740 shows why exporters must never break runs.
- **Overhead:** none
- **Options:**
  - `endpoint`: OTLP base URL, e.g. http://localhost:4318
  - `headers`: auth headers
  - `serviceName`: default harness-forge

### `telemetry/run-report`

Writes a Markdown run report (status, cost, cache hit rate, timeline of compactions/verifier failures/stuck recoveries/denials, tool usage, attention-needed list) when the root session ends.

- **Use when:** Unattended runs: the "morning report" a human reads first.
- **Overhead:** none
- **Options:**
  - `dir`: default '.harness/reports'

## tools

### `tools/planning`

todo_write tool with periodic recitation of the plan (attention anchor), optionally persisted to a file.

- **Use when:** Older/weaker models and very long multi-step tasks; UI progress.
- **Avoid when:** Newest frontier models on short tasks (Claude Code disabled TodoWrite for them; Amp removed todos).
- **Evidence:** Manus todo.md recitation; Warp +2% SWE-bench; counter-evidence from Claude Code/Amp removals.
- **Overhead:** low
- **Options:**
  - `file`: optional persisted plan file
  - `reciteEveryTurns`: default 8
