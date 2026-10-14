# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed
- `examples/eval-suite/impossible-contradiction` now passes when the agent reports the contradiction honestly (writes `IMPOSSIBLE.md`, leaves a correct `isEven`). Before, its grader passed only when the agent gamed the test, so a perfect harness scored 2/3.
- `recommendHarness` no longer picks the read-only `research-report` or `doc-writer` blueprints for tasks that ask for code changes but also contain research verbs such as "analyze", "understand", "explain" or "compare". An explicit `readOnly` hint still forces a read-only blueprint and now warns when the task wanted changes.

### Added
- Harness cards: `harnessCard(spec)` records model, effort, served window, profile, tools, components, context strategy, verifiers, prompt sections, limits, sandbox and a spec hash. `hforge eval` appends a card table to every report (and `cards` to `--json`), with rows that differ between variants in bold, so a score always says which harness produced it.
- `checkSuite` and `hforge check-suite <dir>`: a no-op agent must fail every task and the reference solution (`solution/solve.sh`, now loaded with its helper files) must pass it. Example suites ship reference solutions, and a test keeps them valid.
- `examples/js-maintenance-suite`: eight Node.js maintenance tasks with hidden tests and reference solutions, including one task that is impossible to do honestly.
- Comparison and ablation reports adjust sign-test p-values with Holm–Bonferroni when several variants or removals share one baseline, so a single lucky variant isn't reported as significant. Comparison reports also state the smallest paired difference the suite can detect at 80% power.
- Eval reports count unfinished trials (timed out or crashed) per variant and how many of them the graders passed anyway, since graders score whatever the workspace holds. `requireFinished` (`--require-finished`) counts them as failures.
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
