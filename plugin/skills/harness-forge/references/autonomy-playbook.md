# Autonomy playbook: harnesses that don't need human nudges

## Three loop shapes (most real systems combine them)

| Shape | Mechanics | Use for | harness-forge |
|---|---|---|---|
| **In-session continuation** | When the agent tries to stop, a check runs. If the goal isn't met, the stop is refused and the reason is fed back. | Tens of turns to a few hours where context continuity helps | `autonomy/goal` (update_goal + Codex continuation + completion audit) or `autonomy/stop-gate` |
| **Outer loop, fresh context per episode** | Each episode starts from files (spec, plan, AGENTS.md, git log), does one item, verifies, commits and updates the plan | Backlogs, multi-hour/day builds, anything beyond one context | `overnight-backlog` blueprint → `runOuterLoop` (task sources, parking, rollback, circuit breaker) |
| **Orchestrated roles** | Planner → workers (isolated) → evaluator/judge at milestones | Very large scope, subjective quality, breadth | `src/orchestration` topologies + judge verifiers |

## Replace each human nudge with a mechanism

| What a human would do | Mechanism | Component |
|---|---|---|
| "Keep going", "don't ask me" | Autonomous framing + refuse hand-back stops | `autonomous-framing` prompt, `autonomy/auto-continue` |
| "Is it really done? Show me" | Harness-run verification; completion audit prompt | `autonomy/goal`, `autonomy/stop-gate`, verifiers |
| "You're going in circles" | Repeat/error-loop/oscillation/no-progress detection → nudge → replan → reset → stop | `autonomy/stuck-detector`, `autonomy/loop-judge` |
| "Here's the answer to your question" | Oracle model with the spec answers; decision logged | `autonomy/ask-human` |
| "No, don't do that" | Policy + approver (reasoning-blind) + deny-and-continue (3 consecutive / 20 total → escalate) | permissions, guardrails |
| "This can't be done as specified" | Explicit `impossible` exit with evidence; `blocked` only after 3 repeats | `autonomy/goal` |
| "Stop, you've spent enough" | Soft warnings (50/80%) → wrap-up turn → hard stop | `autonomy/budget` / `spec.limits` |
| "Wait, change direction" | STEER.md injected at next turn; AGENT_STOP kill file | `autonomy/operator-controls` |
| "Tell me when it's done / stuck" | Notify on completion; wake only on needs_human | `autonomy/notify` |
| "Start fresh, you're confused" | Epoch reset with handoff note + deterministic artifact trail | `context.strategy: handoff/escalating` |

## Verification design (the most important part)
- Rank verifier strength: **deterministic commands** > file/structure assertions > **fresh-context judge** > self-assessment (≈ worthless alone).
- The **harness** runs verifiers and owns the evidence. The agent's "tests pass" is only a claim.
- Watch for superficial gates: "it compiles" is not "it works". Add an end-to-end check (repro script, integration test, browser check) when you can.
- Judges need calibration. Out of the box they are lenient. Give concrete rubric criteria with hard thresholds, and test the rubric on a known-bad output.
- Use a **different model or family as validator** when stakes are high (Factory Missions).
- Tie verifiers to requirements. For big specs, use a JSON feature list with `passes:false` per item (`featureListTaskSource`). JSON invites fewer inappropriate edits than Markdown.

## Reward hacking & integrity (assume it will happen)
- Evidence:
  - Models exploit contradictory tests 50–76% of the time (ImpossibleBench).
  - o3 reward-hacked 30% of RE-Bench runs.
  - "Don't cheat" prompts have negligible effect (METR).
- Structural defenses, in order:
  1. `autonomy/protected-paths` on tests, graders, CI, harness files, covering both tools and shell.
  2. Offer an explicit **impossible** exit. This alone cut cheating 54% → 9%.
  3. The `diff-integrity` verifier catches added skip/only/xfail, deleted tests, removed assertions and forced exits.
  4. A test ratchet: the test count must never drop.
  5. A fresh-context judge that looks for stubs and hardcoding.
  6. In outer loops, integrity failure → **rollback** to the last green commit, with feedback to the next episode.

## Stuck detection defaults (from shipped systems)
| Signal | Default | Source |
|---|---|---|
| identical tool call (name+args) | 3 → act | opencode 3, OpenHands 4, Gemini CLI 5 |
| same error signature | 3 | OpenHands |
| consecutive tool errors | 6 | |
| edit oscillation (file hash revisits) | 1 revisit | OpenHands ping-pong 6 cycles |
| no progress (no file change / todo completion) | 25 turns | ralph-claude-code: 3 loops with no file changes |
| continuation turns with no tool calls | 3 → stuck | Codex: 1 suppresses; /goal: "several" |
| stop-gate block cap | 8 | Claude Code |
| LLM loop judge | after 30 turns, window 20, confidence ≥ 0.9 | Gemini CLI |
| permission denials | 3 consecutive / 20 total → escalate | Claude Code auto mode |

Recovery ladder (`default`): nudge → replan → reset context (handoff) → [escalate model] → stop as `stuck` + notify.

## Budgets
- Every unattended run gets `maxCostUsd` + `maxWallClockMinutes` (+ `maxTurns`).
- Three stages: warn at 50% / 80% (appended reminder) → at 100% one wrap-up turn to save state and summarize → hard stop `budget_exceeded`.
- **Budget exhaustion never counts as completion.**
- Share one `BudgetPool` across subagents and outer-loop episodes so fan-out can't multiply spend.
- Retries: back off generously on 429/529, but treat billing or credit errors as fatal.

## Durability
- Journal every run (`telemetry.journal`). A crashed run resumes with `hforge resume spec journal.jsonl`. Interrupted tool calls are resolved by their declared `effect`.
- Use git checkpoints: commit per verified unit in loops, and on stop plus before context resets in sessions.
- Use `defer` for actions needing out-of-band approval. The run pauses with status `deferred` and resumes after approval.
- Run parallel agents in isolated worktrees or containers. Never let two writers share one tree.

## Context over long runs
- Say that context is managed (`context/awareness`) to prevent "context anxiety".
- Escalate: mask old tool results (reversible, cheap) → summarize with the artifact trail → handoff reset. See `context-playbook.md`.
- In outer loops, prefer fresh episodes over repeated compaction. Summaries of summaries drift.

## Episode prompt checklist (outer loops)
1. Orient: read the ops file, spec and plan, plus `git log --oneline -15`. Run fast checks to confirm the starting state is healthy.
2. Do exactly one task, completely. No placeholders. Search before assuming something isn't implemented.
3. Verify it with the same commands the harness will run.
4. Update the plan: mark progress, add newly discovered tasks, note learnings briefly.
5. Finish with a short summary. The harness verifies, commits or rolls back, and picks the next task.

## When to actually wake a human
- The same blocker persists for 3 or more turns (validated `blocked`).
- Unrecoverable errors: auth, credits, model unavailable.
- Denial escalation: 3 consecutive or 20 total.
- The circuit breaker is open: 5 consecutive failed episodes.
- All remaining tasks are parked.
- An irreversible or shared-system action needs approval (`deferred`).
- The run finished `unverified`, `stuck` or `impossible`.

Everything else goes in the morning report (`hforge report`).

## Failure modes → mitigations (MAST-adapted)
| Failure | Signal | Mitigation |
|---|---|---|
| Premature "done" | completion claim without verifier pass | goal/stop-gate verification; completion audit prompt |
| Asking permission in autonomous mode | question in final message | auto-continue |
| Scope shrinking ("easier solution") | diff narrower than spec | continuation "fidelity" clause; judge checks the spec, not the plan |
| Test deletion/skipping | test files in diff; skip markers | protected paths; diff integrity; ratchet |
| Identical call loops | repeat counter | stuck detector |
| Same error thrash | error signature | stuck detector → replan / stronger model |
| Oscillating edits | content-hash revisit | stuck detector; decision log |
| Monologue (plans, no actions) | continuation turns without tools | goal idle guard |
| Context rot / goal drift | long epochs, spec terms missing | escalating context; verbatim task in every seed; recitation |
| Self-conditioning on errors | error density | fresh epoch after repeated failures (reset ladder step) |
| Budget burn | pool usage | budget governor + shared pool |
| Hung process | tool timeout | per-tool timeouts; background processes for servers |
| Crash mid-run | journal without session.end | resume from journal |
