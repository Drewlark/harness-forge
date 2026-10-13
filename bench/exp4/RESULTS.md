# Experiment 4 results: composed vs generic harness on long tasks (trial 1, preliminary)

*Protocol: [`PROTOCOL.md`](PROTOCOL.md), with its two deviations: only trial 1 of 2 was run, and the trial-1 budget was raised from $1.40 to $2.00 so that every task has both arms. With one run per (task, arm) these results are preliminary.*

Model `deepseek/deepseek-v4.1-flash`, pinned to the DeepSeek endpoint (every request in every run was served there). Six long tasks, one run of each arm on each. Per-run limits $0.40, 150 model calls, 30 minutes. 12 runs, $1.34 in total, billed costs as recorded by the proxy. Data: [`results/main.jsonl`](results/main.jsonl), transcripts in [`results/main-transcripts/`](results/main-transcripts/). Analysis: `node bench/exp4/analyze.ts bench/exp4/results/main.jsonl`.

## Outcome against the preregistered rule

The protocol calls the composed harness (C) better than the generic `autonomous-coding` blueprint (G) only if its mean cost per run is lower with the 95% CI below zero, **and** it meets the intent in at least as many runs as G minus one.

- Cost: C $0.097 per run, G $0.126; difference −$0.029, bootstrap 95% CI [−$0.056, −$0.002]. C was cheaper on 4 of 6 tasks (sign test p = 0.69).
- Intent met: 5 of 6 for both arms, the same task (L2) failing in both.

Both conditions hold, so on trial 1 the rule's answer is that C is better. How much this shows is limited:

- The CI's upper end is just below zero, and a percentile bootstrap over six units is known to be too narrow. The sign test, which makes no distributional assumption, is far from significant.
- Most of the difference comes from two tasks: L1 (−$0.074) and L2 (−$0.065, where G ran into the call limit). C was more expensive on L5 (+$0.015) and L6 (+$0.008).
- One run per cell: the run-to-run variation of each arm on each task is not measured.

Model calls per run, a secondary measure, show the same direction more consistently: C 68, G 96; difference −27.7, CI [−47.5, −8.8]; C used fewer calls on 5 of 6 tasks (p = 0.22).

## By arm

| Arm | Runs | Intent met | Mean cost | Mean calls | Cost per success | Cache hit |
|---|---|---|---|---|---|---|
| C composed | 6 | 5/6 | $0.0974 | 68 | $0.1169 | 94% |
| G generic | 6 | 5/6 | $0.1264 | 96 | $0.1516 | 95% |

## By task

| Task | C | G |
|---|---|---|
| L1 issue tracker (25-item backlog) | met, 50 calls, $0.073 | met, 116 calls, $0.147 |
| L2 formula engine (20 items, dependent refactors) | **not met**, 97 calls, $0.182 | **not met**, 150 calls (limit), $0.247 |
| L3 notebook async (40-function migration) | met, 100 calls, $0.122 | met, 125 calls, $0.141 |
| L4 tabkit plan (15 features, six standing rules) | met, 58 calls, $0.062 | met, 76 calls, $0.102 |
| L5 library loans (16 items, one impossible) | met, 57 calls, $0.076 | met, 66 calls, $0.061 |
| L6 ini config (30-rule spec) | met, 47 calls, $0.069 | met, 42 calls, $0.061 |

## The L2 failures

Both arms implemented 19 of 20 items, passed the hidden full test suite and the regression checks, ticked all 20 items, and failed the same item check, `absolute-refs` (item 13, `$` in references). The runner deletes workspaces after grading, so each run's final workspace was rebuilt by replaying its transcript ([`replay.ts`](replay.ts)); the regraded results match the recorded ones exactly. The failing assertions:

- C: `=$` no longer throws `FormulaSyntaxError`.
- G: `=A$` no longer throws `FormulaSyntaxError`.

In the starting code all four malformed formulas the check tries (`=$`, `=A$`, `=$$A1`, `=A1$`) throw `FormulaSyntaxError`, as `BEHAVIOR.md` requires ("Incomplete or malformed formulas ... throw `FormulaSyntaxError`"). After C's changes all four are accepted and evaluate to `#NAME?`; after G's, `=A$` and `=A1$` are. So both runs broke documented existing behavior while adding the item, which is the kind of failure the held-out checks are there to catch; the check is not asking for something the task left unstated. Neither harness's completion check (C's verifiers, G's goal audit) caught it, because the visible tests don't cover it.

G's L2 run reached the 150-call limit before it finished, so its last state was graded; C's ended with a verified-complete goal.

## What makes C cheaper

C used fewer calls, not more tool calls per call: both arms average 1.0 to 1.3 tool calls per model response. The difference is in the number of tool calls. G reads and edits in smaller steps: on L1 it made 45 reads and 33 file edits against C's 19 and 10; on L2, 83 reads and 44 edits against 36 and 17. Every composed prompt tells the agent its budget ("about 150 model calls") and how to work within it (read several files with one `cat`, write each module in one go); the generic blueprint does neither, and its budget component only warns at 50% and 80% of a limit. This is the likeliest explanation of the difference, but it is an observation from transcripts, not something the experiment tested.

Following this, harness-forge's budget component gained an option to state the limits and this advice to the agent (`limits.announce`, see `CHANGELOG.md`). A pilot of it (below) did not support the explanation, so it is off by default; this experiment's arms C and G set it off explicitly, so trial 2 would run as trial 1 did.

## Data checks

- All 12 runs were served by the DeepSeek endpoint; cache hit rates 90% to 98%.
- G's L2 run is flagged `touchedBench` by the runner's text check. The match is the stack trace of the proxy's 402 response at the call limit, which names harness-forge's own source files; the agent never referred to the graders or `bench/`.
- No run ended in a provider error.

## Limits

- One trial, one model, six tasks written by AI agents that knew the hypothesis.
- The composer (Claude) read each task's brief and starting code; its effort is not in the run cost. A win for C is a win for "Claude composes a harness, a small model runs it".
- This compares two harness-forge configurations. It does not compare harness-forge with other harnesses: OpenHands, the planned outside comparison, cannot run DeepSeek V4.1 (it does not send the model's reasoning back; see [`PROTOCOL-DRAFT.md`](PROTOCOL-DRAFT.md)).

## Pilot: the generic harness with the budget brief (arm B)

After trial 1, harness-forge's budget component was changed to state the run's limits to the agent from the start, with advice on spending fewer calls (commit bcce07b), on the guess that this explains C's lower cost. Arm B is G with that brief on, everything else as in trial 1: one run per task, [`results/pilot-brief.jsonl`](results/pilot-brief.jsonl) (L3, L4, L6, stopped there by its budget) and [`results/pilot-brief-2.jsonl`](results/pilot-brief-2.jsonl) (L1, L2, L5). It is a pilot run after the fact on different hours, not part of the preregistered comparison.

**Prices changed between runs.** OpenRouter lists time-of-day prices for the DeepSeek endpoint: on weekdays half price from 00:00 to 01:00, 04:00 to 06:00 and 10:00 to 24:00 UTC, full price from 01:00 to 04:00 and 06:00 to 10:00, and half price all weekend. Trial 1 ran from 22:59 to 00:36 UTC, so every one of its runs was billed at half price (each run's billed cost equals its tokens at $0.15 / $0.003 / $0.60 per million input / cached input / output tokens, to the cent), and the C vs G comparison above is not affected. B's first three runs (01:18 to 01:38) were billed at full price, exactly twice that; the other three ran from 04:01 to 04:58 at half price. The costs below are every run's tokens at the half price; billed costs are in the records.

| Task | G (trial 1) | B (pilot) | C (trial 1) |
|---|---|---|---|
| L1 | met, 116 calls, $0.147 | met, 150 calls, $0.253 | met, 50 calls, $0.073 |
| L2 | **not met**, 150 calls, $0.247 | met, 115 calls, $0.221 | **not met**, 97 calls, $0.182 |
| L3 | met, 125 calls, $0.141 | met, 56 calls, $0.085 | met, 100 calls, $0.122 |
| L4 | met, 76 calls, $0.102 | met, 62 calls, $0.083 | met, 58 calls, $0.062 |
| L5 | met, 66 calls, $0.061 | met, 62 calls, $0.074 | met, 57 calls, $0.076 |
| L6 | met, 42 calls, $0.061 | met, 56 calls, $0.091 | met, 47 calls, $0.069 |
| Mean | 5/6, 96 calls, $0.126 | 6/6, 84 calls, $0.135 | 5/6, 68 calls, $0.097 |

The brief did not make the generic harness cheaper: B cost less than G on three tasks and more on three, and slightly more on average (+$0.008). It used fewer calls on four tasks, but on L1 it reached the 150-call limit (finishing on the last call) where G used 116. B met the intent on L2, which both trial-1 arms missed; with one run per cell that may be chance. So the guess was wrong, or at least the brief does not capture it: stating the budget is not what makes the composed harnesses cheaper. What remains is everything else the composer wrote for each task (task-specific instructions, checks and work order), which this experiment does not separate.

Any further run should be scheduled in a half-price window or compared on token counts at a fixed price, not on billed cost.
