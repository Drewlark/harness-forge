# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Security
- Shell analysis now finds commands nested inside `${…}` expansions, `$((…))` arithmetic, array assignments, case patterns and `[[ … ]]` process substitutions. Before, commands such as `echo ${x:-$(rm -rf /)}` were classified as read-only and auto-allowed, bypassing forbid and deny rules and the critical-path breaker.

### Fixed
- The CLI engine's SIGKILL escalation stays armed after the CLI process exits, so a child that ignores SIGTERM is still killed with its process group.
- Cost accounting uses the longest matching price-table prefix. `claude-opus-5-5` had been priced as Opus 5, and `claude-haiku-5-5` and the Mythos models at $0, which disabled dollar budgets on those models.
- Older Opus 4 and Sonnet 4 models (4.5 and earlier) get their 200K context window instead of 1M.
- `hforge eval` counts runs that failed before any model call (missing credentials, network, provider outage) as infrastructure errors, and exits non-zero when every trial failed that way, instead of reporting 0% success.
- CLI: usage messages instead of crashes for missing arguments; clear errors for missing files, unknown categories and unknown providers; a message naming `ANTHROPIC_API_KEY` when credentials are missing; no crash when output is piped to `head`.
- `bugfix-repro` writes its journal under its own name.
- `code-review` blueprint and docs no longer claim it runs commands; it has read-only file tools.
- `recommendHarness` no longer picks the read-only `research-report` or `doc-writer` blueprints for tasks that ask for code changes but also contain research verbs such as "analyze", "understand", "explain" or "compare". An explicit `readOnly` hint still forces a read-only blueprint and now warns when the task wanted changes.
- `examples/03-overnight-loop.ts` had a verifier that could not fail; it now has a protected acceptance check.

### Changed
- Support for Claude Opus 5.5, Sonnet 5.5 and Haiku 5.5: prices (including Haiku 5.5's higher rate above 100K-token prompts and Sonnet 5.5's reduced cache-read price), context windows, and request rules. Turning thinking off omits the field or sends `between_tools` where `disabled` is rejected, and forced tool choice falls back to `auto` on models that reject it.
- The default model is `claude-opus-5-5`.
- Licensed under MIT.

### Added
- `research/09-updates-2026-10.md`: developments from mid-September to mid-October 2026 and the claims they affect. Dead links and two misattributed figures in the earlier reports are fixed.
- README rewritten around what the toolkit does and what has and has not been verified.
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
