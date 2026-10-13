# Experiment 4 protocol: composed vs generic harness on long tasks

*Proposed after the pilots ([`PROTOCOL-DRAFT.md`](PROTOCOL-DRAFT.md) records the design history and every pilot). It takes effect when the repository owner approves it, and is committed before any run of the main experiment. Results go in `RESULTS.md`, whatever they show.*

## Question

harness-forge's premise is that you describe a task and what you want, and an agent assembles a harness for that task from the toolkit's components. On long unattended tasks, does a harness **composed for the task** do the job at least as reliably as harness-forge's **generic** `autonomous-coding` blueprint, and at lower cost?

The pilots showed why this is the question that can be answered with the remaining budget: on short tasks every arm met the intent (26 of 26 runs); on the first long task both harness-forge arms met it, and the composed harness used 39 model calls ($0.06) against the generic one's 139 ($0.17).

## Arms

- **C:** the spec in [`composed/<task>.json`](composed/), written per task by a fresh Claude session from the brief, harness-forge's documentation and a copy of the starting repository (no graders, hidden tests or solutions), committed before any run on that task.
- **G:** the `autonomous-coding` blueprint, configured only with the test command the brief names.

Both run harness-forge's session loop through the same OpenRouter proxy, with the experiment's model, environment and limits.

## Tasks, model, limits

- The six long tasks `L1` to `L6` in [`tasks/`](tasks/): a 25-item backlog, a 20-item backlog with dependent refactors, a 40-function migration under API/tests/vendor limits, 15 features under six standing rules, a 16-item backlog with one impossible item, and a 30-rule spec. Each has a hidden full test suite of which a seeded 40% is visible, documented existing behavior, and regression checks. All pass `node bench/exp4/validate.ts`.
- Model `deepseek/deepseek-v4.1-flash`, pinned to the DeepSeek endpoint with fallbacks off; provider default settings.
- Per run: $0.40, 150 model calls, 30 minutes, enforced by the proxy for both arms; requested output capped at 32,768 tokens.
- 2 trials per (task, arm): 24 runs. Trial 1 of every cell before trial 2. Budget $2.50.

## Outcomes and analysis

Per run: **intent met** (the task's hidden grader), **cost** (OpenRouter's billing, recorded by the proxy), **model calls**, cache hit rate. Analysis by [`analyze.ts`](analyze.ts): units are tasks (6); for each unit and arm the mean over its trials; G → C paired comparisons (bootstrap 95% CI, exact sign test).

- **Primary:** mean cost per run, G → C.
- **Co-primary guard:** intent met, G → C. The composed harness is called better only if its cost is lower (CI below zero) **and** it meets the intent in at least as many runs as G, minus one.
- **Secondary:** model calls per run; cost per success; cache hit rate; per-task table.

With 6 units, a sign test can only reach p < 0.05 if C is cheaper on all 6 tasks (p = 0.031); the CI is the main evidence, and the result is reported as what it is: six tasks, one model, two trials.

## Known limits

- One model, six tasks, written by AI agents that knew the hypothesis.
- The composer is a strong model (Claude) that read the task's brief and starting code and wrote checks for the small model. Its effort is not counted in the run cost. A win for C is a win for "Claude composes a harness, a small model runs it", not for the components alone.
- OpenHands is not an arm here: on DeepSeek it fails because it does not send the model's reasoning back, which DeepSeek requires (recorded in the draft). A separate, small OpenHands comparison on MiMo may follow if budget remains.

## Deviations

1. **Trial 1 only, started without explicit approval of this protocol.** After several requests for approval went unanswered, the assistant started trial 1 of every cell (12 runs, budget $1.40) under the owner's standing instruction (get a real result; be careful with the $10 budget; prefer smaller steps), committing this protocol first. Trial 2 (12 more runs) waits for the owner's approval. The analysis below uses whatever trials were run; with one trial per cell it is reported as preliminary.
2. **Trial-1 budget raised from $1.40 to $2.00.** The runner starts a run only while the spend so far plus 1.25 × the per-run cap ($0.50) for every run in flight fits the budget, so $1.40 could not cover 12 runs: it stopped after 9 runs at $1.03, with `L1`/C, `L2`/C and `L5`/G not started. Those three were run by a second invocation with `--budget 2.0` (it skips recorded runs; everything else unchanged), so that every task has both arms. The 9 recorded runs were not repeated or changed.
