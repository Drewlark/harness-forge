# Audit log: October 2026

In October 2026 the toolkit was run on real local models for the first time and then audited adversarially. This page records the method and what it found, so readers can judge how much the components can be trusted.

## Method

1. **Live runs first.** Before the review, an overnight eval ran Gemma 4 26B and Qwen 3.8 27B through the `autonomous-coding` harness on Ollama: 32 trials over 6 hours, every trajectory kept. Several of the bugs below were found in those trajectories rather than in code review. The details are in [`VALIDATION.md`](VALIDATION.md) and [`LOCAL-MODELS.md`](LOCAL-MODELS.md).
2. **Reviewers had to prove each bug.** Separate reviewers took one area each: core loop and context, autonomy and evals, guardrails/sandbox and orchestration, then providers, integrations, overlays/engines, telemetry and compose. A finding counted only if the reviewer wrote a scripted-model test that fails on the current code. Reviewers could add at most three "plausible" items, and those were labelled unproven.
3. **Fixes needed regression tests.** Each fix ships with the reproducing test turned into a permanent regression test. The test was checked to fail on the old source and pass on the new one. Reviewers' "plausible" items were fixed only after a test confirmed them.
4. **The combined change was tested as one.** All branches were merged and the full suite run together: 384 tests, against about 270 before the audit.

## Findings

The review reproduced 70 bugs, and tests later confirmed 7 of the reviewers' "plausible" items. The live runs and the eval work before the review found 9 more, shown in the last two rows.

| Area | Bugs | Worst examples | PR |
|---|---|---|---|
| Ways to finish as `completed` without passing verification | 3 | A budget wrap-up skipped the stop gate. A goal tracker with no verifiers stopped the session before the gate ran. Edits made after verification were never re-checked | #13 |
| Stuck detection and per-session plugin state | 3 | The edit → test → edit → test loop was flagged as repetition, a false positive also seen in real Gemma trajectories. A→B→A reverts were missed. Plugin state leaked across outer-loop episodes | #13 |
| Escapes from protected tests | 5 | `rm -rf tests`, the bash `cwd` argument, symlinks, `Tests/` on case-insensitive filesystems, `git commit` hiding a `.skip`, deleted and untracked test files | #16 |
| Sandbox and shell policy | 4 security, 3 other | **Seatbelt escape:** writing `.git/commondir` made the host's next `git status` run agent-chosen code. Deny rules were bypassed with `$HOME`, `GIT_EDITOR=…` prefixes, `git -C` and `/bin/rm`. `curl … \| sh -s` went unflagged | #18 |
| Prompt-injection defences | 4 | `planFreeze` call limits were not enforced across parallel calls. Replanning after untrusted input was allowed unless `ruleOfTwo` was installed. Quarantine errors echoed attacker text. The monitor truncated input before reaching later fields | #18 |
| Core loop and context | 10 | A denied tool still ran when the hook also stopped the session. Steers were lost at compaction. `max_tokens` continuations kept only the last chunk. An abort during summarization could report `completed` | #12 |
| Outer loop and git | 4 + 1 confirmed | Tasks the agent ticked itself counted as done. A rollback destroyed uncommitted user work. Checkpoint branches were reset | #14 |
| Eval isolation | 3 | The agent could plant `reward.txt` before the hidden tests ran. Timed-out graders kept running. Multi-line TOML arrays were misparsed | #14 |
| Orchestration | 5 + 3 confirmed | A task-board claim was lost during a slow gate, then completed anyway. Subagent budgets were ignored without a parent pool. The router picked the wrong route from free-text output | #17 |
| Provider API contracts | 6 + 1 confirmed | **Unknown models fell back to the Claude profile and sent `reasoning_effort: high`, which OpenAI rejects for gpt-4.1/4o.** Haiku 5.5 was missing from the capability table, so it was sent `temperature` (400). `display: 'updates'` went without its beta. `retry-after` was ignored | #22 |
| Compose and telemetry | 4 | Risk hints took read-only blueprints out of plan mode. The LLM designer crashed instead of repairing. The OTel cache-write attribute name was wrong | #22 |
| Integrations | 10 | **`web_fetch` deleted any element whose class contained "hidden"**, so Tailwind's `overflow-hidden` emptied whole pages. A read-only memory scope was writable. Symlinked skills were skipped | #20 |
| Engines and overlays | 6 + 2 confirmed | CLI outer-loop reports showed no root session. Codex trajectories were shifted. Orphan grandchildren turned successful runs into timeouts. Generated overlays ignored the kill file, plan mode and wall-clock limits | #21 |
| Local-model robustness (from live runs) | 5 | Replies overflowed small windows and stalled for 15 minutes. "Request was aborted." hid timeouts. Ollama's `reasoning` field was dropped. Unfinished trials were reported as passes | #7, #8 |
| Eval methodology | 4 | No multiplicity correction. No statement of the smallest detectable effect. Suites had no no-op/oracle validation (which caught two broken tasks). Failure analysis printed "1200%" | #9, #10, #11 |

## What the audit says about the design

- **The weak points were where components meet.** Most verification bypasses came from two correct components interacting badly: a budget wrap-up switched off a gate, a goal tracker stopped the session before the gate ran, and an outer loop reused plugin state. Each component had passing unit tests; the bugs appeared only when components were composed. The fix was to give per-session state its own lifetime and to make "completed" mean "the verifiers passed at stop", whichever component ends the run.
- **Shell analysis is defence in depth.** Each bypass fixed above has relatives that are not covered (paths built from variables, interpreter one-liners, `find -delete`). The sandbox is the boundary, and the sandbox had a real escape. The escape was in git metadata: agents work in git repositories and the host runs git on them, so `.git` is a channel from the agent to the host.
- **Live runs found the bugs that matter to users.** The context overflow, the timeout reporting, unfinished trials counted as passes, and the false repetition flag were all invisible to scripted tests. Each surfaced within the first night of real use.

## Gaps that remain

These are listed in the PRs and repeated here:
- **Shell analysis** cannot see variable-built paths, interpreters or archive extraction.
- **Sandbox:** `.git` in subdirectories and in-progress rebase todo files are not protected.
- **Realpath and case checks** use the host filesystem, so they don't apply to Docker or remote environments.
- **Monitor:** a payload placed in the elided middle of a very long string is not seen.
- **`bestOfN`:** without `env`, file and command verifiers can't check candidates. It now warns instead of failing silently.
