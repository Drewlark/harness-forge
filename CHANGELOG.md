# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Security
- Sandbox: the default protected paths now cover all git metadata that git reads as configuration or as a pointer to another git dir: `.git/commondir`, `.git/config.worktree`, `.git/info/`, `.git/worktrees/` and `.git/modules/`, as well as `hooks/` and `config`. A writable root's `.git` is also protected when it is a gitdir-pointer file or does not exist. Before this, an agent could write `.git/commondir` to point at its own config with `core.fsmonitor` set, and the host's next `git status` ran agent code. Objects, refs, logs, index, HEAD and the merge, rebase and stash state stay writable. The full set is `GIT_PROTECTED_PATHS`.
- Dangerous-command detection now catches pipe-to-shell when the shell reads its script from stdin through `-s`, `-` or `--`, as in `curl … | sh -s -- -y` and `bash -`.
- Permission rules: in shell targets, `$HOME`, `${HOME}` and `$PWD` now resolve before Read/Edit rules are matched, so `cat $HOME/.ssh/id_rsa` hits `Read(~/.ssh/**)`. A target that still can't be resolved statically, such as `$DIR/x`, now gets an explicit ask when a forbid/deny rule may match it, where before it was treated as a non-match. A glob under a denied directory (`cat ~/.ssh/*`) now matches.
- Permission rules: deny/ask Bash rules and command-hook `if:` filters now also match each command without leading assignments, with argv[0] reduced to its basename, and for git without global options. This catches `GIT_EDITOR=true git rebase -i`, `/bin/rm -rf build` and `git -C repo push`. Allow rules are unchanged and still strict.

### Fixed
- Shell analysis: `sort`, `jq`, `diff`, `tac`, `cut`, `uniq`, `paste`, `rev`, `column`, `fold`, `comm`, `cmp`, `wc` and the checksum tools now report their file operands as read targets. Read deny rules used to miss these commands, which were auto-allowed as read-only.
- Shell parser: a `]]` glued to an operator (`[[ -d x ]]&& rm -rf /`) now ends `[[ ]]` test mode, so the rest of the command is analyzed.
- Shell cwd tracking skips `cd` options (`cd -P /`, `cd --`), and `pushd`/`popd` now make the working directory unknown.
- `planFreeze`: a step is now reserved when the call is checked and released if the call fails or a later hook denies it, so `max_calls` holds for parallel calls in one round. With the default `allowReplan: 'before-untrusted'`, the plugin now tracks untrusted tool results itself, so replanning closes after untrusted input even without `ruleOfTwo`.
- `quarantinedTool`: when extraction fails, the error shown to the privileged agent names only the schema paths that failed, with undeclared keys shown as `*`. It no longer quotes extractor values or keys, which can carry injected text.
- `actionMonitor`: an oversized tool input is no longer cut at 6,000 characters, where padding in one field could hide later fields. The monitor now sees short fields first, with long string values elided in the middle. If the input still doesn't fit, a low score doesn't clear the call: it needs approval in deny mode and raises an alert in flag mode.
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
