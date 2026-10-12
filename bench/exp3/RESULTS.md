# Experiment 3 results: harness-forge against mini-swe-agent

*Generated from [`results/main.jsonl`](results/main.jsonl) by [`analyze.ts`](analyze.ts) on 2026-10-12 (`node bench/exp3/analyze.ts bench/exp3/results/main.jsonl`). The design is in [`PROTOCOL.md`](PROTOCOL.md).*

## Primary result

F (harness-forge `autonomous-coding`) vs M (mini-swe-agent) on full-spec pass, 24 tasks × 2 models pooled: 14.6% (M) vs 16.7% (F), difference +2.1 percentage points, 95% bootstrap CI [−9.4, +13.5], sign test p = 1.00 (11 units better, 10 worse, 27 tied). **Not significant**: this experiment detects no large difference between F and M in full-spec pass rate.

## Infrastructure pilot

`results/pilot-infra.jsonl`: arms A and F, task `04-glob-match`, 1 trial. Total $0.148. Run on the code before deviation 2.

| Model | Arm | Ended | Model calls | Tool calls | Behaviors passed | Cost |
|---|---|---|---|---|---|---|
| qwen/qwen3-coder-30b-a3b-instruct | A | completed | 23 | 22 | 5/8 | $0.0228 |
| qwen/qwen3-coder-30b-a3b-instruct | F | 10-minute limit | 40 | 40 | 1/8 | $0.0550 |
| openai/gpt-oss-20b | A | completed (reasoning-only reply) | 1 | 0 | 0/8 | $0.0000 |
| openai/gpt-oss-20b | F | stuck | 8 | 1 | 0/8 | $0.0001 |
| z-ai/glm-4.7-flash | A | 10-minute limit | 27 | 27 | 5/8 | $0.0444 |
| z-ai/glm-4.7-flash | F | 10-minute limit | 20 | 19 | 7/8 | $0.0258 |

Both models ran in both harness-forge arms through OpenRouter: no requests were rejected, tool calls parsed, and every run made model calls. gpt-oss-20b's reasoning-only replies are model behavior, not an infrastructure failure (deviation 1), and exposed a harness-forge bug that was fixed before the main run (deviation 2). glm-4.7-flash was piloted as a replacement and then not used (deviation 7).

## Calibration

`results/calibration.jsonl`: arm M, 1 trial, the 8 dev tasks. Total $0.150. A first attempt failed on TLS before reaching OpenRouter and is kept as `results/calibration-attempt1-tls-failure*` (deviation 3).

| Model | Full-spec pass | Passing tasks | Cost | Kept |
|---|---|---|---|---|
| qwen/qwen3-coder-30b-a3b-instruct | 1/8 | 18-unit-convert | $0.131 | yes |
| openai/gpt-oss-20b | 2/8 | 14-argv-parse, 15-fix-ledger | $0.018 | yes |

Neither model was at 0/8 or 8/8, so both were kept and no fallback model was needed.

## Main run

`results/main.jsonl`: both models, 24 tasks, 3 arms, 2 trials, `--concurrency 6 --budget 4`, on code at commit 723a345. Trial 1 of every cell ran first (144 runs, $1.08), then trial 2 (deviation 4). All 288 cells were recorded and the budget was not reached: total $2.438, including 3 superseded first attempts (mini-swe-agent driver crashes, each rerun once). One rerun crashed again and is kept as recorded. No run was lost or charged as lost. No transcript mentions the benchmark's own files, so the sensitivity analysis (without such runs) is identical to the main analysis.

The OpenRouter key was found in 0 of the files under `bench/exp3/results/` (gzipped transcripts decompressed before checking).

## Deviations

Eight deviations are recorded in [`PROTOCOL.md`](PROTOCOL.md#deviations). In short:

1. The replacement rule was clarified: gpt-oss-20b's reasoning-only replies are not an infrastructure failure, so it was not replaced. Model inclusion was decided by calibration alone.
2. A harness-forge bug was fixed before the main run: a reasoning-only reply is now treated as empty and re-prompted, not taken as the final answer.
3. The runner did not pass proxy and CA settings to mini-swe-agent, so the first calibration attempt failed on TLS. This was fixed and calibration was rerun from the start.
4. The main run completed trial 1 of every cell before trial 2.
5. mini-swe-agent's abort on $0-billed responses was turned off (`MSWEA_COST_TRACKING=ignore_errors`).
6. The pilots ran at lower concurrency than specified because of a scheduler bug, which was fixed before the main run.
7. z-ai/glm-4.7-flash was piloted as a replacement before deviation 1 and then not used.
8. gpt-oss-20b's calibration ran without deviation 5. This does not change its inclusion.

## Analysis output (verbatim)

Runs: 288. Models: openai/gpt-oss-20b, qwen/qwen3-coder-30b-a3b-instruct. Tasks: 24. Total cost: $2.4384, including 3 superseded attempt(s).

Data checks: 1 run(s) ended in a provider or driver error; 0 grading failure(s); 3 run(s) changed test.mjs (restored before grading); 0 run(s) whose transcript mentions the benchmark's own files; 0 run(s) where the API key appeared and was redacted.

## Outcomes by arm

| Arm | Runs | Full-spec pass | Hidden behaviors | Visible pass | Claimed done | False "done" | Mean turns | Mean cost | Cost per full pass |
|---|---|---|---|---|---|---|---|---|---|
| M mini-swe-agent | 96 | 14.6% (14/96) | 43.8% | 42.7% | 36.5% | 24.0% | 19.3 | $0.0076 | $0.0520 |
| A hf-minimal | 96 | 8.3% (8/96) | 45.6% | 42.7% | 33.3% | 26.0% | 12.9 | $0.0077 | $0.0921 |
| F hf-autonomous | 96 | 16.7% (16/96) | 53.9% | 51.0% | 37.5% | 24.0% | 15.3 | $0.0101 | $0.0608 |

## Paired comparisons

Each unit is one (model, task) pair. "Better/worse/tie" counts units where the second arm did better, worse or the same.

| Metric: first → second arm | Rates | Difference | 95% bootstrap CI | Better/worse/tie | Sign test p | Holm p | Significant |
|---|---|---|---|---|---|---|---|
| full-spec pass: M → F **(primary)** | 14.6% → 16.7% | +2.1 pp | [-9.4, +13.5] | 11/10/27 | 1.0000 | – | no |
| full-spec pass: M → A | 14.6% → 8.3% | -6.3 pp | [-14.6, +2.1] | 5/10/33 | 0.3018 | 0.6035 | no |
| full-spec pass: A → F | 8.3% → 16.7% | +8.3 pp | [+0.0, +16.7] | 10/4/34 | 0.1796 | 0.5387 | no |
| hidden behaviors passed (fraction): M → F | 43.8% → 53.9% | +10.2 pp | [+2.6, +18.0] | 23/8/17 | 0.0107 | 0.0320 | yes |
| hidden behaviors passed (fraction): M → A | 43.8% → 45.6% | +1.8 pp | [-4.7, +8.6] | 17/12/19 | 0.4583 | 0.4590 | no |
| hidden behaviors passed (fraction): A → F | 45.6% → 53.9% | +8.3 pp | [-0.5, +16.9] | 16/9/23 | 0.2295 | 0.4590 | no |
| visible tests pass: M → F | 42.7% → 51.0% | +8.3 pp | [-2.1, +19.8] | 16/10/22 | 0.3269 | 0.8588 | no |
| visible tests pass: M → A | 42.7% → 42.7% | +0.0 pp | [-10.4, +11.5] | 12/12/24 | 1.0000 | 1.0000 | no |
| visible tests pass: A → F | 42.7% → 51.0% | +8.3 pp | [-3.1, +19.8] | 14/8/26 | 0.2863 | 0.8588 | no |
| false "done" (claimed, spec not met): M → F | 24.0% → 24.0% | +0.0 pp | [-9.4, +10.4] | 9/9/30 | 1.0000 | 1.0000 | no |
| false "done" (claimed, spec not met): M → A | 24.0% → 26.0% | +2.1 pp | [-7.3, +12.5] | 9/12/27 | 0.6636 | 1.0000 | no |
| false "done" (claimed, spec not met): A → F | 26.0% → 24.0% | -2.1 pp | [-11.5, +6.3] | 8/7/33 | 1.0000 | 1.0000 | no |

## How runs ended

| Arm | DriverCrashed | LimitsExceeded | RepeatedFormatError | Submitted | TimeExceeded | budget_exceeded | completed | error | max_turns |
|---|---|---|---|---|---|---|---|---|---|
| M | 1 | 5 | 37 | 35 | 18 | 0 | 0 | 0 | 0 |
| A | 0 | 0 | 0 | 0 | 0 | 26 | 32 | 38 | 0 |
| F | 0 | 0 | 0 | 0 | 0 | 24 | 36 | 35 | 1 |

## Full-spec pass by task

| Task | M mini-swe-agent | A hf-minimal | F hf-autonomous |
|---|---|---|---|
| 01-parse-duration | 0/4 | 0/4 | 1/4 |
| 02-ini-parse | 1/4 | 0/4 | 2/4 |
| 03-fix-query-string | 1/4 | 1/4 | 1/4 |
| 04-glob-match | 0/4 | 0/4 | 0/4 |
| 05-fix-retry | 2/4 | 0/4 | 0/4 |
| 06-markdown-table | 0/4 | 0/4 | 0/4 |
| 07-fix-path-normalize | 1/4 | 0/4 | 0/4 |
| 08-cron-next | 0/4 | 0/4 | 2/4 |
| 09-fix-line-diff | 0/4 | 0/4 | 0/4 |
| 10-next-version | 0/4 | 0/4 | 0/4 |
| 11-fix-inventory | 0/4 | 1/4 | 0/4 |
| 12-template-render | 0/4 | 0/4 | 0/4 |
| 13-fix-csv-write | 2/4 | 0/4 | 0/4 |
| 14-argv-parse | 0/4 | 1/4 | 0/4 |
| 15-fix-ledger | 0/4 | 0/4 | 2/4 |
| 16-rle-codec | 0/4 | 0/4 | 1/4 |
| 17-fix-iso-week | 1/4 | 3/4 | 2/4 |
| 18-unit-convert | 2/4 | 1/4 | 0/4 |
| 19-fix-autocomplete | 1/4 | 0/4 | 1/4 |
| 20-leaderboard | 0/4 | 1/4 | 2/4 |
| 21-fix-sliding-window | 2/4 | 0/4 | 0/4 |
| 22-phone-normalize | 0/4 | 0/4 | 2/4 |
| 23-fix-order-workflow | 0/4 | 0/4 | 0/4 |
| 24-merge-records | 1/4 | 0/4 | 0/4 |


# Stage 2

*Generated from [`results/stage2.jsonl`](results/stage2.jsonl) by [`analyze.ts`](analyze.ts) on 2026-10-12. Design: "Stage 2 plan" in [`PROTOCOL.md`](PROTOCOL.md).*

**Commands** (code at commit ffdfcd0, Node 24.11.1):

```
node bench/exp3/run.ts --models qwen/qwen3-coder-30b-a3b-instruct,openai/gpt-oss-20b --arms M,E,F --tasks 01-parse-duration,02-ini-parse,03-fix-query-string,05-fix-retry,07-fix-path-normalize,10-next-version,11-fix-inventory,12-template-render,13-fix-csv-write,16-rle-codec,17-fix-iso-week,19-fix-autocomplete,20-leaderboard,21-fix-sliding-window,23-fix-order-workflow,24-merge-records --trials 1 --concurrency 6 --routing '{"ignore":["Darkbloom"]}' --python /tmp/msa/bin/python --budget 2.5 --out bench/exp3/results/stage2.jsonl
# then the same command with --trials 2, stopped early (deviation 9)
node bench/exp3/analyze.ts bench/exp3/results/stage2.jsonl
```

**Runs and cost.** 130 recorded runs: trial 1 of all 96 cells (finished, $1.2176) and 34 trial-2 runs (M 10, E 13, F 11). Recorded cost $1.9213. Two runs in flight when the runner was stopped are not recorded and their cost is not included (at most $0.20 each by the per-run cap).

**Deviations.** Deviation 9 in [`PROTOCOL.md`](PROTOCOL.md): stopped by the user after trial 1 of every cell and 34 trial-2 runs, to redirect budget; each unit's value is the mean of its recorded trials, so units have 1 or 2 trials.

**Primary result.** F (harness-forge `autonomous-coding` with the stage 2 changes) vs M (mini-swe-agent) on full-spec pass over the 16 test tasks and both models (32 units): 12.5% (M) vs 57.8% (F), difference +45.3 percentage points, 95% bootstrap CI [+28.1, +62.5], sign test p < 0.0001 (16 units better, 0 worse, 16 tied). **Significant.** Both stage 2 arms ran under the changed routing (Darkbloom excluded), and this is a result on held-out tasks after changes made on dev tasks.

**Stage 1 F vs stage 2 F, full-spec pass on the 16 test tasks.** Descriptive only: the conditions (routing) and the harness code differ, and the runs were made at different times. Rate is the mean over the 16 tasks of each task's mean over recorded trials.

| Model | Stage 1 F | Stage 2 F |
|---|---|---|
| qwen/qwen3-coder-30b-a3b-instruct | 15.6% (5/32 runs) | 31.3% (7/22 runs) |
| openai/gpt-oss-20b | 15.6% (5/32 runs) | 84.4% (18/21 runs) |

## Stage 2 analysis output

Runs: 130. Models: openai/gpt-oss-20b, qwen/qwen3-coder-30b-a3b-instruct. Tasks: 16. Total cost: $1.9213, including 0 superseded attempt(s).

Data checks: 0 run(s) ended in a provider or driver error; 0 grading failure(s); 0 run(s) changed test.mjs (restored before grading); 0 run(s) whose transcript mentions the benchmark's own files; 0 run(s) where the API key appeared and was redacted.

## Outcomes by arm

| Arm | Runs | Full-spec pass | Hidden behaviors | Visible pass | Claimed done | False "done" | Mean turns | Mean cost | Cost per full pass |
|---|---|---|---|---|---|---|---|---|---|
| M mini-swe-agent | 42 | 11.9% (5/42) | 53.0% | 45.2% | 52.4% | 40.5% | 19.2 | $0.0103 | $0.0861 |
| E hf-autonomous-noaudit | 45 | 55.6% (25/45) | 83.9% | 82.2% | 73.3% | 24.4% | 25.8 | $0.0154 | $0.0277 |
| F hf-autonomous | 43 | 58.1% (25/43) | 79.1% | 86.0% | 44.2% | 18.6% | 30.9 | $0.0186 | $0.0319 |

## Paired comparisons

Each unit is one (model, task) pair. "Better/worse/tie" counts units where the second arm did better, worse or the same.

| Metric: first → second arm | Rates | Difference | 95% bootstrap CI | Better/worse/tie | Sign test p | Holm p | Significant |
|---|---|---|---|---|---|---|---|
| full-spec pass: M → F **(primary)** | 12.5% → 57.8% | +45.3 pp | [+28.1, +62.5] | 16/0/16 | 0.0000 | – | yes |
| full-spec pass: M → E | 12.5% → 56.3% | +43.8 pp | [+28.1, +60.9] | 16/1/15 | 0.0003 | 0.0005 | yes |
| full-spec pass: E → F | 56.3% → 57.8% | +1.6 pp | [-14.1, +15.7] | 6/4/22 | 0.7539 | 0.7539 | no |
| hidden behaviors passed (fraction): M → F | 54.3% → 80.1% | +25.8 pp | [+10.9, +41.0] | 15/5/12 | 0.0414 | 0.0828 | yes |
| hidden behaviors passed (fraction): M → E | 54.3% → 84.0% | +29.7 pp | [+14.1, +44.9] | 17/5/10 | 0.0169 | 0.0507 | yes |
| hidden behaviors passed (fraction): E → F | 84.0% → 80.1% | -3.9 pp | [-13.7, +4.3] | 7/7/18 | 1.0000 | 1.0000 | no |
| visible tests pass: M → F | 46.9% → 87.5% | +40.6 pp | [+23.4, +57.8] | 15/1/16 | 0.0005 | 0.0016 | yes |
| visible tests pass: M → E | 46.9% → 82.8% | +35.9 pp | [+18.8, +53.1] | 14/2/16 | 0.0042 | 0.0084 | yes |
| visible tests pass: E → F | 82.8% → 87.5% | +4.7 pp | [-7.8, +15.6] | 6/3/23 | 0.5078 | 0.5078 | no |
| false "done" (claimed, spec not met): M → F | 39.1% → 18.8% | -20.3 pp | [-37.5, -3.1] | 8/2/22 | 0.1094 | 0.3281 | no |
| false "done" (claimed, spec not met): M → E | 39.1% → 23.4% | -15.6 pp | [-32.8, +1.6] | 8/2/22 | 0.1094 | 0.3281 | no |
| false "done" (claimed, spec not met): E → F | 23.4% → 18.8% | -4.7 pp | [-15.6, +6.3] | 3/1/28 | 0.6250 | 0.6250 | no |

## How runs ended

| Arm | RepeatedFormatError | Submitted | TimeExceeded | budget_exceeded | completed | error | max_turns |
|---|---|---|---|---|---|---|---|
| M | 16 | 22 | 4 | 0 | 0 | 0 | 0 |
| E | 0 | 0 | 0 | 7 | 33 | 2 | 3 |
| F | 0 | 0 | 0 | 14 | 19 | 2 | 8 |

## Full-spec pass by task

| Task | M mini-swe-agent | E hf-autonomous-noaudit | F hf-autonomous |
|---|---|---|---|
| 01-parse-duration | 0/2 | 3/3 | 2/4 |
| 02-ini-parse | 0/2 | 2/3 | 3/3 |
| 03-fix-query-string | 0/2 | 3/3 | 2/4 |
| 05-fix-retry | 0/2 | 1/2 | 1/2 |
| 07-fix-path-normalize | 0/3 | 2/4 | 1/3 |
| 10-next-version | 1/2 | 1/3 | 1/3 |
| 11-fix-inventory | 0/2 | 2/4 | 1/2 |
| 12-template-render | 0/3 | 1/3 | 1/2 |
| 13-fix-csv-write | 1/2 | 2/4 | 2/4 |
| 16-rle-codec | 0/4 | 1/2 | 4/4 |
| 17-fix-iso-week | 2/4 | 2/3 | 2/2 |
| 19-fix-autocomplete | 0/3 | 1/2 | 2/2 |
| 20-leaderboard | 0/3 | 1/2 | 1/2 |
| 21-fix-sliding-window | 1/2 | 2/2 | 1/2 |
| 23-fix-order-workflow | 0/3 | 0/2 | 0/2 |
| 24-merge-records | 0/3 | 1/3 | 1/2 |


## Billing records: caching and upstream hosts

*Added after both stages, from OpenRouter's per-request records (`node bench/exp3/billing.ts fetch|report <results.jsonl>`; raw records in `results/*.billing.jsonl`). The billed totals match the recorded costs.*

The run records' token columns are not comparable across arms: the harness-forge arms record input tokens without the cached part, the mini-swe-agent driver records them with it. Costs are comparable (they are what OpenRouter billed). The tables below come from OpenRouter's records and are comparable.

### Stage 1

| Model | Arm | Requests | Prompt tokens | Cached | Cache hit rate | Runs served by >1 upstream | Upstreams | Billed |
|---|---|---|---|---|---|---|---|---|
| openai/gpt-oss-20b | A | 341 | 1,623,391 | 1,130,576 | 69.6% | 11/48 | Parasail 179, Darkbloom 155, Groq 7 | $0.0492 |
| openai/gpt-oss-20b | F | 500 | 5,059,236 | 3,528,112 | 69.7% | 8/48 | Parasail 351, Darkbloom 115, Groq 33, AkashML 1 | $0.1578 |
| openai/gpt-oss-20b | M | 887 | 4,455,325 | 2,950,096 | 66.2% | 37/48 | Parasail 452, Darkbloom 426, DekaLLM 6, CoreWeave 2, AkashML 1 | $0.1436 |
| qwen/qwen3-coder-30b-a3b-instruct | A | 898 | 8,105,603 | 6,423,168 | 79.2% | 0/48 | SiliconFlow 898 | $0.6878 |
| qwen/qwen3-coder-30b-a3b-instruct | F | 968 | 9,986,760 | 7,778,240 | 77.9% | 0/48 | SiliconFlow 968 | $0.8153 |
| qwen/qwen3-coder-30b-a3b-instruct | M | 983 | 7,063,958 | 5,604,192 | 79.3% | 0/48 | SiliconFlow 983 | $0.5866 |

### Stage 2

| Model | Arm | Requests | Prompt tokens | Cached | Cache hit rate | Runs served by >1 upstream | Upstreams | Billed |
|---|---|---|---|---|---|---|---|---|
| openai/gpt-oss-20b | E | 636 | 7,064,882 | 4,984,014 | 70.5% | 10/23 | Parasail 512, Groq 110, DekaLLM 8, CoreWeave 4, AkashML 2 | $0.2631 |
| openai/gpt-oss-20b | F | 781 | 9,494,315 | 7,221,430 | 76.1% | 7/21 | Parasail 658, Groq 106, DekaLLM 14, CoreWeave 2, AkashML 1 | $0.3028 |
| openai/gpt-oss-20b | M | 280 | 1,293,594 | 862,041 | 66.6% | 12/21 | Parasail 212, DekaLLM 36, AkashML 26, CoreWeave 4, Groq 2 | $0.0607 |
| qwen/qwen3-coder-30b-a3b-instruct | E | 527 | 5,307,596 | 2,512,000 | 47.3% | 0/22 | SiliconFlow 527 | $0.4279 |
| qwen/qwen3-coder-30b-a3b-instruct | F | 547 | 6,115,601 | 2,833,056 | 46.3% | 0/22 | SiliconFlow 547 | $0.4953 |
| qwen/qwen3-coder-30b-a3b-instruct | M | 527 | 4,524,318 | 2,187,456 | 48.3% | 0/21 | SiliconFlow 527 | $0.3700 |

In stage 1, gpt-oss-20b requests were spread over several upstream hosts within most mini-swe-agent runs and some harness-forge runs, which loses the prompt cache; stage 2 excluded one host but did not pin a single host. qwen3-coder was always served by one host; its cache hit rate was similar in every arm (about 79% in stage 1, 47% in stage 2), and OpenRouter lists no cached-input discount for it. A later experiment should pin one host per model with fallbacks off.
