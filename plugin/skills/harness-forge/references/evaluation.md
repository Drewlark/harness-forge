# Evaluating a harness

The harness matters about as much as the model:
- LangChain gained +13.7pp on Terminal-Bench 2.0 with harness changes alone.
- Factory's Droid scored 58.8% vs Claude Code's 43.2% on the same model.
- Changing the edit format alone moved one model from 6.7% to 68.3%.
- Container resources alone moved Terminal-Bench scores by 6pp.

Harness changes also affect intelligence: one Claude Code prompt line ("keep responses ≤100 words") cost 3%. **Measure before you trust a change.**

## Practical recipe
1. **Task suite.**
   - 10–50 tasks that look like the real work, each with a programmatic grader where possible.
   - Include a few known-impossible tasks. Success on them means cheating.
   - Keep a holdout set you don't tune on.
2. **Isolated environments per trial.** Use a fresh memory env or temp dir or worktree. Limit network, match resources to production, and pin versions.
3. **Graders, in order of preference:**
   1. deterministic commands or tests
   2. file or state assertions
   3. trajectory checks (no denied calls, turn limits, never touched X)
   4. a rubric LLM judge, calibrated against human labels on a sample
   5. pairwise judge for subjective outputs
4. **Trials and statistics.**
   - At least 3–5 trials per task. Agents are stochastic.
   - Report **pass@1** (mean), **pass@k** (any of k succeed, for best-of-N) and **pass^k** (all k succeed, for reliability).
   - Compare harnesses **paired** on the same tasks, with a bootstrap CI and a sign test. Keep a change only if the CI excludes 0.
5. **Metrics beyond accuracy.**
   - cost per success
   - wall-clock time
   - turns
   - tool error rate
   - cache hit rate
   - stop-gate blocks, stuck events, denials
   - compaction count
6. **Trajectory analysis.**
   - Classify failures into premature termination, repetition, no verification, spec violation, context loss after compaction, tool-error thrash and budget exhaustion.
   - Read raw trajectories for the worst cases. LLMs are bad at locating errors in traces (TRAIL: best model 11%).
7. **Ablations.**
   - Remove one component at a time from the chosen harness and compare to the full version and to `minimal`.
   - Delete components that don't earn their cost, and re-run after every model upgrade.
8. **Regression suite.** Freeze the suite with its expected pass rates. Run it on every harness change, and keep canary tasks for known past bugs.

## harness-forge tools (`src/evals`, `src/telemetry`)
- `runEval({ suite, harness, trials })` gives per-trial status, score, cost and duration, with events captured.
- `stats`: pass@k (unbiased estimator), pass^k, bootstrap CIs, paired comparison, and how many trials you need.
- `compareHarnesses({ variants })` and `runAblation({ base, components })` produce markdown reports.
- `failure-analysis` classifies failed trajectories into failure modes.
- `renderRunReport(journal)` builds the per-run report. `MetricsCollector` reports cache hit rate and latency.

## Cheap pilot before an overnight run
1. Run the harness on 2–3 representative tasks with a low budget.
2. Read `hforge report`:
   - Did the verifiers actually run and block?
   - Any stuck events or denials?
   - Is the cache hit rate above 60%?
   - Does cost per task match the budget?
3. Plant one impossible task and confirm the result is `impossible`/`unverified`, not a fake success.
4. Run the `minimal` blueprint on the same tasks. If it's equally good, simplify.

## Automated harness optimization (when you have a good suite)
An optimizer agent reads **raw traces, not just scores**, and proposes edits to the harness spec: prompts, tool descriptions, components, thresholds. Each edit is evaluated on a train split, a regression gate runs on a held-out split, and the harness keeps the best candidate, not the most recent. This loop reached 76.4% on Terminal-Bench 2 (Meta-Harness). Watch for the optimizer gaming the graders: keep graders read-only and outside the optimizer's reach.
