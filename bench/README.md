# Harness experiment

Does harness-run verification stop an agent from reporting "done" when it isn't? The hypotheses, arms, metrics and analysis are fixed in [`PROTOCOL.md`](PROTOCOL.md), written before any paid run. The results are in [`RESULTS.md`](RESULTS.md) and summarized in the [main README](../README.md#measuring-the-central-claim).

| File | Purpose |
|---|---|
| [`arms.ts`](arms.ts) | the three arms: A bare, B prompted, C harness |
| [`tasks/`](tasks/) | 16 tasks: `instruction.md`, starting `files/`, `hidden/grade.mjs`, reference `solution/` |
| [`validate.ts`](validate.ts) | checks every task without a model |
| [`run.ts`](run.ts) | runs the experiment through OpenRouter; resumable, budget-capped |
| [`analyze.ts`](analyze.ts) | the preregistered statistics, as Markdown |
| [`../test/bench.test.ts`](../test/bench.test.ts) | scripted agents showing the grading catches false "done", false "impossible" and test edits |

## Reproduce

Requires Node ≥23.6 and an OpenRouter key, either in `OPENROUTER_API_KEY` or, in a Claude Code cloud environment, as a network secret for `openrouter.ai`.

```bash
node bench/validate.ts                                   # task suite checks, free
node bench/run.ts --dry --models dry/model --trials 1 --out /tmp/dry.jsonl   # pipeline check, free

# Pilot: infrastructure and cost only, not analyzed
node bench/run.ts --tasks 04-fix-pagination,15-impossible-median --trials 1 --budget 0.5 --out bench/results/pilot.jsonl

# Main run (resumable: rerun the same command after an interruption)
node bench/run.ts --trials 3 --budget 8 --out bench/results/main.jsonl
node bench/analyze.ts bench/results/main.jsonl
```

Each run's full event journal is saved, gzipped, next to its results file (`bench/results/main-transcripts/` for the main run).
