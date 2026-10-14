# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Fixed
- `loopJudge`, `denyAndContinue`/`modelApprover` denial counters and `gitCheckpoints` keep their state per session, so a plugin instance reused across outer-loop episodes or subagents no longer carries turn schedules, denial counts or a cached repository check into the next session. `gitCheckpoints` also stops (and emits `checkpoint.disabled`) when the workspace is a subdirectory of a larger repository, instead of committing the enclosing repo with `git add -A`.
- `recommendHarness` no longer picks the read-only `research-report` or `doc-writer` blueprints for tasks that ask for code changes but also contain research verbs such as "analyze", "understand", "explain" or "compare". An explicit `readOnly` hint still forces a read-only blueprint and now warns when the task wanted changes.
- Outer loop: only harness verification marks a task done. Ticks the agent writes into the plan during an episode are reverted, and a task that fails verification is reset to todo, so the loop no longer reports `complete` for tasks that never passed.
- `markdownTaskSource` updates the line a task was read from, so a re-added task with the same title as a done one (e.g. a repeated `Fix: …`) can be completed instead of looping until `maxEpisodes`. `featureListTaskSource` now handles `update(task, 'todo')`.
- Outer loop integrity rollback no longer destroys uncommitted work that existed before the loop started: such changes are committed as a baseline checkpoint first, and the loop refuses to start on a dirty tree when rollback is enabled without commits. Git checkpointing is disabled (with an `outer-loop.git-disabled` event) when the workspace is a subdirectory of a larger repository, since `git add -A` and `reset --hard` would act on the whole parent repo.
- `gitCheckpoints({ branch })` no longer resets an existing checkpoint branch (`checkout -B`); it continues on top of the branch's earlier checkpoints.
- `harborTestGrader` deletes the tests and logs directories before writing hidden tests, so files the agent planted there (a `reward.txt`, a `conftest.py`) cannot decide the result.
- Grader timeouts now abort the grader: `runGraders` passes a per-grader `signal` that fires on timeout (and on eval abort), so command graders are killed instead of running on after the trial and its cleanup.
- `parseSimpleToml` parses arrays that span multiple lines.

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
