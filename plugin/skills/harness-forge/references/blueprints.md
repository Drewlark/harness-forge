# Blueprints

_Generated. Create a spec with `hforge init <name> [--verify "<cmd>"]... --out harness.json`._

## `minimal`

Baseline agent: read/write/edit + bash, no scaffolding. The control arm for ablations and a surprisingly strong default for frontier models on small tasks.

- **Topology:** single agent
- **Fits:** small well-specified tasks; A/B baseline for any other blueprint; quick scripts and one-off edits
- **Avoid:** unattended multi-hour work; tasks where "done" must be verified
- **Evidence:** mini-swe-agent (~100 lines, bash only) >74% SWE-bench Verified; Vercel d0: removing 80% of tools raised success 80%→100%
- **Tools preset:** minimal
- **Components:** `providers/resilience`
- **Context:** none · **Permissions:** none · **Limits:** {"maxCostUsd":5,"maxWallClockMinutes":60,"maxTurns":100}


## `autonomous-coding`

Single-writer coding agent that runs to verified completion without human nudges: goal tracking with harness verification, stuck recovery, integrity guards, checkpoints, escalating context, deny-and-continue permissions, budgets.

- **Topology:** single writer + harness verification (+ optional fresh-context judge)
- **Fits:** feature implementation with tests; bug fixes; refactors that fit one session (≲ a few hours)
- **Avoid:** multi-day backlogs (use overnight-backlog); no way to verify completion (add a rubric judge)
- **Evidence:** Single agent wins for coupled, sequential work (arXiv 2512.08296; Cognition "writes stay single-threaded"); Verification loops + loop detection drove LangChain +13.7pp on Terminal-Bench 2.0 with a fixed model; Explicit impossible exit cut test tampering 54%→9% (ImpossibleBench)
- **Tools preset:** coding
- **Components:** `providers/resilience`, `autonomy/goal`, `autonomy/auto-continue`, `autonomy/stuck-detector`, `autonomy/protected-paths`, `autonomy/operator-controls`, `autonomy/git-checkpoints`, `context/artifact-tracker`, `telemetry/run-report`, `context/awareness`
- **Context:** escalating · **Permissions:** autonomous/deny · **Limits:** {"maxCostUsd":25,"maxWallClockMinutes":180,"maxTurns":400}


## `overnight-backlog`

Ralph-style outer loop: one task per fresh-context episode from a markdown plan, harness verification per task, rollback on integrity violations, parking after repeated failures, commits per green task, circuit breaker and budgets.

- **Topology:** outer loop of single-agent episodes (relay with durable state on disk)
- **Fits:** burning down a backlog overnight; greenfield builds from a spec + plan; large migrations split into checklist items
- **Avoid:** a single tightly coupled change; no fast deterministic checks
- **Evidence:** Huntley Ralph loop; Anthropic C compiler (~2000 sessions, 16 agents); OpenAI 25h Codex run with plan files; Anthropic long-running harness: one feature per session, verify end-to-end, commit, update progress; State lives on disk and in git, not in the context window (all successful long runs)
- **Tools preset:** coding
- **Components:** `providers/resilience`, `autonomy/auto-continue`, `autonomy/stop-gate`, `autonomy/stuck-detector`, `autonomy/protected-paths`, `context/artifact-tracker`, `telemetry/run-report`
- **Context:** escalating · **Permissions:** autonomous/deny · **Limits:** {"maxCostUsd":100,"maxWallClockMinutes":480,"maxTurns":2000}
- **Outer loop:** {"markdown":"PLAN.md"}, park after 3, circuit breaker 5

## `bugfix-repro`

Reproduce-first bug fixing: the agent must write a failing reproduction, fix, and prove the reproduction passes while existing tests still pass; tests are protected and the diff is scanned for gaming.

- **Topology:** single writer + verification
- **Fits:** bug reports with observable symptoms; regressions; flaky behavior with a reproducible trigger
- **Avoid:** vague feature work
- **Evidence:** SWE-agent/SWE-bench practice: reproduce → fix → verify; ImpossibleBench/METR reward hacking: protect tests, scan diffs
- **Tools preset:** coding
- **Components:** `providers/resilience`, `autonomy/goal`, `autonomy/auto-continue`, `autonomy/stuck-detector`, `autonomy/protected-paths`, `autonomy/operator-controls`, `autonomy/git-checkpoints`, `context/artifact-tracker`, `telemetry/run-report`, `context/awareness`
- **Context:** escalating · **Permissions:** autonomous/deny · **Limits:** {"maxCostUsd":25,"maxWallClockMinutes":180,"maxTurns":400}


## `research-report`

Read-only research with a written deliverable: agentic search over local sources, notes, a report file checked by a fresh-context rubric judge.

- **Topology:** single agent (+ orchestrator-workers when breadth is large; see orchestration components)
- **Fits:** codebase investigations; literature/document synthesis from local files; architecture reviews
- **Avoid:** tasks that need writes beyond the report
- **Evidence:** Anthropic multi-agent research: +90.2% on breadth tasks at ~15× tokens — use workers only for wide, read-only fan-out; Just-in-time retrieval beats pre-stuffed context (Anthropic context engineering)
- **Tools preset:** research + notes
- **Components:** `providers/resilience`, `autonomy/stop-gate`, `autonomy/auto-continue`, `autonomy/stuck-detector`, `context/artifact-tracker`, `telemetry/run-report`
- **Context:** escalating · **Permissions:** autonomous/deny · **Limits:** {"maxCostUsd":15,"maxWallClockMinutes":120,"maxTurns":300}


## `doc-writer`

Generator–evaluator loop for subjective deliverables (docs, specs, READMEs, proposals): the draft is refused until an independent rubric judge approves it.

- **Topology:** generator–evaluator (evaluator in a fresh context)
- **Fits:** documentation; design docs; content with a quality bar but no tests
- **Avoid:** deliverables with objective checks (use command verifiers instead)
- **Evidence:** Anthropic planner/generator/evaluator: tuning a separate skeptical evaluator is more tractable than self-critique; Self-correction without external feedback is unreliable (arXiv 2310.01798)
- **Tools preset:** research
- **Components:** `providers/resilience`, `autonomy/stop-gate`, `autonomy/auto-continue`
- **Context:** none · **Permissions:** autonomous/deny · **Limits:** {"maxCostUsd":10,"maxWallClockMinutes":60,"maxTurns":150}


## `metric-optimizer`

autoresearch-style keep/discard loop: run experiments against a read-only evaluation, commit improvements, revert regressions, log every experiment; never stops until the budget ends.

- **Topology:** single agent in an open-ended loop (evolutionary archive optional)
- **Fits:** performance tuning; prompt/harness optimization against an eval; hyperparameter or algorithm search with a scalar metric
- **Avoid:** no trustworthy, tamper-proof metric
- **Evidence:** karpathy/autoresearch: ~700 experiments in 2 days stacking 20 improvements; DGM/AI Scientist attacked their evaluators — keep evaluation read-only and outside the agent's reach
- **Tools preset:** coding
- **Components:** `providers/resilience`, `autonomy/auto-continue`, `autonomy/stuck-detector`, `autonomy/protected-paths`, `autonomy/operator-controls`, `context/artifact-tracker`, `telemetry/run-report`, `context/awareness`
- **Context:** handoff · **Permissions:** autonomous/deny · **Limits:** {"maxCostUsd":50,"maxWallClockMinutes":480,"maxTurns":5000}


## `ops-investigation`

Read-only incident / systems investigation: plan-mode permissions (no mutations), findings written to a report, dangerous commands never run.

- **Topology:** single agent, read-only
- **Fits:** incident triage; log forensics; auditing configs or infrastructure without changing them
- **Avoid:** remediation work (switch to autonomous-coding with explicit approvals)
- **Evidence:** Rule of Two / lethal trifecta: drop state-changing capability when touching untrusted inputs; Claude Code plan mode and auto-mode hard-deny catalog
- **Tools preset:** readonly
- **Components:** `providers/resilience`, `autonomy/stuck-detector`, `autonomy/auto-continue`
- **Context:** none · **Permissions:** plan/deny · **Limits:** {"maxCostUsd":10,"maxWallClockMinutes":60,"maxTurns":200}


## `code-review`

Fresh-context skeptical reviewer: reads the changed files and surrounding code with read-only tools and reports concrete findings — never edits or runs commands.

- **Topology:** independent evaluator
- **Fits:** reviewing agent-produced changes; PR review; pre-merge verification
- **Avoid:** fixing the issues it finds (hand findings back to a writer)
- **Evidence:** Cognition: clean-context reviewers find ~2 bugs/PR; Factory Missions validate with a different model family
- **Tools preset:** readonly
- **Components:** `providers/resilience`, `autonomy/stuck-detector`
- **Context:** none · **Permissions:** plan/deny · **Limits:** {"maxCostUsd":5,"maxWallClockMinutes":30,"maxTurns":120}

