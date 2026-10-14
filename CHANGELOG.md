# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed
- `recommendHarness` no longer picks the read-only `research-report` or `doc-writer` blueprints for tasks that ask for code changes but also contain research verbs such as "analyze", "understand", "explain" or "compare". An explicit `readOnly` hint still forces a read-only blueprint and now warns when the task wanted changes.
- Task board: `complete()` re-checks the claim after the completion gate runs, so a gate that outlasts the claim TTL can no longer mark a task done that another agent took over, or delete that agent's lock. `renew()` now refuses expired claims (claim again instead), so it cannot overwrite a concurrent takeover.
- `spawnSubagent` honors a definition's explicit `budget.limits` when the parent has no budget pool; previously they were ignored and the child ran unbounded.
- Output parsing: the router's free-text fallback picks the route mentioned first instead of the longest route name anywhere ("code, not billing" no longer routes to billing); debate's `normalizeAnswer` uses the last `Answer:` line, so quoted peer answers no longer skew votes; `llmProfileTask` no longer lets the model override fields derived from hints (e.g. `contextRatio` from `contextTokens`/`contextWindow`).
- `mapConcurrent` (used by parallel, map-reduce, best-of-N, debate and orchestrator-workers) stops starting new items after the first rejection, so a throwing callback no longer leaves other workers launching branches and spending budget. `bestOfN` with verifier selection but no `env` now emits a `degraded` progress event and documents that verifiers then run in an empty environment (file/command verifiers need `env`).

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
