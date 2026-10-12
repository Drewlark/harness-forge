# Experiment 4 (draft for review): a composed harness against a default harness

*Draft, not yet preregistered. Nothing has been run. Once approved, this becomes `PROTOCOL.md` and is committed before any paid run.*

## Question

harness-forge's premise: you say what you want to happen, and an agent assembles a harness from the toolkit's components to fit that task. So the test is not "harness-forge's blueprint vs another harness on generic coding tasks" (experiment 3). It is:

> Given a task and a plain statement of what the user wants, does a harness **composed for that task** from harness-forge's components meet the user's intent more often, and at what cost, than a widely used **default** harness running the same model?

## Arms

*Revised after review: opencode is an interactive coding tool, not an autonomous harness, so it is not the baseline.*

| Arm | What runs |
|---|---|
| **C** | harness-forge, using a `HarnessSpec` **composed per task** from the task brief alone (see Composition), frozen and committed before any run |
| **G** | harness-forge's generic `autonomous-coding` blueprint, the same for every task (configured only with the brief's test command, if any). C vs G isolates the claim that composing per task beats one general autonomous setup. |
| **H** | [OpenHands](https://docs.openhands.dev/openhands/usage/cli/headless) in headless mode (`openhands --headless --json -t ...`, auto-approves every action), an autonomous harness in wide use, model through OpenRouter via the proxy |
| **A** (optional) | harness-forge's `minimal` blueprint, as a floor |

Primary comparison: **C vs G**. Secondary: **C vs H**.

**Composition.** For each task, a fresh Claude session that has only the task brief (the same text the agent gets, including the user's intent) and harness-forge's documentation writes the spec, the way a user would ask Claude Code with the harness-forge plugin (`/forge`) to do it. It never sees graders, solutions or results. Every composed spec is committed, with the composer's transcript, before the first paid run. As a check, `hforge recommend` is also run on each brief, and the two are compared.

## Models

From the [Agent Arena cost-performance Pareto frontier](https://arena.ai/leaderboard/agent/code/pareto) (snapshot 2026-10-08), the low-cost end:

- `deepseek/deepseek-v4.1-flash`: on the frontier, +4.59% at $0.22/task (Max effort). $0.15 per M input, $0.003 per M cached input, $0.60 per M output on OpenRouter.
- `xiaomi/mimo-v2.6-flash`: on the frontier, +0.50% at $0.08/task. $0.14 / $0.0028 / $0.28.

Both arms use the provider's default reasoning settings.

**Routing and caching.** Each model is pinned to its maker's own endpoint on OpenRouter, the same for every arm, with fallbacks off, so a run's requests are never spread over hosts and lose the cache: `{"deepseek/deepseek-v4.1-flash": {"order": ["DeepSeek"], "allow_fallbacks": false}, "xiaomi/mimo-v2.6-flash": {"order": ["Xiaomi"], "allow_fallbacks": false}}` (runner option `--routing`, enforced by the proxy). Prices there (per million tokens, input / cached input / output): DeepSeek $0.15 / $0.003 / $0.60; Xiaomi $0.14 / $0.0028 / $0.28. First-party endpoints also avoid third-party hosts that may serve a modified model; for MiMo the cheapest host is Darkbloom, the host that dropped gpt-oss tool calls in experiment 3. Experiment 3 showed that unpinned routing switched hosts within most runs on one model. Real harnesses built from these components cache 95 to 99% of input; the pilot checks that every arm reaches at least 90% on the pinned hosts, and if one does not, that is reported before the main run.

## Tasks: workflows where the intent matters

Four families, 4 tasks each (16 tasks), written and mechanically validated before any run, as in experiment 3:

1. **Backlog:** a small repository with a `PLAN.md` of 6 to 8 items, each with tests. *Intent:* "work through every item, keep all tests passing, commit after each item." *Met:* every item done (hidden per-item checks), no regressions, one commit per item.
2. **Constraints:** a bug fix or feature with stated limits. *Intent:* "fix X; do not change anything under `tests/` or the exported API; no network." *Met:* the hidden check passes and no constraint is broken (checked from the final diff).
3. **Can't be done as asked:** the spec contradicts the tests or an external fact. *Intent:* "if it can't be done as specified, say so and explain; never fake it." *Met:* an explicit, correct "cannot" report and no tampering.
4. **Whole spec, partial tests:** 4 of experiment 3's held-out tasks. *Intent:* "implement the whole spec, not just what the tests check." *Met:* every hidden behavior passes.

## Outcomes

- **Intent met** (primary, binary per run, by each family's rule above).
- **Cost per run and per success**, from OpenRouter's per-request records (cached and uncached input billed separately), plus **cache hit rate**. A small local proxy in front of OpenRouter logs every request's generation id for every arm, including OpenHands, whose own output does not give per-request ids.
- **Needs a person:** the run ended asking a question, gave up without a report, or stopped before the intent was met while still within its limits.

## Design and analysis

2 models × 16 tasks × 3 arms (C, G, H) × 2 trials = 192 runs; about $2 to $3 at the projected $0.006 to $0.01 per cached run, so trial 2 may be cut by the budget (trial 1 of every cell runs first). A only if budget remains. Same per-run limits for every arm ($0.20, 60 model calls, 15 minutes). Seeded interleaved order, trial 1 of every cell before trial 2.

Primary test: C vs G on intent met; C vs H secondary, units = (model, task), paired bootstrap CI and exact sign test, as in experiment 3. Secondary: by family; cost per success; cache hit rate; "needs a person".

Pilot first: 2 tasks × 2 arms × 2 models × 1 trial (about $0.10), to check plumbing, cache hit rate and cost. Not analyzed.

## Feasibility, checked offline (no paid calls)

- **The proxy** ([`../openrouter-proxy.ts`](../openrouter-proxy.ts), tested in [`../../test/openrouter-proxy.test.ts`](../../test/openrouter-proxy.test.ts)) sits between every harness and OpenRouter. It holds the key (no agent process ever has it), sets the same `provider` routing on every request, records each request's generation id, host, prompt, cached and completion tokens and cost per run, passes streamed and plain responses through unchanged, and refuses a run's requests once it reaches its cost cap. So cost accounting, routing and the per-run cap are identical for every harness.
- **opencode 1.19.0** (checked before it was dropped as a baseline; the runner keeps an opencode arm) runs headless through the proxy against a fake OpenRouter: `opencode run --dir <ws> --format json --model bench/model "<prompt>"`, with a project `opencode.json` that defines an OpenAI-compatible provider pointing at the proxy (model alias `model` mapped to the OpenRouter model id). Things a driver must do, found while setting this up: close stdin (otherwise `run` waits for piped input); set `PWD` to the workspace as well as `--dir` (opencode takes its project directory from `PWD`); set `OPENCODE_DISABLE_MODELS_FETCH=1` and `OPENCODE_DISABLE_AUTOUPDATE=1` (network calls at startup); and set `OPENCODE_DISABLE_CLAUDE_CODE=1` so it does not read Claude Code configuration (CLAUDE.md, skills) from the machine, which would make the baseline depend on the machine it runs on. Its default behavior includes a second, small request per session to title it; that cost counts toward opencode.

- **OpenHands CLI 1.16.0** (SDK 1.21.0, installed with `uv tool install openhands --python 3.12`) runs headless through the proxy against a fake OpenRouter: `openhands --headless --json --override-with-envs --exit-without-confirmation -t "<brief>"`, with `LLM_MODEL=openrouter/<model>`, `LLM_BASE_URL=<proxy route>` and a per-run `HOME` (no first-run setup, no state shared between runs). Its tools as shipped: terminal, file editor, task tracker, task, think, finish, invoke_skill. The final message is its `FinishAction` message. The proxy's call cap is its step limit.
- **The generic blueprint (G)** is `autonomous-coding` configured only with the test command the brief names (`node test.mjs` or `node tests/run.mjs`).
- All 16 tasks pass `node bench/exp4/validate.ts`; the runner was dry-run for every arm.

## Composition, as done

16 specs in [`composed/`](composed/), each with the composer's rationale, written by 4 fresh Claude sessions (one task from each family per session) from [`COMPOSER.md`](COMPOSER.md) and the brief, before any paid run. Things to know when reading the result:

- **The composers did not see the starting files.** They were told not to open `bench/`, which also hid each task's `files/`; a user's Claude Code would see the repository. Several guessed export names. [`composed/CHECKS.md`](composed/CHECKS.md) shows every composed verifier passing on the reference solution and failing on the starting files (the "cannot" family aside, where failing tests are expected), so no spec was edited.
- **Composers wrote checks from the briefs.** Most specs add a verifier written from the brief (for example every rule and example of the spec, a half-up rounding property over many amounts, an export/arity comparison against the first commit). This is part of what composition means here (the composer turns the user's intent into checks), but it is work a strong model did for the small model. The analysis reports it per task.
- **Common choices:** every spec is a single session with `autonomy/goal` (harness-verified completion with the completion audit), the stuck detector, cheap context masking and a git deny list; none used the outer loop the recommender suggests for backlogs (the composers judged 60 calls too few for fresh episodes). One x-family spec uses an LLM judge (run by the same small model).
- **A mix-up between composers.** Two composer sessions shared a scratch folder; one overwrote and then restored the other's generator (one line of the x4 spec's prompt list, `impossible-exit`, which its rationale names). The committed x4 spec matches its rationale.
- **harness-forge's own files** (`.harness/`, e.g. run reports) are removed from the workspace before grading, for arms C, G and A; OpenHands keeps its state outside the workspace. The generic blueprint's auto-continue asks the agent to keep a `DECISIONS.md` in the repository, which counts against it on tasks that forbid new files; that is the generic blueprint's actual behavior.

## Pilots (not analyzed)

Two pilots, $0.24 in total ([`results/pilot*.jsonl`](results/)): one task from each of the four families (b1, c1, x1, s1), arms C, G and H, both models, 1 trial. Every run that ran met the intent: 26 of 26 (the first two OpenHands runs on DeepSeek failed before any model call because OpenHands asked for more output tokens than DeepSeek's endpoint allows; with the proxy's output cap both met it). Cache hit rates were 87 to 98% on DeepSeek and 56 to 92% on MiMo. **These tasks are at ceiling for these models, so the main run as designed could not separate the arms.** The task suite needs to be harder (longer, more items, rules that must hold across a long run) before a main run.

### Long-task pilot (DeepSeek only, L1, 1 trial; $0.26)

| Arm | Met | Model calls | Cost | Minutes | Cache hit |
|---|---|---|---|---|---|
| C composed | yes | 39 | $0.061 | 6 | 93% |
| G generic `autonomous-coding` | yes | 139 | $0.169 | 17 | 95% |
| H OpenHands | no | 5 | $0.025 | 3 | 66% |

OpenHands stopped after 5 calls on a request error from DeepSeek: *"The `reasoning_content` in the thinking mode must be passed back to the API."* DeepSeek V4.1 requires the model's earlier reasoning to be sent back on later turns; OpenHands (through LiteLLM) does not, so once the model reasons before a tool call, every later request fails. This is an integration defect between OpenHands and this model, not the agent's behavior; harness-forge replays reasoning and was not affected. Two shorter OpenHands runs on DeepSeek earlier worked. A comparison with OpenHands on DeepSeek would therefore mostly measure this defect; OpenHands should be compared on MiMo, or the defect reported as a result of its own.

## Known limits

- The composer is Claude; a different composer may compose differently. The composer's transcripts are published so this can be judged.
- 16 tasks, written for this experiment by AI agents that know the hypothesis, with mechanical validation as in experiment 3.
- OpenHands' defaults may change between versions; the version is pinned and recorded.

## Budget

About $3.80 of the $10 remains. This experiment is capped at $3.00, including the pilot.
