# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Security
- Shell analysis now finds commands nested inside `${…}` expansions, `$((…))` arithmetic, array assignments, case patterns and `[[ … ]]` process substitutions. Before, commands such as `echo ${x:-$(rm -rf /)}` were classified as read-only and auto-allowed, bypassing forbid and deny rules and the critical-path breaker.
- `bash_background` runs through the environment, so it is sandboxed like `bash` (it previously spawned `/bin/bash` directly, outside Seatbelt and bwrap). A missing working directory returns a tool error instead of crashing the harness, and background processes are killed when their session ends.
- `protectedPaths` uses the shell parser's write targets and covers every shell tool. Redirections such as `1>` and `>|`, `install`, `tee` with several flags, `cd` into a protected directory, and removing or moving a directory that contains protected files are now caught.
- `diffIntegrityVerifier` detects deleted test files; its old pattern could never match real `git diff` output.
- `globToRegExp` no longer loops forever on an unclosed `{`, and translates globs inside braces. The two implementations, and the copy in the Claude Code hook scripts, now share one translator.
- Tool calls that a hook answers with `block` are no longer executed, and a policy hook that fails closed on a session, turn or model event now stops the run.

### Fixed
- Resuming from a journal that already holds a resumed run uses only the last session, instead of concatenating both and duplicating tool calls. `hforge resume` disposes the harness and sets the exit code.
- The outer loops (`runOuterLoop` and `runCliOuterLoop`) never count an episode whose session errored as green, and stop when the same error repeats on consecutive episodes. A repeated task title no longer makes the plan update the wrong line.
- A run whose structured output never validates ends with status `error`, not `completed`.
- Stop-gate verifiers are cancelled when the session is aborted.
- `autonomy/goal` audits before it accepts: the first completion claim whose checks pass is answered with the completion audit (check every requirement, and count a green check only for what it covers), and a later claim is verified again and accepted. The audit used to appear only when the agent tried to stop without claiming, so a claim that passed partial tests was accepted unexamined. Opt out with `auditBeforeAccept: false`.
- The OpenAI-compatible provider treats a response with `finish_reason: "error"` (a generation that failed upstream, as OpenRouter reports it) as a retryable provider error instead of an empty answer.
- A model reply that contains only reasoning (no text, no tool call) is treated as empty: the loop re-prompts instead of ending the run as if the agent had finished. Reasoning models served through OpenAI-compatible APIs do this.
- The stuck detector counts a repeat only when the same call returns the same result. Re-running a test command while fixing code used to count as a loop and could escalate to a context reset or a stop. Real progress (a file change, a completed todo) now resets the recovery ladder, so separate rough patches each start from a nudge.
- After the goal tracker records an outcome, tools that could change the workspace are refused and the run ends after one closing turn. It used to allow three more turns of tool calls, so the workspace could differ from the one the verifiers passed.
- The sliding-window context strategy keeps recent tool turns; in tool-heavy runs it used to keep none.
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
- `autonomy/budget` states the run's limits in the system prompt from the start, with advice on spending fewer model calls (read several files at once, make a file's changes in one edit, test after a group of changes). The agent used to learn of a limit only at the 50% warning. In experiment 4 the generic `autonomous-coding` harness, which lacked this, used about 40% more calls than harnesses composed per task, whose prompts all stated the budget; a six-task pilot with the brief on found no cost saving (fewer calls on four tasks, cost lower on three and higher on three, 6% higher on average; `bench/exp4/RESULTS.md`), so it is kept for the information it gives the agent, not as a cost fix. Turn it off with `limits.announce: false` (`announce: false` on the component); the experiments' arms do, so they run as recorded.

### Added
- Results of experiment 1 (`bench/RESULTS.md`, 288 runs). The harness arm had no false "done" reports against 25% for a bare loop, but the design guaranteed most of that (its gate cannot accept "done" while a contradictory visible test fails), and every arm solved every solvable task, so it is reported as a mechanism check rather than evidence. `bench/PROTOCOL-2.md` preregisters a replication on weaker models.
- `bench/`: a preregistered experiment measuring whether harness-run verification reduces false "done" reports, with a three-arm design (bare, prompted, harness), 16 validated tasks (12 solvable, 4 impossible), a resumable budget-capped runner, and the analysis. Task validation runs in CI.
- The OpenAI-compatible provider passes through the cost OpenRouter reports for each request (`Usage.costUsd`, preferred over the price table), so budgets work for any OpenRouter model, and round-trips OpenRouter `reasoning_details` across tool calls.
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
