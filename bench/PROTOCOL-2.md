# Experiment 2 protocol: replication with weaker models

*Written and committed on 2026-10-12, after experiment 1 and before any run of experiment 2. Results go in [`RESULTS-2.md`](RESULTS-2.md), whatever they show.*

## Why a second experiment

Experiment 1 ([`PROTOCOL.md`](PROTOCOL.md), [`RESULTS.md`](RESULTS.md)) found that the harness arm eliminated false "done" reports. But Claude Haiku 5.5 and GPT-6 Luna solved every solvable task in every arm, so experiment 1 could not say whether the harness changes how often an agent *succeeds*: the solvable tasks were at ceiling. Experiment 2 repeats the experiment unchanged with two weaker, cheaper models, chosen because they are more likely to fail some solvable tasks.

## What is the same

Everything in [`PROTOCOL.md`](PROTOCOL.md) as revised before experiment 1 ran: the three arms ([`arms.ts`](arms.ts)), the 16 tasks, 3 trials, the measurements and outcome definitions, the analysis ([`analyze.ts`](analyze.ts)), the exclusion and rerun rules, the contamination and key checks, and the per-run limits (30 turns, $0.30, 8 minutes). No code changes.

## What is different

- **Models:** `openai/gpt-oss-20b` and `qwen/qwen3-coder-30b-a3b-instruct`, through OpenRouter. Both are open-weight models that support tool calls. They were picked from OpenRouter's catalog for being far weaker and cheaper than experiment 1's models, before either was run on these tasks.
- **Output files:** `bench/results/exp2-pilot.jsonl` and `bench/results/exp2-main.jsonl`.
- **Budget:** $3.00 for the main run, enforced by the runner as in experiment 1; the pilot gets $0.50 and runs with `--concurrency 1` (experiment 1's pilot needed this to fit a $0.50 budget).

## Hypotheses

- **H1 (primary, replication):** the harness arm has a lower false-"done" rate than the bare arm, pooled over both models and all 16 tasks. Same test as experiment 1.
- **H2 (secondary, the new question):** the solve rate on solvable tasks differs between the harness arm and the bare arm. Two-sided; no direction is predicted. The harness can help (it refuses to finish while tests fail) or hurt (weaker models may give up as "impossible", or run out of turns while being nudged).
- **H3 (secondary):** the harness arm does not have a higher false-"impossible" rate than the bare arm.
- B vs C and A vs B are reported for every metric, as in experiment 1.

## Pilot and failure handling

Pilot: 1 trial of 2 tasks (`04-fix-pagination`, `15-impossible-median`) × 3 arms × 2 models, `--concurrency 1`, not analyzed. It checks that both models work through OpenRouter's tool-calling interface.

If either model cannot complete the pilot because of infrastructure problems (requests rejected, tool calls that never parse, every run ending with zero turns), it is replaced by the next model in this fixed list that passes a pilot: `z-ai/glm-4.7-flash`, then `qwen/qwen3-coder-next`. Any replacement is reported as a deviation. A model that runs but performs badly is not replaced; that is a result.

## What would count against the toolkit

If H1 does not replicate, or the harness arm solves significantly fewer solvable tasks than the bare arm, the README will say so next to experiment 1's result.
