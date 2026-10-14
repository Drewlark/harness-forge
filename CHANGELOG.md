# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Security
- Sandbox: the default protected paths now cover all git metadata that git reads as configuration or as a pointer to another git dir: `.git/commondir`, `.git/config.worktree`, `.git/info/`, `.git/worktrees/` and `.git/modules/`, as well as `hooks/` and `config`. A writable root's `.git` is also protected when it is a gitdir-pointer file or does not exist. Before this, an agent could write `.git/commondir` to point at its own config with `core.fsmonitor` set, and the host's next `git status` ran agent code. Objects, refs, logs, index, HEAD and the merge, rebase and stash state stay writable. The full set is `GIT_PROTECTED_PATHS`.

### Fixed
- `recommendHarness` no longer picks the read-only `research-report` or `doc-writer` blueprints for tasks that ask for code changes but also contain research verbs such as "analyze", "understand", "explain" or "compare". An explicit `readOnly` hint still forces a read-only blueprint and now warns when the task wanted changes.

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
