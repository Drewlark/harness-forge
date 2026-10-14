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

**Streaming.**
- Without streaming, Ollama sends response headers only when generation ends. Node's `fetch` gives up after 300 s with no headers (`UND_ERR_HEADERS_TIMEOUT`), and the OpenAI SDK retries from scratch. Every model call longer than 5 minutes fails, three times.
- `createProvider` therefore streams by default for local base URLs (`model.stream` overrides). If you build `OpenAICompatibleProvider` yourself, pass `stream: true`.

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
  - Two ended exactly 900 s into a single model call, the old 15-minute default. This was first blamed on context overflow. The actual cause was the 300 s headers timeout above: three non-streamed attempts of 300 s each. Ollama's log shows 14 such dead calls in this run, about 70 minutes.
- **Gemma** used about twice the output tokens and finished in about half the time. Its one failure was a premature claim of success on a concurrency task that its visible check did not cover.
- **Significance.** With 8 tasks, a paired difference below about 25 percentage points can't be detected at 80% power, so the two models are not distinguishable on accuracy here.

**Re-run on the fixed build (output fitting, call-timeout handling; no streaming yet).** Qwen again passed 16/16, but 6 trials hit the 30-minute limit, against 2 before. Every one of the 6 went through a compaction, and none of the 10 trials that finished did. The log shows 8 more dead 5-minute calls, about 40 minutes. Turns that appeared to take 650–1,100 s for under 2k output tokens were 300 s failures followed by a retry. Measured directly on the same machine: cold prefill about 200 tok/s (a 12k prompt in 60 s, or 0.25 s when cached), decode about 9–11 tok/s. With streaming, a 4,000-token reply completes in 412 s; without it, the call fails at 302 s.

### Does the harness help here? A minimal-vs-full ablation

The same Gemma model, suite and limits were run under the `minimal` blueprint: a bare loop with bash and file tools, the check command, and no goal tracking, stuck detection, protected paths, context strategy or extra prompt sections.

| Harness | Hidden tests passed | Median time per task | Turns (mean) | Input tokens | Output tokens |
|---|---|---|---|---|---|
| `minimal` | 15/16 | 5m50s | 11.4 | 428k | 185k |
| `autonomous-coding` | 15/16 | 6m04s | 14.1 | 929k | 202k |

- **Same outcome.** Accuracy was identical, and the same trial failed (`async-batch`, a premature claim of success). On these tasks the extra components cost about 2.2× the input tokens and bought nothing measurable. With 8 tasks the comparison can only detect gaps of about 25pp, so "no effect" means only that any effect is smaller than that.
- **Why this matters.** The tasks are short and fit in a 16k window, which is where scaffolding should matter least. Components are hypotheses about what a model can't do on its own, and they should be measured on the tasks you actually run. Harder, longer tasks are where verification gates and context strategies are expected to pay off.
- **A confound, then removed.** The harness cards for the two specs showed they also differ in reasoning effort: `autonomous-coding` sends `effort: high` and `minimal` sends none. A third run, `minimal` with `effort: high`, holds effort fixed:

| Harness | Effort | Hidden tests passed | Finished | Median time per task | Turns (mean) | Input tokens | Output tokens |
|---|---|---|---|---|---|---|---|
| `minimal` | (none) | 15/16 | 16/16 | 5m50s | 11.4 | 428k | 185k |
| `minimal` | high | 15/16 | 14/16 | 5m06s | 11.1 | 418k | 183k |
| `autonomous-coding` | high | 15/16 | 16/16 | 6m04s | 14.1 | 929k | 202k |

  With effort equal, the result is unchanged: same accuracy, the same task failing, and the full harness spending about 2.2× the input tokens. The two unfinished `minimal`/high trials were a harness bug, not the model. Each time, Gemma spent its whole output budget reasoning, the provider replayed that turn as an assistant message with `content: null`, and Ollama rejected it (`400 invalid message content type: <nil>`). That is fixed in [#26](https://github.com/Drewlark/harness-forge/pull/26), which also replaces the "continue where you left off" nudge, because there is no visible output to continue after a reasoning-only cut-off.
