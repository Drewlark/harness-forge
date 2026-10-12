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

