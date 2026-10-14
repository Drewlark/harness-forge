# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed
- `recommendHarness` no longer picks the read-only `research-report` or `doc-writer` blueprints for tasks that ask for code changes but also contain research verbs such as "analyze", "understand", "explain" or "compare". An explicit `readOnly` hint still forces a read-only blueprint and now warns when the task wanted changes.
- `htmlToMarkdown`: elements are dropped as hidden only for the `hidden` attribute, `aria-hidden="true"` or inline `display:none` (a class such as `overflow-hidden` no longer empties the page); blank lines inside `<pre>` are preserved; `<li><p>…</p></li>` renders as `- …`; tables get the GFM header separator row; `<!DOCTYPE>`/`<?xml?>` no longer leak when `<body>` is omitted.
- `memoryPlugin({ readOnly: true, commandSet: 'anthropic' })` now exposes only `view` and rejects mutating commands; previously `readOnly` was ignored for the Anthropic command set.
- Anthropic memory tool `str_replace`/`insert` write exactly the edited text, like the SDK reference implementation; they no longer re-serialize frontmatter (dropping comments, reformatting lists) or inject a `modified:` line that shifted the line numbers the model had just viewed.
- `loadSkills` follows symlinked skill directories and `SKILL.md` files (previously skipped because `Dirent` reports symlinks as neither file nor directory); each real directory is visited once, so symlink cycles terminate.
- Frontmatter parser strips a trailing `# comment` after a quoted scalar (`name: "x"  # id` now yields `x`, not the quotes and comment).
- `connectMcpServers`/`mcpPlugin` pass a stdio server's `shutdownGraceMs` through to the transport instead of dropping it.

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
