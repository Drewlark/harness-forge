# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed
- `recommendHarness` no longer picks the read-only `research-report` or `doc-writer` blueprints for tasks that ask for code changes but also contain research verbs such as "analyze", "understand", "explain" or "compare". An explicit `readOnly` hint still forces a read-only blueprint and now warns when the task wanted changes.
- `retry()` middleware now honours `retry-after-ms` / `retry-after` (seconds or HTTP date) on SDK errors, whose `headers` is a fetch `Headers` object; the server delay is capped by `maxDelayMs`.
- Anthropic provider: `reasoning.display: 'updates'` now sends the `thinking-display-updates-2026-08-18` beta (and so uses the beta endpoint); without it the API rejects the value.
- Anthropic capabilities: added Claude Haiku 5.5 (1M / 128K, no sampling parameters) and Sonnet 5.5 / Haiku 5.5 mid-conversation system messages; Opus 4.5, Sonnet 4.5 and older 4.x models no longer inherit 1M / 128K limits. `output_config.effort` is only sent to models that accept it (not Sonnet 4.5, Haiku 4.5, Opus 4.1 / 4.0 or unknown ids).
- Anthropic `nativeSystemMessages` now renders `meta.kind: 'reminder'` user messages as `role: 'system'`, as documented, and only where the API allows mid-conversation system messages (directly after a user message, last or followed by an assistant turn); system messages placed elsewhere fall back to `<system-reminder>` text.
- Anthropic `countTokens` no longer sends beta-only body fields without their betas: it uses the beta endpoint when betas are needed and drops `fallbacks`.
- OpenAI-compatible provider: a reasoning-only assistant turn is sent with `content: ''` instead of an invalid `content: null` without `tool_calls`.
- Unknown models now get a `generic` model profile without reasoning effort instead of the Claude profile, so non-reasoning models such as `gpt-4.1` / `gpt-4o` no longer receive `reasoning_effort`.
- Recommendation hints merge into the blueprint's permissions instead of replacing them: `highRisk` only sets the model approver and `humanAvailable` no longer takes read-only (plan-mode) blueprints out of plan mode. `mergeSpec` deep-merges `permissions`.
- `designHarness` returns validation problems instead of throwing when the model's spec omits `tools`, and its starting and fallback specs now include the recommendation's patches.
- OpenTelemetry export uses the semantic-convention attribute `gen_ai.usage.cache_creation.input_tokens` (was `gen_ai.usage.cache_write.input_tokens`).

### Added
- README section listing the blueprints split into code-changing and read-only groups, with the recommender's precedence rule.
- Contributing guide, editor config and GitHub Actions CI (typecheck, tests, generated-docs check).

## [0.1.0] - 2026-09-14

### Added
- Core session loop with epochs, tiered hooks, transcript validation and durable `defer`.
- Providers: Anthropic, OpenAI-compatible, scripted; retry, fallback, router and recorder middleware.
- Tools: file read/write/edit, apply_patch, bash with background jobs, glob/grep, todo.
- Autonomy components: verifiers, stop gate, goal tracker, stuck detector, loop judge, budgets, nudges, integrity guards, human proxies, git checkpoints, journal and resume, outer loop, notifications.
- Context strategies: mask, summarize, handoff, escalating, sliding window, native.
- Environments: memory, local, seatbelt, bwrap, docker, worktree, remote adapter, conformance suite.
- Guardrails: permission rules, shell analysis, dangerous command detection, secret scanning, rule of two, quarantine, MCP pinning, action monitor.
- Orchestration: subagents, topologies, topology selector, task board.
- Integrations: MCP client, skills, instruction files, memory, web fetch.
- Telemetry: console, metrics, OpenTelemetry export, run reports, trajectories.
- Evals: suites, graders, runner, pass@k statistics, comparisons, ablations, optimizer.
- Claude Code and Codex overlays and engines, `hforge` CLI, blueprints and recommender.
- Claude Code plugin with the `harness-forge` skill, `/forge` command and `harness-architect` subagent.
- Eight research reports under `research/`.
