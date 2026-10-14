# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed
- `recommendHarness` no longer picks the read-only `research-report` or `doc-writer` blueprints for tasks that ask for code changes but also contain research verbs such as "analyze", "understand", "explain" or "compare". An explicit `readOnly` hint still forces a read-only blueprint and now warns when the task wanted changes.
- A budget wrap-up no longer skips verification. `stopGate` runs its checks once without blocking and ends the run as `budget_exceeded` when they fail. `goalTracker` ends an unverified active goal as `budget_exceeded` instead of `completed`.
- A `goalTracker` without verifiers no longer stops the stop hooks after `update_goal(complete)`, so a `stopGate` configured alongside it still runs. A resolved-complete goal is no longer force-stopped as `completed` three turns after the claim; the agent gets a reminder, and only the stop hooks can end the run.
- `goalTracker` runs its verifiers again at stop when tools that may change the workspace ran after a verified `update_goal(complete)`. If they fail, the goal becomes active again.
- `stuckDetector` no longer reports `repeat` for identical calls separated by real file changes, such as edit → `npm test` → edit → `npm test`. It now detects a revert to a file's original content (A→B→A).
- `stopGate`, `goalTracker`, `stuckDetector`, `autoContinue`, `emptyTurnGuard` and `budgetGovernor` keep their counters per session, so reusing one plugin instance across sessions (for example the outer loop's `plugins`) no longer carries block counts, cooldowns or nudge limits into the next session.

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
