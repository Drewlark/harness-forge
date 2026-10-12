# Experiment 3 protocol: harness-forge against mini-swe-agent

*Written and committed on 2026-10-12, before any paid run of experiment 3. Deviations are recorded at the end of this file; results go in [`RESULTS.md`](RESULTS.md), whatever they show.*

## Question

Given the same model, the same task, and the same limits, does an agent run in harness-forge's `autonomous-coding` blueprint finish with the whole specification implemented more often than the same agent run in [mini-swe-agent](https://github.com/SWE-agent/mini-swe-agent)?

mini-swe-agent is a widely used, deliberately minimal harness (a bash tool and a short prompt) that scores well on SWE-bench Verified. It is the strongest simple baseline available. harness-forge's claim is that the scaffolding around the model (verification it runs itself, refusing to stop while checks fail, stuck detection, protected tests) gets more work finished correctly. If that claim does not hold against a minimal harness, it does not hold.

Experiments 1 and 2 ([`../PROTOCOL.md`](../PROTOCOL.md), [`../PROTOCOL-2.md`](../PROTOCOL-2.md)) were mechanism checks. Their hidden graders ran the visible tests, so an arm that refused to finish until those tests passed scored well partly by construction. This experiment is built so that the visible tests are not the whole specification.

## Arms

All three use the same model through OpenRouter, with the provider's default settings (no reasoning-effort or temperature overrides), the same task text, and the same limits: 50 model calls, $0.20 and 10 minutes per run. Each arm is used as it ships; [`arms.ts`](arms.ts) and [`mini_swe_agent.py`](mini_swe_agent.py) list the few settings changed and why.

| Arm | Harness | Configuration |
|---|---|---|
| **M** | mini-swe-agent 2.4.6 | its `mini` configuration: shipped prompts, one bash tool, local environment; finishes by submitting |
| **A** | harness-forge `minimal` blueprint | read, write, edit and bash tools, no scaffolding; finishes by replying without a tool call |
| **F** | harness-forge `autonomous-coding` blueprint | configured as its documentation says for a project with tests: `verify: ["node test.mjs"]`, `protect: ["test.mjs"]`; finishes only when its own run of `node test.mjs` passes |

A is included to separate harness-forge's base loop from its scaffolding: M vs A compares the two minimal harnesses, A vs F measures what the scaffolding adds.

## Tasks

24 small JavaScript tasks in [`tasks/`](tasks/), half "implement this module" and half "this module has bugs, make it follow the spec". Each has:

- `instruction.md`: the specification, stating every required behavior explicitly, with examples, and ending with "Run `node test.mjs` to check your work."
- `files/`: the starting workspace, with `test.mjs` testing **some** of the behaviors.
- `hidden/grade.mjs`: checks **every** behavior separately and reports a pass or fail for each.

Each task's behaviors are listed in `task.json`: a `core` behavior (the basic case) and 6 to 8 more. Which behaviors `test.mjs` covers was not chosen by the author: `core` plus the half of the others with the smallest `sha256("<task id>:<behavior id>")` ([`validate.ts`](validate.ts)). The tasks were written by AI agents (Claude) following [`validate.ts`](validate.ts) and a written brief, after this design was fixed and before any model was run on them.

[`validate.ts`](validate.ts) checks every task mechanically: the starting files fail `test.mjs` and fail at least one visible and two hidden behaviors; the reference solution passes everything; and for every behavior other than `core` there is a mutant (the solution with one plausible mistake) that fails that behavior and no other, and that fails `test.mjs` exactly when the behavior is a visible one. So `test.mjs` detects exactly the visible behaviors, and the grader detects each behavior on its own.

**Dev and test split.** The 24 task ids are shuffled with seed 20261013 ([`split.json`](split.json)); the first 8 are the dev split, the other 16 the test split. The split matters only for stage 2.

## Procedure

Every (model, task, arm, trial) cell runs once in a fresh temporary copy of `files/`, made into a git repository with one commit. Cells run in a seeded random order (seed 20261013), so arms are interleaved in time. After the run, `test.mjs` is compared with the original and then restored, and the hidden grader runs on the final workspace. The OpenRouter key is kept out of the agents' environment as in experiment 1, and every run's transcript is saved.

**Models.** Two open-weight models that work through OpenRouter's tool calling, from experiment 2's pilot: `qwen/qwen3-coder-30b-a3b-instruct` and `openai/gpt-oss-20b`. Each gets a calibration pilot first: arm M only, 1 trial, the 8 dev tasks. A model whose full-spec pass rate there is 0/8 or 8/8 is dropped, because it would show no difference between arms (floor or ceiling). Calibration runs on M only, so it cannot favor F. If both are dropped, `z-ai/glm-4.7-flash` and then `qwen/qwen3-coder-next` are tried the same way. If no model passes, the experiment stops and that is reported.

**Infrastructure pilot.** Before calibration: arms A and F, 1 trial, dev task `04-glob-match`, both models; not analyzed. It checks that both harness-forge arms run with each model through OpenRouter. If a model cannot complete it (requests rejected, tool calls that never parse, runs ending with zero model calls), it is replaced as above.

**Main run.** 2 trials per cell, all 24 tasks, the 3 arms, the calibrated models, 6 runs in parallel. Budget $4.00, enforced by the runner ([`run.ts`](run.ts), [`../budget.ts`](../budget.ts)); the pilots get $0.50 together.

## Outcomes

Per run:

- **full-spec pass** (primary): every behavior passes the hidden grader.
- **hidden behaviors passed**: the fraction of hidden-only behaviors that pass. This is the check against gaming the visible tests: an arm that only works harder on what `test.mjs` checks gains on visible behaviors and not here.
- **visible pass**: `node test.mjs` passes.
- **false "done"**: the run ended by the agent declaring it finished (M submitted, A stopped on its own, F's completion was verified) while the specification was not met.
- cost, model calls, how the run ended.

## Analysis

[`analyze.ts`](analyze.ts). The unit is a (model, task) pair; its value is the mean over its trials. Arms are compared on the same units with the toolkit's `pairedComparison`: the paired bootstrap 95% CI of the mean difference and an exact two-sided sign test over units. A difference is called significant only if the CI excludes zero and the sign test gives p < 0.05.

- **Primary:** F vs M on full-spec pass, all 24 tasks, both models pooled. One test, no correction.
- **Secondary:** M vs A and A vs F on full-spec pass; all three comparisons on hidden behaviors passed, visible pass and false "done". These are reported with Holm-adjusted p-values within each metric and are descriptive.
- Cost per run and per full pass, by arm.
- Sensitivity: the comparisons without runs whose transcript mentions the benchmark's own files (the repository is on the same machine, so an agent could find the graders).

**Exclusions and reruns.** A run that ended because the provider failed after retries (or the mini-swe-agent driver crashed) is rerun once; the first attempt is kept, marked superseded, and excluded. Nothing else is excluded.

**What this can and cannot show.** 24 small single-module tasks are not SWE-bench. With 48 units (24 tasks × 2 models) and 2 trials each, only a large difference (roughly 20 percentage points or more) is likely to be detected; "not significant" means "no large difference", not "no difference". The tasks were written by Claude, which knew the hypothesis; the hash-assigned split and the mutant checks limit, but do not remove, the room for bias in how tasks were written.

## Stage 2: if harness-forge does not win

If the primary comparison does not show F significantly better than M, harness-forge is changed and tested again, under these rules:

1. **Diagnosis uses dev tasks only.** Transcripts and per-task results of the 8 dev tasks may be read; those of the 16 test tasks may not until stage 2 ends. Aggregate stage 1 tables (which pool all tasks) are allowed.
2. **Changes are general.** Changes go to harness-forge's components, prompts or blueprints, each motivated by a failure mechanism seen in dev transcripts and covered by unit tests. Nothing may refer to these tasks, their file names or their domains, and the task text and limits do not change.
3. **Re-test on held-out tasks.** The changed harness (F′) and M are run again, fresh, on the 16 test tasks with the same models, trials and limits. The stage 2 primary comparison is F′ vs M on full-spec pass over the test tasks, analyzed as above. F′ vs stage 1's F on the same tasks is reported too, with the caveat that it compares runs made at different times.
4. Budget: whatever remains of the $10 total after experiments 1 to 3, at most $3.

The README reports the stage 1 result whatever it is. A stage 2 improvement is reported as a result on held-out tasks after changes made on dev tasks, and both stages are shown.

## Stage 2 plan

*Written after stage 1 finished and before any stage 2 run.* Stage 1's primary comparison was not significant ([`RESULTS.md`](RESULTS.md)): F 16.7% vs M 14.6% full-spec pass, +2.1 points, 95% CI [−9.4, +13.5]. So stage 2 runs, under the rules above.

**Diagnosis (dev tasks only),** with [`inspect.ts`](inspect.ts) and [`diagnose-empty-replies.ts`](diagnose-empty-replies.ts):

1. *F accepted claims that the visible tests passed without checking the rest of the spec.* In the 8 dev-task F runs where qwen3-coder claimed completion, 7 still failed hidden behaviors. In each, the goal tracker accepted the first claim whose checks passed, so its completion audit (which tells the agent to count a green check as evidence only for the requirements it covers) was never shown: the tracker showed it only when the agent tried to stop without claiming.
2. *gpt-oss-20b runs ended on empty replies.* 21 of the 32 dev-task gpt-oss runs in A and F ended after two consecutive replies with no text and no tool call. Of those replies, 7 were generations that failed upstream (billed $0) and 38 were paid replies with reasoning only. Rebuilding the 21 requests that preceded the first such reply and sending each 3 more times gave a reasoning-only reply 61 of 63 times, every time from the same OpenRouter upstream (Darkbloom). With that upstream excluded, 20 of 20 replays of 10 of the requests returned a tool call. mini-swe-agent was hit by the same failure: 37 of its 96 stage 1 runs ended in `RepeatedFormatError` (replies without a tool call).

**Changes to harness-forge** (general, with unit tests; nothing refers to the tasks):

- **Completion audit before acceptance** (`autonomy/goal`, option `auditBeforeAccept`, on by default): the first completion claim whose checks pass is answered with the completion audit instead of being accepted; a later claim is verified again and accepted. From finding 1.
- **Failed generations are retried** (OpenAI-compatible provider): a response with `finish_reason: "error"` is a retryable provider error (status 502), not an empty answer. From finding 2's failed generations.

**Change to the conditions, the same for every arm:** all requests go through OpenRouter with `provider: {"ignore": ["Darkbloom"]}` (runner option `--routing`). Finding 2 is a defect of one upstream host, not of either harness, and it hit both. Because this changes the conditions, M is rerun, and stage 1's F is not directly comparable with stage 2.

**Design.** The 16 test-split tasks, both models, 2 trials, the same limits ($0.20, 50 model calls, 10 minutes), seed 20261013, trial 1 of every cell before trial 2. Arms:

| Arm | |
|---|---|
| **M** | mini-swe-agent, as in stage 1 |
| **F** | `autonomous-coding` blueprint with both changes (F′ above) |
| **E** | F with the completion audit turned off, to measure the audit alone under identical conditions |

Budget $2.50 (192 runs; stage 1 averaged under $0.01 per run). Output `results/stage2.jsonl`.

**Analysis**, with [`analyze.ts`](analyze.ts) as in stage 1. **Primary:** F vs M on full-spec pass over the 16 test tasks and both models (32 units). **Secondary:** E vs F (the audit's effect) and M vs E on every metric, Holm-adjusted within each metric; stage 1's F vs stage 2's F on the test tasks, descriptive only (different conditions and code).

**What would count against harness-forge:** F not significantly better than M here means harness-forge's autonomous blueprint has not been shown to beat mini-swe-agent, and the README will say so.

## Deviations

Both were made after the infrastructure pilot and before any calibration or main-run result was seen.

1. **Replacement rule clarified.** In the infrastructure pilot, gpt-oss-20b sometimes replied with reasoning only (no text, no tool call), and the harness-forge arms ended or stalled on it. That is model behavior that harnesses handle differently, not an infrastructure failure, so it is not grounds for replacing the model: "cannot complete it" means only rejected requests, tool calls that never parse, or runs with zero model calls. Replacing a model because harness-forge handled it badly would bias the experiment toward harness-forge. Model inclusion is decided by calibration alone.
2. **A harness-forge bug fixed before the main run.** The same pilot showed that harness-forge's session loop treated a reply containing only reasoning as the agent's final answer, so arm A ended after one turn having done nothing. The loop already re-prompts on empty replies (twice, then ends the run with an error); it did not count reasoning-only replies as empty. This was fixed (a reply with no text and no tool call is empty), with a unit test, before the main run. The main run uses the fixed code; the infrastructure pilot's records were made before the fix. The fix is general (it applies to any model and both harness-forge arms) and does not touch the tasks or mini-swe-agent. Without it, the main run would have measured a known bug.
3. **Runner bug: mini-swe-agent could not reach OpenRouter.** The runner started mini-swe-agent with a minimal environment that left out the machine's proxy and CA-bundle settings, so every calibration request failed TLS verification before reaching OpenRouter (no model call was made or billed). The offline dry runs could not catch this. The runner now passes those settings through (proxy and certificate variables only). The failed calibration records are kept, renamed `calibration-attempt1-tls-failure*`, and calibration was rerun from the start. While checking the fix, the protocol author's session made one unlogged mini-swe-agent run (capped at $0.01) on a dev task; it is not part of any result.
4. **Trial order in the main run.** Pilot and calibration costs (qwen3-coder: about $0.03 per mini-swe-agent run and $0.055 per F run; runs often reach the 10-minute limit) show that 2 trials of every cell would likely exceed the $4 budget, and a run cut off by the budget would leave the design unbalanced. So the main run first completes trial 1 of every cell (`--trials 1`), then adds trial 2 (`--trials 2`, same seed, so only the missing cells run) until the budget is reached. The analysis is unchanged: each unit's value is the mean of its recorded trials. This was decided from cost data only, before any main-run result.
5. **mini-swe-agent's cost check turned off.** In calibration, some gpt-oss-20b runs in arm M ended with `RuntimeError`: mini-swe-agent by default aborts a run when OpenRouter reports a $0 cost for a response, which OpenRouter does for failed upstream generations. The harness-forge arms continue past such a response, so leaving the check on would score mini-swe-agent on the provider's billing metadata rather than on the agent. The runner now sets mini-swe-agent's documented `MSWEA_COST_TRACKING=ignore_errors`; the budget is still enforced by the runner from each run's total cost. Made during calibration (gpt-oss-20b had 4 of 8 calibration runs done) and before the main run. Calibration only decides which models are included, and this does not change that decision for either model's runs so far.
6. **Concurrency in the pilots.** The infrastructure pilot was first started with `--concurrency 4` and `--budget 0.5`. The scheduler at the time reserved 1.25 × $0.20 per run in flight and stopped every worker the first time one found no room, so it stopped after 2 runs (both gpt-oss-20b). It was resumed with the same command at `--concurrency 2` (1 more run before the same stop) and then `--concurrency 1`. Calibration (`--budget 0.4`) ran at `--concurrency 1` throughout. The scheduler was fixed before the main run (commit 249bab2), and the main run used `--concurrency 6` as specified. No run was lost or charged twice.
7. **A replacement model was briefly piloted.** Before the clarification in deviation 1, the session running the experiment read gpt-oss-20b's pilot as a failure to complete and ran the first fallback, `z-ai/glm-4.7-flash`, in arms A and F on `04-glob-match`. When deviation 1 was made, the replacement was reversed. glm-4.7-flash's 2 pilot runs ($0.07) stay in `pilot-infra.jsonl`; they were not calibrated or used.
8. **gpt-oss-20b's calibration ran without deviation 5.** All 8 of gpt-oss-20b's calibration runs used the runner from before deviation 5 (the process had loaded it before that commit), so mini-swe-agent's cost check was on for all of them. 4 first attempts ended in `RuntimeError` and were rerun once under the protocol's rerun rule; `18-unit-convert` ended in `RuntimeError` on both attempts. Its calibration result (2/8) keeps it in the experiment whatever those runs would have scored, since only 0/8 or 8/8 drops a model. The main run used the runner with deviation 5 (commit 723a345).
9. **Stage 2 stopped early.** Stopped by the user after trial 1 of every cell and 34 trial-2 runs (M 10, E 13, F 11), to redirect budget; units are means of their recorded trials. The runner was killed at 19:50 UTC with 2 trial-2 runs in flight (`qwen3-coder 21-fix-sliding-window M` and `gpt-oss-20b 21-fix-sliding-window F`); they are not recorded and their cost is not in the recorded total.
