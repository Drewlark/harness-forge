# Orchestration: when (not) to use multiple agents

## The evidence in one paragraph
Compare setups at the same compute budget. On sequential tasks, a single agent matches or beats multi-agent setups:
- Multi-agent variants lost 39–70% on PlanCraft.
- Returns turn negative once the single-agent baseline is about 45% or higher (arXiv 2512.08296).
- Majority voting explains most of the gains attributed to debate.

Multi-agent does win in three places:
- **Wide, read-only, decomposable work.** Anthropic's research system scored +90.2% at about 15× chat tokens. Centralized orchestration scored +80.8% on financial analysis.
- **Verifiable tasks with an oracle gap.** Best-of-N with verifier selection took Opus 4 from 72.5% to 79.4% on SWE-bench Verified.
- **Subjective quality with a separate evaluator.**

Independent agents without a verifier amplify errors 17.2×. Cognition's rule: *writes stay single-threaded; extra agents contribute intelligence, not actions.*

## Selection matrix
| Task profile | Topology | Avoid |
|---|---|---|
| Sequential/coupled, single baseline ≥45% | **single agent** + verification | any multi-agent |
| Strict sequential planning | single agent (tree search if actions are reversible) | parallel/hybrid |
| Wide, read-only, decomposable | **orchestrator + read-only workers** (strong lead, cheaper workers, ≤2K-token returns) | peer mesh without verifier |
| Corpus ≫ context | **map-reduce** with schema-validated map outputs | stuffing everything in one context |
| Verifiable, large oracle gap | **best-of-N** in forked envs, select by verifier then judge | debate |
| Verifiable, small oracle gap | single agent; spend on effort/model instead | sampling ensembles |
| Write-heavy, consistency-critical | **single writer** + fresh-context reviewer | parallel writers |
| Write-heavy, separable ownership, dense tests | **worktree workers**, tests as merge gate; hierarchy if >5 workers | flat lock-based peers |
| Subjective deliverable | **generator–evaluator** (evaluator in fresh context with real tools) | self-critique in the same context |
| No oracle, many alternatives | tournament (pairwise) + meta-review | absolute LLM scores |
| Longer than one context | **relay**: outer loop over plan/spec/progress files | one mega-context |
| Unclear root cause | N independent investigators + vote, with environment tests | one anchored agent |
| Numeric objective, open-ended | evolutionary/keep-discard loop (read-only evaluator) | hand iteration |
| High risk / irreversible | single writer + independent verifier + human gate | autonomous swarms |
| Tool-heavy (>8–16 tools) | single agent with tool search / fewer broader tools | splitting tools across agents |

## Decision procedure
```
if risk is high: single writer + verifier gate (+ defer on irreversible actions)
elif sequential/coupled or baseline ≥ 45%: single agent
if verifier is trustworthy and pilot shows pass@5 − pass@1 ≥ ~10pp: best-of-N (n ≤ 8)
if breadth is high and work is read-only: orchestrator–workers
if material ≫ context: map-reduce inside workers
if writes are separable with dense tests: worktree workers + merge gate
if quality is subjective: wrap in generator–evaluator
if horizon > one context: wrap in relay/outer loop
validate: compare against single agent at matched $ on paired tasks
```
The selector's output is a hypothesis, not a verdict. Keep the change only if a paired comparison favors it.

## harness-forge building blocks (`src/orchestration`)
- `subagentTool(defs)` gives the lead a `task` tool that delegates to named subagents, with:
  - a fresh context
  - read-only mode
  - forked environment isolation
  - depth and concurrency limits
  - a shared budget pool
  - condensed results, with the full text spilled to `.harness/subagents/`
- Topologies: `pipeline`, `parallel`, `orchestratorWorkers`, `evaluatorOptimizer` (keeps the best, not the last), `bestOfN`, `mapReduce`, `debate`, `router`, `tournament`.
- `selectTopology(profileTask(...))` implements the matrix above, with rationale.
- `TaskBoard` + `taskBoardTools` coordinate peer agents through file-backed claims with lock files. Use them sparingly: Cursor saw 20 agents deliver the throughput of 2–3 when they contended for shared locks.

## Briefing subagents (prompt rules that matter)
- Brief them like a smart colleague who just walked in: give the goal, what's known, and what shape of result you need. Never delegate understanding.
- Don't spawn a subagent for work you could finish in a handful of tool calls.
- Ask for results in a fixed, compact shape (bullets with file:line, or a JSON schema). Have large outputs written to files.
- Give read-only workers read-only tools, and keep all writes in the lead or in isolated worktrees.
