# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed
- `recommendHarness` no longer picks the read-only `research-report` or `doc-writer` blueprints for tasks that ask for code changes but also contain research verbs such as "analyze", "understand", "explain" or "compare". An explicit `readOnly` hint still forces a read-only blueprint and now warns when the task wanted changes.
- `runCliOuterLoop` episodes are reported as episode sessions again: they no longer carry the `['outer-loop', 'episode-N']` agent path that made the run report count them as subagents (0 turns, no final answer) and left `exportTrajectory` without a root session.
- The Codex parser emits each turn's assistant text after the turn's `model.response` (one message per turn), so trajectory and ATIF exports produce one agent step per turn with that turn's text instead of shifted, duplicated steps.
- `spawnLines` no longer waits for background grandchildren holding the CLI's stdout: once the CLI exits it waits `exitGraceMs` (default 2 s), terminates the leftover process group and settles with the real exit code, instead of reporting a finished run as timed out (Codex: `budget_exceeded`) or hanging without a timeout.
- Overlay file-check verifiers generated from a HarnessSpec use `grep -Eq -e <pattern> -- <path>`, so patterns starting with `-` (such as `- \[x\]`) are no longer read as grep options that made the stop gate fail forever.
- `overlaySpecFromHarnessSpec` now carries `outerLoop.killFile`, `permissions.mode` and `limits.maxWallClockMinutes` into the generated `ralph.sh` / `codex-loop.sh` (kill file, `--permission-mode`, total wall clock and a per-iteration timeout no longer than it), and honours the stop gate's `with.verifiers` subset (new `autonomy.stopGateVerifiers`).
- Generated loop scripts accept a fractional `MAX_HOURS`; `ralph.sh` stops with the budget exit code instead of calling `claude --max-budget-usd 0.00` when less than a cent is left; `codex-loop.sh` puts `--` before the prompt so a prompt starting with `-` is not parsed as a flag.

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
