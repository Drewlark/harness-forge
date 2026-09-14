# Overlays: deliver a harness through Claude Code or Codex

Often the best worker is an existing production agent. harness-forge can wrap one with generated **hooks, permissions, subagents, skills, instructions and outer-loop scripts** that implement the same components as standalone harnesses.

## When to overlay vs build standalone
| Choose an overlay when | Choose standalone (`hforge run/loop`) when |
|---|---|
| The work is coding in a repo and Claude Code/Codex tools are what you want | You need custom tools, other model providers, or a specific sandbox |
| A human might also use the same setup interactively | You need precise loop control (context strategy, stuck ladder, goal tool, approvers) |
| You want the vendor's compaction, subagents and UX | You want evals/ablations, fleets, or embedding in an app |

`runCliOuterLoop` (in `src/engines`) combines both. Claude Code or Codex does each episode, and harness-forge owns task selection, verification, rollback and budgets.

## Commands
```bash
hforge overlay claude-code <blueprint|spec.json> --dir <repo> [--verify "<cmd>"]... [--objective "<goal>"] --dry-run   # show plan
hforge overlay claude-code <blueprint|spec.json> --dir <repo> ...                                                       # write it
hforge overlay codex <blueprint|spec.json> --dir <repo> ...
```
In code: `generateClaudeCodeOverlay(spec, dir)`, `planClaudeCodeOverlay`, `removeClaudeCodeOverlay` (a manifest makes removal exact), plus the presets `overnightBuilder`, `goalRun`, `safeAutonomousCoding` and `researchReadOnly` (`src/overlays/presets.ts`). `overlaySpecFromHarnessSpec(spec)` maps a HarnessSpec onto an overlay.

## What gets generated (Claude Code)
- **`.claude/settings.json`**: hooks, permissions (`defaultMode`, allow/ask/deny rules) and `env`, merged without overwriting user values.
- **`.claude/hooks/harness-forge/*.mjs`**: standalone Node hook scripts, plus `config.json` and a manifest:

  | Hook | Event | Behavior |
  |---|---|---|
  | `stop-gate.mjs` | Stop | Runs verifier commands and blocks the stop with a failure tail plus anti-reward-hacking guidance. Its own block counter is capped. |
  | `goal-continue.mjs` | Stop | Codex-style continuation and completion audit until the verifiers pass or `goal-status.json` says complete, impossible or blocked. Replaces stop-gate when goal mode is on. |
  | `auto-continue.mjs` | Stop | Blocks hand-back or permission-seeking final messages (bounded). |
  | `protect-paths.mjs` | PreToolUse | Denies Write/Edit/MultiEdit/NotebookEdit and Bash write targets matching protected globs. Fails closed. |
  | `kill-switch.mjs` | PreToolUse | Denies every tool while `AGENT_STOP` exists. Fails closed. |
  | `steer.mjs` | UserPromptSubmit / PostToolUse | Injects `STEER.md` as additionalContext, then clears it. |
  | `loop-detect.mjs` | PostToolUse | Hashes calls and error signatures, nudges at a threshold, blocks at a hard threshold. |
  | `budget.mjs` | PreToolUse / PostToolUse | Tracks wall clock and tool calls; soft warning, then hard deny. |
  | `commit-on-stop.mjs` | SessionEnd / Stop | Commits tracked changes as a checkpoint (never blocks). |
  | `post-edit-check.mjs` | PostToolUse (Write/Edit) | Runs a fast lint or typecheck and feeds errors back (lint-on-edit). |
  | `notify.mjs` | SessionEnd / Notification / StopFailure | macOS notification, webhook or file. |
- **`CLAUDE.md`**: a marker-delimited section with the objective, verification contract, autonomy framing, the impossible exit and protected paths.
- **`.claude/agents/*.md`, `.claude/skills/*`**: when the spec defines subagents or skills.
- **`harness/ralph.sh` + `PROMPT.md` + plan template** (overnight preset): runs a fresh `claude -p` per iteration with stream-json logs, iteration/cost/time caps, a kill file and a commit per iteration.
- **`.gitignore`**: covers harness state, logs and control files.

State lives in `.claude/harness-state/`: per-session counters, the verification log and `goal-status.json`.

## Codex
Generates:
- an `AGENTS.md` section
- `.codex/config.toml` blocks (`approval_policy`, `sandbox_mode`, network, writable roots, model, reasoning effort)
- `.codex/hooks.json` in Claude-format hooks
- `harness/codex-loop.sh` using `codex exec --json`

This is built from documented shapes; the Codex CLI wasn't available to validate against.

## Gotchas (verified or documented)
- **Stop-hook block cap.** Claude Code overrides a Stop hook after 8 consecutive blocks by default. The generator sets `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` in settings `env` and in loop scripts. Export it when launching `claude` from your own scripts.
- **Headless permissions.** In `claude -p`, anything that would prompt is denied, and an untrusted workspace ignores the project's allow rules. Accept the trust dialog once interactively, or run inside a sandbox/container with an explicit permission mode. Edits work under `acceptEdits`; Bash commands may be denied unless allowed.
- **Hooks are a policy layer, not a sandbox.** Bash write-target detection is heuristic. For untrusted work, run Claude Code inside a container or use its sandbox settings.
- **Verification runs in the hook process.** Keep verifier commands fast, or the Stop hook will time out. For long test suites, prefer the outer loop, which verifies between episodes.
- **Live validation.** Asked only to describe a repo with a failing check, Claude Code under the `autonomous-coding` overlay was kept working by `goal-continue` until the check passed, then checkpointed. See docs/VALIDATION.md.
