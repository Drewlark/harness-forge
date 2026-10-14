# Running harnesses on local models

harness-forge talks to any OpenAI-compatible server, so Ollama, LM Studio, llama.cpp's server and vLLM all work through the `openai-compatible` provider. Local models fail differently from hosted APIs: windows are small, generation is slow, and servers do not stop at a full window. This guide covers the settings that matter, using measurements from runs on an Apple M6 Mac mini (24 GB) with Ollama 0.40.

## Minimal spec

```bash
export OLLAMA_API_KEY=ollama          # any non-empty value; Ollama ignores it
hforge init autonomous-coding \
  --provider openai-compatible --base-url http://localhost:11434/v1 --api-key-env OLLAMA_API_KEY \
  --model gemma4:26b-nvfp4 --context-window 16384 --call-timeout-minutes 30 \
  --verify "npm test" --max-cost 0 --max-minutes 60 --out local.json
```

## Settings that matter

**Context window (`--context-window`).**
- Set it to what the server actually serves, for example `OLLAMA_CONTEXT_LENGTH` or a Modelfile's `num_ctx`. Without it the provider assumes 128k, and the context strategies never compact.
- With it set, the session keeps every request inside the window:
  - Each request's max output tokens is lowered to the room left, with a 5% margin.
  - When less than a quarter of the window remains for the reply, the session starts a new epoch.
- This matters more locally than on hosted APIs. When the window fills mid-reply, Ollama and llama.cpp do not stop: they drop the oldest tokens and keep generating. A thinking model can then run until something kills it.

**Per-call timeout (`--call-timeout-minutes`).**
- `providers/resilience` aborts a single model call after 15 minutes by default, which suits hosted APIs.
- A dense 27B model at about 11 tok/s produces only about 10k tokens in 15 minutes, and a long thinking turn can exceed that.
- Set the timeout from your measured speed. A timeout is reported as `model call timed out after …` and retried.

**One request at a time (`--concurrency 1` for evals).**
- A single-GPU server answers requests one by one. With several trials in flight, a trial's time limit counts the time spent waiting in the queue.
- Run evals with `--concurrency 1` and a `--trial-minutes` limit that fits the model's speed.

**Sampling parameters.**
- The OpenAI-compatible endpoint uses the server's defaults unless the request sets them.
- Community GGUF uploads often carry no sampling parameters, so they fall back to Ollama's generic defaults. Those are not the model vendor's recommendation.
- Check with `ollama show <model> --parameters`. Fix them in a Modelfile (`FROM …`, `PARAMETER temperature …`) and use the new tag.
- Qwen's thinking mode, for example, recommends temperature 0.6–1.0, top_p 0.95, top_k 20 and min_p 0.

**Thinking.**
- Ollama returns reasoning in a `reasoning` field, which the provider records as a thinking block.
- The provider does not send thinking back on later turns, as Qwen and Gemma recommend.
- `effort` maps to `reasoning_effort`, which Ollama uses to turn thinking on and set its level.

**Engine and quantization.**
- On Apple silicon, Ollama runs `-nvfp4`, `-mlx` and `-mxfp8` tags on its MLX engine, and GGUF tags on llama.cpp/Metal.
- A mixture-of-experts model reads only its active parameters for each token, so tokens per second depend far more on active size than on total size.

## Measured on an M6 Mac mini (24 GB)

The suite is [`examples/js-maintenance-suite`](../examples/js-maintenance-suite): 8 tasks × 2 trials, a 16k window, 30-minute trials, the `autonomous-coding` blueprint, one trial at a time.

| Model | Quantization / engine | Decode speed | Hidden tests passed | Finished cleanly | Median time per task | Output tokens |
|---|---|---|---|---|---|---|
| `gemma4:26b-nvfp4` (MoE, ~4B active) | NVFP4 / MLX | ~55 tok/s | 15/16 | 16/16 | 6m04s | 202k |
| `qwen3.8:27b` (dense) | IQ4_XS GGUF / llama.cpp | ~11 tok/s | 16/16 | 12/16 | 12m56s | 93k |

- **Qwen** wrote correct code in all 16 trials. Four of them did not finish:
  - Two hit the 30-minute trial limit.
  - Two ended exactly 900 s into a single model call, the old 15-minute default. The prompt had filled about 60% of the window, and the reply ran past the window's end. Output fitting now prevents that.
- **Gemma** used about twice the output tokens and finished in about half the time. Its one failure was a premature claim of success on a concurrency task that its visible check did not cover.
- **Significance.** With 8 tasks, a paired difference below about 25 percentage points can't be detected at 80% power, so the two models are not distinguishable on accuracy here.

### Does the harness help here? A minimal-vs-full ablation

The same Gemma model, suite and limits were run under the `minimal` blueprint: a bare loop with bash and file tools, the check command, and no goal tracking, stuck detection, protected paths, context strategy or extra prompt sections.

| Harness | Hidden tests passed | Median time per task | Turns (mean) | Input tokens | Output tokens |
|---|---|---|---|---|---|
| `minimal` | 15/16 | 5m50s | 11.4 | 428k | 185k |
| `autonomous-coding` | 15/16 | 6m04s | 14.1 | 929k | 202k |

- **Same outcome.** Accuracy was identical, and the same trial failed (`async-batch`, a premature claim of success). On these tasks the extra components cost about 2.2× the input tokens and bought nothing measurable. With 8 tasks the comparison can only detect gaps of about 25pp, so "no effect" means only that any effect is smaller than that.
- **Why this matters.** The tasks are short and fit in a 16k window, which is where scaffolding should matter least. Components are hypotheses about what a model can't do on its own, and they should be measured on the tasks you actually run. Harder, longer tasks are where verification gates and context strategies are expected to pay off.
- **A confound.** The harness cards for the two specs show they also differ in reasoning effort: `autonomous-coding` sends `effort: high` and `minimal` sends none. Gemma's output-token totals are close (185k vs 202k), so it probably thought at similar length in both, but the difference was not isolated. A clean ablation would hold effort fixed and remove one component at a time (`runAblation`).
