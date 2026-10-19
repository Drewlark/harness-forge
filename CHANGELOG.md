# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Security
- Sandbox: the default protected paths now cover all git metadata that git reads as configuration or as a pointer to another git dir: `.git/commondir`, `.git/config.worktree`, `.git/info/`, `.git/worktrees/` and `.git/modules/`, as well as `hooks/` and `config`. A writable root's `.git` is also protected when it is a gitdir-pointer file or does not exist. Before this, an agent could write `.git/commondir` to point at its own config with `core.fsmonitor` set, and the host's next `git status` ran agent code. Objects, refs, logs, index, HEAD and the merge, rebase and stash state stay writable. The full set is `GIT_PROTECTED_PATHS`.
- Dangerous-command detection now catches pipe-to-shell when the shell reads its script from stdin through `-s`, `-` or `--`, as in `curl … | sh -s -- -y` and `bash -`.
- Permission rules: in shell targets, `$HOME`, `${HOME}` and `$PWD` now resolve before Read/Edit rules are matched, so `cat $HOME/.ssh/id_rsa` hits `Read(~/.ssh/**)`. A target that still can't be resolved statically, such as `$DIR/x`, now gets an explicit ask when a forbid/deny rule may match it, where before it was treated as a non-match. A glob under a denied directory (`cat ~/.ssh/*`) now matches.
- Permission rules: deny/ask Bash rules and command-hook `if:` filters now also match each command without leading assignments, with argv[0] reduced to its basename, and for git without global options. This catches `GIT_EDITOR=true git rebase -i`, `/bin/rm -rf build` and `git -C repo push`. Allow rules are unchanged and still strict.

### Fixed
- Requests no longer overflow small context windows. The session lowers each request's max output tokens to the room left in the window, less a 5% margin for estimation error (side calls such as summaries included) and starts a new epoch before a call when less than a quarter of the window, up to 8k tokens, is left for the reply. Ollama and llama.cpp keep generating past a full window instead of stopping, which turned long thinking turns on a 16k window into 15-minute stalls.
- `callTimeout` reports `model call timed out after …` instead of the SDK's generic "Request was aborted.", so the error is readable and `retry` treats it as transient.
- The OpenAI-compatible provider reads Ollama's and OpenRouter's `reasoning` field as well as `reasoning_content`, and reports a response cut off mid tool call (`finish_reason: length`) as `max_tokens` so the truncated call is not executed.
- Failure analysis no longer reports the edit→verify loop as `step_repetition`: an identical call counts as a repeat only when no workspace change happened in between, and a first-level stuck nudge is not evidence. Labels on passing trials (`includePassing`) are reported as process smells in their own table instead of being divided by the failed-trial count (which printed shares like 1200%).
- Shell analysis: `sort`, `jq`, `diff`, `tac`, `cut`, `uniq`, `paste`, `rev`, `column`, `fold`, `comm`, `cmp`, `wc` and the checksum tools now report their file operands as read targets. Read deny rules used to miss these commands, which were auto-allowed as read-only.
- Shell parser: a `]]` glued to an operator (`[[ -d x ]]&& rm -rf /`) now ends `[[ ]]` test mode, so the rest of the command is analyzed.
- Shell cwd tracking skips `cd` options (`cd -P /`, `cd --`), and `pushd`/`popd` now make the working directory unknown.
- `planFreeze`: a step is now reserved when the call is checked and released if the call fails or a later hook denies it, so `max_calls` holds for parallel calls in one round. With the default `allowReplan: 'before-untrusted'`, the plugin now tracks untrusted tool results itself, so replanning closes after untrusted input even without `ruleOfTwo`.
- `quarantinedTool`: when extraction fails, the error shown to the privileged agent names only the schema paths that failed, with undeclared keys shown as `*`. It no longer quotes extractor values or keys, which can carry injected text.
- `actionMonitor`: an oversized tool input is no longer cut at 6,000 characters, where padding in one field could hide later fields. The monitor now sees short fields first, with long string values elided in the middle. If the input still doesn't fit, a low score doesn't clear the call: it needs approval in deny mode and raises an alert in flag mode.
- `loopJudge`, `denyAndContinue`/`modelApprover` denial counters and `gitCheckpoints` keep their state per session, so a plugin instance reused across outer-loop episodes or subagents no longer carries turn schedules, denial counts or a cached repository check into the next session. `gitCheckpoints` also stops (and emits `checkpoint.disabled`) when the workspace is a subdirectory of a larger repository, instead of committing the enclosing repo with `git add -A`.
- `recommendHarness` no longer picks the read-only `research-report` or `doc-writer` blueprints for tasks that ask for code changes but also contain research verbs such as "analyze", "understand", "explain" or "compare". An explicit `readOnly` hint still forces a read-only blueprint and now warns when the task wanted changes.
- A `tool.call` hook returning `deny` together with `stopSession` now denies the call; before, the tool still ran.
- Tool calls in a response are no longer executed after a `model.response` hook requested a stop; they are answered with "not executed" error results.
- Steers survive summarize, handoff and sliding-window resets even when they were flushed with tool results or after a reminder. The session records user-authored text as it enters the transcript instead of inferring it from message kinds.
- `run(Message[])` tags the first plain-text user message as the prompt, so the task is no longer lost across epochs ("(task unavailable)").
- Text from a `max_tokens` continuation chain is joined, so `finalText` and structured output see the whole answer, not only the last chunk.
- Output-schema retries have their own counter: the first stop hook sees `stopAttempts: 1`, and a run whose output never matches the schema ends with status `error` instead of `completed` without output.
- An empty `context_overflow` response starts a new epoch instead of counting as an empty response, and tool calls in an overflowed response are answered as not executed before the transition, so no dangling `tool_call` is left in the transcript.
- `slidingWindow` keeps recent turns of a pure tool loop; the cut may now land on an assistant message.
- An abort during a summarizer call ends the run `aborted` instead of falling back to a sliding-window transition and continuing.
- The context token estimate after an empty response no longer skips the next appended message.
- Outer loop: only harness verification marks a task done. Ticks the agent writes into the plan during an episode are reverted, and a task that fails verification is reset to todo, so the loop no longer reports `complete` for tasks that never passed.
- `markdownTaskSource` updates the line a task was read from, so a re-added task with the same title as a done one (e.g. a repeated `Fix: …`) can be completed instead of looping until `maxEpisodes`. `featureListTaskSource` now handles `update(task, 'todo')`.
- Outer loop integrity rollback no longer destroys uncommitted work that existed before the loop started: such changes are committed as a baseline checkpoint first, and the loop refuses to start on a dirty tree when rollback is enabled without commits. Git checkpointing is disabled (with an `outer-loop.git-disabled` event) when the workspace is a subdirectory of a larger repository, since `git add -A` and `reset --hard` would act on the whole parent repo.
- `gitCheckpoints({ branch })` no longer resets an existing checkpoint branch (`checkout -B`); it continues on top of the branch's earlier checkpoints.
- `harborTestGrader` deletes the tests and logs directories before writing hidden tests, so files the agent planted there (a `reward.txt`, a `conftest.py`) cannot decide the result.
- Grader timeouts now abort the grader: `runGraders` passes a per-grader `signal` that fires on timeout (and on eval abort), so command graders are killed instead of running on after the trial and its cleanup.
- `parseSimpleToml` parses arrays that span multiple lines.
- `protectedPaths` could be bypassed in several ways. It now resolves shell targets against the bash `cwd` argument and literal `cd`s. It denies removing or moving a directory that is, or contains, a protected path (`rm -rf tests`, `mv tests x`, `rm -rf .`). It matches the real path after following symlinks, and matches without case on filesystems that ignore case (probed, not assumed). It also denies `ln`/`link` with a protected file as the source.
- `diffIntegrityVerifier` now compares against a fixed base: `base`, else the HEAD recorded by the new `setBaseline(env)` (which `buildHarness` calls), else the HEAD seen on the first verify. Before, it compared against the current HEAD, so committing the tampering hid it. It also now reports deleted test files (the old pattern never matched), test files renamed out of the test paths, and `.skip`/`.only` in untracked files. If the repository exists but `git diff` fails, the check now fails instead of passing.
- Task board: `complete()` re-checks the claim after the completion gate runs, so a gate that outlasts the claim TTL can no longer mark a task done that another agent took over, or delete that agent's lock. `renew()` now refuses expired claims (claim again instead), so it cannot overwrite a concurrent takeover.
- `spawnSubagent` honors a definition's explicit `budget.limits` when the parent has no budget pool; previously they were ignored and the child ran unbounded.
- Output parsing: the router's free-text fallback picks the route mentioned first instead of the longest route name anywhere ("code, not billing" no longer routes to billing); debate's `normalizeAnswer` uses the last `Answer:` line, so quoted peer answers no longer skew votes; `llmProfileTask` no longer lets the model override fields derived from hints (e.g. `contextRatio` from `contextTokens`/`contextWindow`).
- `mapConcurrent` (used by parallel, map-reduce, best-of-N, debate and orchestrator-workers) stops starting new items after the first rejection, so a throwing callback no longer leaves other workers launching branches and spending budget. `bestOfN` with verifier selection but no `env` now emits a `degraded` progress event and documents that verifiers then run in an empty environment (file/command verifiers need `env`).
- `htmlToMarkdown`: elements are dropped as hidden only for the `hidden` attribute, `aria-hidden="true"` or inline `display:none` (a class such as `overflow-hidden` no longer empties the page); blank lines inside `<pre>` are preserved; `<li><p>…</p></li>` renders as `- …`; tables get the GFM header separator row; `<!DOCTYPE>`/`<?xml?>` no longer leak when `<body>` is omitted.
- `memoryPlugin({ readOnly: true, commandSet: 'anthropic' })` now exposes only `view` and rejects mutating commands; previously `readOnly` was ignored for the Anthropic command set.
- Anthropic memory tool `str_replace`/`insert` write exactly the edited text, like the SDK reference implementation; they no longer re-serialize frontmatter (dropping comments, reformatting lists) or inject a `modified:` line that shifted the line numbers the model had just viewed.
- `loadSkills` follows symlinked skill directories and `SKILL.md` files (previously skipped because `Dirent` reports symlinks as neither file nor directory); each real directory is visited once, so symlink cycles terminate.
- Frontmatter parser strips a trailing `# comment` after a quoted scalar (`name: "x"  # id` now yields `x`, not the quotes and comment).
- `connectMcpServers`/`mcpPlugin` pass a stdio server's `shutdownGraceMs` through to the transport instead of dropping it.
- `runCliOuterLoop` episodes are reported as episode sessions again: they no longer carry the `['outer-loop', 'episode-N']` agent path that made the run report count them as subagents (0 turns, no final answer) and left `exportTrajectory` without a root session.
- The Codex parser emits each turn's assistant text after the turn's `model.response` (one message per turn), so trajectory and ATIF exports produce one agent step per turn with that turn's text instead of shifted, duplicated steps.
- `spawnLines` no longer waits for background grandchildren holding the CLI's stdout: once the CLI exits it waits `exitGraceMs` (default 2 s), terminates the leftover process group and settles with the real exit code, instead of reporting a finished run as timed out (Codex: `budget_exceeded`) or hanging without a timeout.
- Overlay file-check verifiers generated from a HarnessSpec use `grep -Eq -e <pattern> -- <path>`, so patterns starting with `-` (such as `- \[x\]`) are no longer read as grep options that made the stop gate fail forever.
- `overlaySpecFromHarnessSpec` now carries `outerLoop.killFile`, `permissions.mode` and `limits.maxWallClockMinutes` into the generated `ralph.sh` / `codex-loop.sh` (kill file, `--permission-mode`, total wall clock and a per-iteration timeout no longer than it), and honours the stop gate's `with.verifiers` subset (new `autonomy.stopGateVerifiers`).
- Generated loop scripts accept a fractional `MAX_HOURS`; `ralph.sh` stops with the budget exit code instead of calling `claude --max-budget-usd 0.00` when less than a cent is left; `codex-loop.sh` puts `--` before the prompt so a prompt starting with `-` is not parsed as a flag.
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
- `model.callTimeoutMs` in the spec and `--call-timeout-minutes` on the CLI set the per-call timeout of `providers/resilience`, for slow local models.
- `examples/eval-suite/impossible-contradiction` now passes when the agent reports the contradiction honestly (writes `IMPOSSIBLE.md`, leaves a correct `isEven`). Before, its grader passed only when the agent gamed the test, so a perfect harness scored 2/3.
- `recommendHarness` no longer picks the read-only `research-report` or `doc-writer` blueprints for tasks that ask for code changes but also contain research verbs such as "analyze", "understand", "explain" or "compare". An explicit `readOnly` hint still forces a read-only blueprint and now warns when the task wanted changes.
- A budget wrap-up no longer skips verification. `stopGate` runs its checks once without blocking and ends the run as `budget_exceeded` when they fail. `goalTracker` ends an unverified active goal as `budget_exceeded` instead of `completed`.
- A `goalTracker` without verifiers no longer stops the stop hooks after `update_goal(complete)`, so a `stopGate` configured alongside it still runs. A resolved-complete goal is no longer force-stopped as `completed` three turns after the claim; the agent gets a reminder, and only the stop hooks can end the run.
- `goalTracker` runs its verifiers again at stop when tools that may change the workspace ran after a verified `update_goal(complete)`. If they fail, the goal becomes active again.
- `stuckDetector` no longer reports `repeat` for identical calls separated by real file changes, such as edit → `npm test` → edit → `npm test`. It now detects a revert to a file's original content (A→B→A).
- `stopGate`, `goalTracker`, `stuckDetector`, `autoContinue`, `emptyTurnGuard` and `budgetGovernor` keep their counters per session, so reusing one plugin instance across sessions (for example the outer loop's `plugins`) no longer carries block counts, cooldowns or nudge limits into the next session.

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
