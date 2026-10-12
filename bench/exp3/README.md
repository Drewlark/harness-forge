# Experiment 3: harness-forge against mini-swe-agent

Same model, same tasks, same limits: does harness-forge's `autonomous-coding` blueprint finish the whole specification more often than [mini-swe-agent](https://github.com/SWE-agent/mini-swe-agent)? The design, hypotheses and analysis are fixed in [`PROTOCOL.md`](PROTOCOL.md), written before any paid run. Results go in `RESULTS.md`.

| File | Purpose |
|---|---|
| [`arms.ts`](arms.ts) | arms A (`minimal` blueprint) and F (`autonomous-coding` blueprint) |
| [`mini_swe_agent.py`](mini_swe_agent.py) | arm M: runs mini-swe-agent 2.4.6 as it ships |
| [`tasks/`](tasks/) | 24 tasks: spec, starting files with partial tests, per-behavior hidden grader, reference solution, one mutant per behavior |
| [`grade-lib.mjs`](grade-lib.mjs) | the shared hidden grader: each behavior checked in its own process |
| [`validate.ts`](validate.ts) | checks every task without a model; computes the visible/hidden and dev/test splits |
| [`run.ts`](run.ts) | runs the experiment through OpenRouter; resumable, budget-capped |
| [`analyze.ts`](analyze.ts) | the preregistered statistics, as Markdown |
| [`../../test/bench-exp3.test.ts`](../../test/bench-exp3.test.ts) | pipeline tests with scripted agents |

## Reproduce

Requires Node ≥23.6, Python ≥3.10 and an OpenRouter key in `OPENROUTER_API_KEY`.

```bash
python3 -m venv /tmp/msa && /tmp/msa/bin/pip install -r bench/exp3/requirements.txt
node bench/exp3/validate.ts                                    # task checks, free
node bench/exp3/run.ts --dry --models dry/model --trials 1 --python /tmp/msa/bin/python --out /tmp/dry.jsonl

# Calibration pilot (arm M, dev tasks), then the main run
node bench/exp3/run.ts --models qwen/qwen3-coder-30b-a3b-instruct --arms M --trials 1 \
  --tasks "$(node -e 'console.log(require("./bench/exp3/split.json").dev.join(","))')" \
  --python /tmp/msa/bin/python --budget 0.5 --out bench/exp3/results/calibration.jsonl
node bench/exp3/run.ts --models <calibrated models> --trials 2 --python /tmp/msa/bin/python \
  --budget 4 --out bench/exp3/results/main.jsonl
node bench/exp3/analyze.ts bench/exp3/results/main.jsonl
```
