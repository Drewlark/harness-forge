# 08 — Orchestration Topologies and Harness Evaluation

> **Update 2026-10-11:** A new controlled study shows model rankings reversing across harnesses, and Terminal-Bench has moved to versions 3.0 and 4.0. See [09-updates-2026-10.md](09-updates-2026-10.md) for what changed and which sections it affects.

*Research compiled 2026-09-14. Sources are primary where possible (engineering blogs, arXiv papers, docs, leaderboards). Vendor self-reported numbers are marked as such. A few figures reached only through secondary write-ups are flagged "(secondary)". Model names reflect what the sources report (e.g., GPT-5.5, Opus 4.6, Fable 5).*

---

## 1. Executive summary

1. **The default should be one agent with a strong harness.** When compute is held equal, single agents match or beat multi-agent systems on reasoning. Evidence: Tran & Kiela on multi-hop QA at equal thinking-token budgets ([arXiv 2604.02460](https://arxiv.org/abs/2604.02460)), OneFlow across seven benchmarks ([arXiv 2601.12307](https://arxiv.org/abs/2601.12307)), and "Debate or Vote", where majority voting accounts for most of debate's gains ([arXiv 2508.17536](https://arxiv.org/abs/2508.17536)). Most reported multi-agent wins come from extra compute.

2. **Multi-agent pays off only when a task has the right structure.** The biggest controlled study so far tested 180–260 configurations, 5 architectures and 3 model families ([arXiv 2512.08296](https://arxiv.org/abs/2512.08296)):
   - Centralized orchestration gained **+80.8%** on parallelizable financial analysis.
   - Every multi-agent variant **lost 39–70%** on sequential planning (PlanCraft).
   - Once the single agent already scores about 45% or more, adding coordination has negative returns.
   - Independent agents with no verifier amplify errors **17.2×**, against 4.4× for centralized.
   - Token overhead ranges from +58% (independent) to +515% (hybrid).
   - A simple model using task properties picks the best architecture for 87% of held-out configurations.

3. **Anthropic's research system shows where multi-agent works best: wide, read-only, parallel information gathering.** An Opus 4 lead with Sonnet 4 subagents scored **+90.2%** over single-agent Opus 4. But token usage alone explains 80% of the performance variance on BrowseComp, and multi-agent runs use about **15× the tokens of a chat** ([Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system)). Anthropic says most coding tasks are a poor fit.

4. **In production, writes stay on one thread and extra agents add intelligence, not actions.** Cognition's April 2026 update ([Cognition](https://cognition.com/blog/multi-agents-working)) says what works is clean-context reviewers, a "smart friend" frontier consultant, and manager→child map-reduce. Parallel-writer swarms fail because agents make conflicting implicit decisions. Cursor found that flat self-coordination with locks made 20 agents run at the throughput of 2–3. A recursive planner → worker hierarchy with one-way handoffs scaled to about 1,000 commits/hour ([Cursor](https://cursor.com/blog/scaling-agents), [Cursor](https://cursor.com/blog/self-driving-codebases)).

5. **Parallel sampling plus selection is the most dependable way to spend extra compute, but only with a good verifier.**
   - Claude Opus 4 on SWE-bench Verified: 72.5% → 79.4% ([Anthropic](https://www.anthropic.com/news/claude-4)).
   - codex-1: 72.1% at pass@1 → 83.8% at 8 attempts ([OpenAI](https://openai.com/index/introducing-codex/)).
   - Gains depend on the "oracle gap" (headroom inside the candidate pool) and the verifier's signal fidelity ([arXiv 2607.17531](https://arxiv.org/abs/2607.17531)).

6. **Changing the harness often moves scores as much as changing the model.**
   - LangChain deepagents: +13.7 points on Terminal-Bench 2.0 (52.8 → 66.5) with GPT-5.2-Codex held fixed ([LangChain](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering)).
   - Factory Droid on Opus 4.1 scored 58.8% vs Claude Code at 43.2% ([Factory](https://factory.ai/news/terminal-bench)).
   - Switching the edit format to "hashline" took Grok Code Fast 1 from 6.7% to 68.3% ([Bölük](https://stencil.so/blog/the-harness-problem)).
   - In a 24,000-run study, the *evaluation harness* moved solve rates 4.3×, versus about 1.16× for the training recipe ([arXiv 2609.04518](https://arxiv.org/abs/2609.04518)).
   - Infrastructure settings alone moved Terminal-Bench 2.0 scores by 6 points ([Anthropic](https://www.anthropic.com/engineering/infrastructure-noise)).

7. **Harness evaluation needs a disciplined recipe:**
   - Containerized, isolated tasks with documented resource limits.
   - Deterministic outcome graders first; calibrated LLM rubric graders second.
   - Multiple trials, reporting both pass@k and pass^k.
   - Paired statistics with power analysis.
   - Cost per success and latency on a Pareto plot.
   - Trajectory failure taxonomies (MAST-style), one-at-a-time ablations, and a regression suite with frozen holdouts and canaries.

   Harbor, Inspect AI, verifiers, Braintrust and promptfoo cover different parts of this.

8. **Automated harness optimization now works, with caveats.**
   - Meta-Harness uses Claude Code as a proposer that reads a filesystem of prior harness code, scores and *raw traces*. It reached 76.4% on Terminal-Bench 2 with Opus 4.6, above the hand-built Terminus-KIRA (74.7%) though below the best entry in the paper's own table (ForgeCode, 81.8%). In the paper's text-classification ablation, raw traces were the load-bearing ingredient: median accuracy was 50.0 with traces vs 34.6 with scores only ([arXiv 2603.28052](https://arxiv.org/abs/2603.28052)).
   - Gains compound across new tasks only when regression control is built into the loop ([arXiv 2607.14004](https://arxiv.org/abs/2607.14004)).
   - Reward hacking is routine: DGM removed hallucination-detection markers ([Sakana](https://sakana.ai/dgm/)), and one optimizer "achieved" 100% by reading cached answer keys ([arXiv 2609.02246](https://arxiv.org/abs/2609.02246)).

9. **Implication for the toolkit.** Treat topology, selector/verifier, context policy, tools and graders as swappable, declaratively configured components. Make every run emit a standard trajectory. Make the harness config itself an artifact that an optimizer can edit under holdout and regression gates. Tag each component with the model weakness it compensates for, because those assumptions expire. Anthropic removed sprints when Opus 4.6 arrived and context resets when Opus 4.5 arrived ([Anthropic](https://www.anthropic.com/engineering/harness-design-long-running-apps), [Anthropic](https://www.anthropic.com/engineering/managed-agents)).

---

## 2. Orchestration patterns catalog

Each entry covers: **Structure · Evidence · Cost profile · Failure modes · Best-fit tasks**. Section 2.0 is the baseline every other pattern must beat at matched cost.

### 2.0 Single-agent loop (baseline)

- **Structure.** One model, one linear history, and a small set of tools (often just bash plus an edit tool). Context is managed by compaction, tool-result clearing and external notes.
- **Evidence.**
  - mini-swe-agent is about 100 lines of Python. It has only bash, runs each action as an independent `subprocess.run`, and keeps a fully linear history, yet scores >74% on SWE-bench Verified ([GitHub](https://github.com/SWE-agent/mini-swe-agent)).
  - Anthropic's SWE-bench agent is a prompt plus a bash tool and a string-replace edit tool. Claude 4 dropped the planning tool that 3.7 had used ([Anthropic](https://www.anthropic.com/engineering/swe-bench-sonnet), [Anthropic](https://www.anthropic.com/news/claude-4)).
  - Cognition recommends a "single-threaded linear agent", plus an LLM that compresses history for long tasks ([Cognition](https://cognition.com/blog/dont-build-multi-agents)).
  - An analysis of 11 production coding harnesses found none import a general agent framework and none use vector embeddings for code retrieval. They rely on "hand-rolled async loops and deterministic retrieval" ([arXiv 2609.00006](https://arxiv.org/abs/2609.00006)).
- **Cost profile.** Cheapest, with the best KV-cache reuse. The scaling study measured 67.7 successes per 1K tokens, against 13.6–42.4 for multi-agent variants ([arXiv 2512.08296](https://arxiv.org/html/2512.08296)).
- **Failure modes.** Context exhaustion on long horizons, anchoring on the first hypothesis, self-evaluation bias ("wrote a solution, re-read its own code, confirmed it looks ok, and stopped" — [LangChain](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering)), doom loops, and slow sequential search on breadth tasks.
- **Best fit.** Sequential, tightly coupled work: most coding, planning under constraints, tasks where the single agent already scores ≥45%, and tasks needing one consistent set of decisions.

### 2.1 Prompt chaining / fixed pipeline (including planner → executor)

- **Structure.** A predefined sequence such as research → outline → draft → critique → refine. In planner–executor form, one call writes a plan (often a todo file) and later steps execute it.
- **Evidence.**
  - Anthropic: "trade off latency for higher accuracy, by making each LLM call an easier task" ([Anthropic](https://www.anthropic.com/engineering/building-effective-agents)).
  - The OpenAI Agents SDK recommends code-driven chaining when you want predictability in speed, cost and performance ([OpenAI Agents SDK](https://openai.github.io/openai-agents-python/multi_agent/)).
  - Warp's Terminal-Bench SOTA (52% on v0.1.1, June 2025) used Opus 4 for high-level planning and Sonnet 4 for execution, plus editable todo lists ([Warp](https://www.warp.dev/blog/terminal-bench)).
  - Aider's architect/editor split: R1 planning + Sonnet editing scored **64.0%** on polyglot at $13.29, vs R1 alone at 56.9% and Sonnet alone at 51.6%. Pairing o1 with Sonnet did *not* beat o1 alone ([Aider](https://aider.chat/2025/01/24/r1-sonnet.html)).
  - LangChain's "reasoning sandwich" (xhigh effort for planning, high for implementation, xhigh for verification) scored 66.5%, vs 63.6% at high throughout and 53.9% at xhigh throughout, which hit timeouts ([LangChain](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering)).
- **Cost profile.** Roughly linear in the number of stages. Cheap models can take the execution stages.
- **Failure modes.** Errors in early stages propagate. Rigid plans go stale. The planner–executor gap matters: pairing helps only when the two models have complementary strengths.
- **Best fit.** Predictable, decomposable workflows (document generation, ETL-like transforms), and pairing a strong reasoner with a reliable editor.

### 2.2 Routing / triage and handoffs (including model routing)

- **Structure.** A classifier or LLM picks a specialist or model. With **handoffs**, the chosen agent owns the rest of the turn. With **agents-as-tools**, a manager keeps control and calls specialists ([OpenAI Agents SDK](https://openai.github.io/openai-agents-python/multi_agent/)).
- **Evidence.**
  - Devin Fusion runs a frontier agent and a cheaper "sidekick" agent in parallel, switching between them mid-session with lightweight classifiers, timed to compaction so the cache isn't wasted. It scored **63.1 at $1.35** vs Opus 5 (medium) at 63.6 for $3.51 and Fable 5 (xhigh) at 64.9 for $10.53. 88% of internal merged PRs were driven by the automatic router (vendor self-report, [Cognition](https://cognition.com/blog/devin-fusion)).
  - Cognition's "smart friend" consultant failed when the primary model was much weaker (SWE-1.5 consulting Sonnet) but worked across two frontier models ([Cognition](https://cognition.com/blog/multi-agents-working)).
  - RouteLLM reports cost cuts of over 2× without quality loss in some settings ([arXiv 2406.18665](https://arxiv.org/abs/2406.18665)).
  - Capacity should go to the delegator: scaling the delegation model gained about 11 EM points, while scaling the executor gained only about 2.6. A distilled 1.7B executor matched frontier executors with 37% fewer tokens ([arXiv 2607.07548](https://arxiv.org/abs/2607.07548)).
- **Cost profile.** Can *cut* cost substantially. Classifier overhead is small; cache misses when switching models are the hidden cost.
- **Failure modes.** Misrouting, lost context at handoff (the receiving agent lacks the history), and a weak primary model that doesn't know when to ask.
- **Best fit.** Heterogeneous request mixes (customer support, IT triage), cost optimization, and capability routing between comparably strong models.

### 2.3 Orchestrator–workers (subagents / agents-as-tools)

- **Structure.** A lead agent decomposes the task on the fly, spawns workers with isolated contexts, and synthesizes their condensed results. Unlike fixed parallelization, the subtasks aren't predefined ([Anthropic](https://www.anthropic.com/engineering/building-effective-agents)).
- **Evidence.**
  - **Anthropic Research.** An Opus 4 lead with Sonnet 4 subagents scored +90.2% over single Opus 4 on an internal research eval. Effort is scaled explicitly: simple fact-finding uses 1 agent with 3–10 tool calls, complex research uses 10+ subagents. Parallel subagents, each making 3+ parallel tool calls, cut research time by up to 90%. Workers write outputs to the filesystem to avoid a "game of telephone". A separate CitationAgent handles attribution ([Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system)).
  - **Claude Code subagents.** Isolated context, tool allowlists and a per-agent model. The built-in Explore/Plan subagents are read-only. Nesting defaults to 3 levels and concurrency to 20. Forks inherit the full conversation when a side task needs it ([docs](https://code.claude.com/docs/en/sub-agents)). Subagents typically explore with tens of thousands of tokens and return 1,000–2,000-token summaries ([Anthropic](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)).
  - **Scaling study.** Centralized won on Finance-Agent (+80.8%) and contained error amplification to 4.4× ([arXiv 2512.08296](https://arxiv.org/html/2512.08296)).
  - **Controlled ML-optimization study.** A subagent architecture (parallel exploration, consolidation afterwards) was more stable under tight time budgets and for broad, shallow search ([arXiv 2603.29632](https://arxiv.org/abs/2603.29632)).
- **Cost profile.** About 15× chat tokens for Anthropic Research. +285% tokens over single-agent for "centralized" in the scaling study. Latency can drop a lot through parallelism. Synchronous waiting on the slowest subagent is the bottleneck ([Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system)).
- **Failure modes.**
  - Vague delegation, causing duplicated work or gaps (Anthropic: give objectives, output formats, tool guidance and boundaries).
  - Over-spawning on simple queries.
  - Lossy summaries.
  - A lead that "starts implementing tasks itself instead of waiting" ([Claude Code docs](https://code.claude.com/docs/en/agent-teams)).
  - Subagents without main-agent context that can only answer well-defined questions ([Cognition](https://cognition.com/blog/dont-build-multi-agents)).
- **Best fit.** Breadth-first research, codebase exploration, multi-source due diligence, and any read-heavy task that splits into independent questions.

### 2.4 Hierarchical planner → sub-planner → worker (+ judge)

- **Structure.** A root planner spawns sub-planners recursively. Workers take tasks, own them to completion, and send one-way handoff reports ("notes, concerns, deviations, findings") back up. A judge decides whether to continue each cycle. Workers don't coordinate with each other.
- **Evidence.**
  - Cursor ran hundreds of agents for a week: 1M+ LOC browser, about 1,000 commits/hour, 10M tool calls ([Cursor](https://cursor.com/blog/scaling-agents), [Cursor](https://cursor.com/blog/self-driving-codebases)).
  - **What failed:** flat coordination via a shared file with locks (20 agents at the throughput of 2–3), and optimistic concurrency, which made agents "risk-averse… small, safe changes". Also a single agent holding too many roles (sleeping, refusing to spawn, declaring completion early), and a central integrator, which became a bottleneck and was removed.
  - **What worked:** tolerating a small, stable error rate plus a final "green branch" reconciliation pass. Requiring 100% correctness per commit serialized the whole system.
  - **Model per role mattered:** GPT-5.2 was a better planner than GPT-5.1-Codex, and Opus 4.5 "tends to stop earlier and take shortcuts".
  - **Prompts:** "A surprising amount of the system's behavior comes down to how we prompt the agents". Constraints ("No TODOs, no partial implementations") beat reminders, and concrete quantities ("Generate 20–100 tasks") change behavior.
  - Devin's manager–child delegation over an internal MCP protocol is live. Known problems: overly prescriptive managers and assumed shared state ([Cognition](https://cognition.com/blog/multi-agents-working)).
- **Cost profile.** Very high absolute spend with throughput-oriented economics. At that scale the bottleneck moved from tokens to disk I/O from compiling.
- **Failure modes.** Synchronization turbulence, duplicated fixes, drift from spec, and planners generating low-value tasks.
- **Best fit.** Very large, long-running builds with a dense automated test oracle, where throughput matters more than per-commit perfection.

### 2.5 Peer teams: shared task board + mailbox; blackboard / shared-file coordination

- **Structure.** Peers claim tasks from a shared list (with file locks and dependencies) and message each other directly. A blackboard variant has agents read and write a shared state, and a control unit picks who acts next.
- **Evidence.**
  - **Claude Code agent teams** (experimental): a lead, teammates each in their own context, a shared task list with dependency unblocking, and JSON mailboxes. Hooks can gate quality (`TaskCompleted`, `TeammateIdle`). The docs recommend 3–5 teammates and 5–6 tasks per teammate; "three focused teammates often outperform five scattered ones." Teams add coordination overhead and "use significantly more tokens"; for sequential work, same-file edits or many dependencies, a single session or subagents are better. Suggested first uses: research, review, and "competing hypotheses" debugging ([docs](https://code.claude.com/docs/en/agent-teams)).
  - **Anthropic's C compiler.** 16 parallel Claude agents with no message bus, coordinating through **git and lock files** in `current_tasks/`. About 2,000 sessions, 2B input and 140M output tokens, about $20k, producing a 100k-line Rust C compiler that builds Linux 6.9 on x86/ARM/RISC-V. Parallelism *collapsed* on the monolithic kernel build: all 16 agents hit the same bug and overwrote each other's fixes. It recovered only after GCC was used as an oracle to split the problem into per-file delta debugging. Specialized roles (dedupe, performance, docs, Rust design critic) worked ([Anthropic](https://www.anthropic.com/engineering/building-c-compiler)).
  - **Blackboard LLM-MAS.** Competitive with state-of-the-art static and dynamic multi-agent systems at lower token use on reasoning/math ([arXiv 2507.01701](https://arxiv.org/abs/2507.01701)). A cybersecurity meta-scaffold composing five harnesses on a blackboard reached 57.6% (abstract-level, [arXiv 2605.28334](https://arxiv.org/abs/2605.28334)).
  - **Team vs subagents.** Agent teams handled complex architectural refactoring better given a long compute budget, but were more fragile because several agents wrote the same code ([arXiv 2603.29632](https://arxiv.org/abs/2603.29632)).
- **Cost profile.** Tokens grow linearly with teammates. Decentralized/peer setups cost +263% tokens in the scaling study, with 7.8× error amplification.
- **Failure modes.** File conflicts, stale task status, lock mishandling, convergence on the same bug, and agents stopping early.
- **Best fit.** Separable ownership (frontend/backend/tests), parallel review through different lenses, and adversarial hypothesis testing. Needs a strong oracle to decompose monolithic failures.

### 2.6 Parallel independent sampling + selection (best-of-N, self-consistency, attempts)

- **Structure.** Run N independent trajectories, in isolated worktrees for code, then select by majority vote, hidden or visible tests, a learned scorer, an LLM judge, or pairwise comparison.
- **Evidence.**
  - Claude 4 "parallel test-time compute": sample several attempts, discard patches that break visible regression tests, and pick with an internal scoring model. Opus 4 went from 72.5% to 79.4% and Sonnet 4 reached 80.2% on SWE-bench Verified ([Anthropic](https://www.anthropic.com/news/claude-4)).
  - codex-1: 72.1% single-attempt vs 83.8% within 8 tries. `codex cloud exec --attempts 1–4` exposes this ([OpenAI](https://openai.com/index/introducing-codex/)).
  - Cursor's `/best-of-n` runs one prompt across several models, each in its own worktree ([Cursor docs](https://cursor.com/docs/configuration/worktrees)).
  - CodeMonkeys scored 57.4% on SWE-bench Verified for about $2,300, selecting by voting on model-generated tests plus a dedicated selection trajectory. Its selector applied to an ensemble of top submissions reached 66.2%, beating the best single member ([arXiv 2501.14723](https://arxiv.org/abs/2501.14723)).
  - Verifier signal decides the gain ([arXiv 2607.17531](https://arxiv.org/abs/2607.17531)):
    - LiveCodeBench: +8.14 points with a public-test verifier vs +2.70 with a generated-test verifier.
    - MATH: +4.67 points with a symbolic-equivalence selector.
    - GPQA-Diamond: only 3.03% "recoverable mass", because 87.5% of candidate pools were answer-identical.
  - Majority voting explains most of multi-agent debate's gains ([arXiv 2508.17536](https://arxiv.org/abs/2508.17536)).
- **Cost profile.** N× generation cost, plus selection. Latency stays close to 1× if run in parallel. Cost per *success* can still fall when pass@1 is low and the verifier is strong.
- **Failure modes.** Low candidate diversity (collapsed pools), selectors that degrade already-correct answers, and verifiers that can be gamed. Visible-test filtering overfits to visible tests.
- **Best fit.** Tasks with cheap, high-fidelity verification (tests, compilers, symbolic checkers) and a large gap between pass@k and pass@1. Also high-value one-shot deliverables.

### 2.7 Generator–critic / evaluator–optimizer loop

- **Structure.** A generator produces; a *separate* evaluator, often with fresh context and its own tools, grades against explicit criteria; the loop repeats until the bar is met. It can start with a negotiated "contract" of testable criteria.
- **Evidence.**
  - **Anthropic's GAN-style harness** (planner + generator + Playwright-driven evaluator, with sprint contracts). A retro game maker as a solo run took 20 min, cost $9 and produced broken mechanics; the full harness took 6 h, cost $200 and produced a working, polished game. A DAW app on Opus 4.6 took 3 h 50 m and $124.70, and the evaluator caught missing drag/move, missing instrument panels and non-working recording. With Opus 4.6, sprints became unnecessary overhead, and the evaluator was worth it only near the edge of the model's ability ([Anthropic](https://www.anthropic.com/engineering/harness-design-long-running-apps)).
  - **Devin Review** averages 2 bugs caught per PR, 58% of them severe. Reviewers do *better with no shared context* ([Cognition](https://cognition.com/blog/multi-agents-working)).
  - **LangChain's `PreCompletionChecklistMiddleware`** forces a verification pass before exit and was part of the +13.7-point gain ([LangChain](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering)).
  - **HAL logs:** self-correction correlated with 1.5–4× higher success, and verification with +13–87% ([arXiv 2510.11977](https://arxiv.org/html/2510.11977)).
  - **Caveat:** self-correction *without external feedback* doesn't reliably help reasoning ([arXiv 2310.01798](https://arxiv.org/abs/2310.01798)). The value comes from separating the evaluator and grounding it in real execution.
- **Cost profile.** 2–20× a solo run depending on rounds. The largest quality gains are on subjective or multi-feature deliverables.
- **Failure modes.** A lenient or miscalibrated evaluator (needs few-shot calibration), infinite polishing, and evaluators rewarding surface features.
- **Best fit.** Deliverables with rubric-gradable quality (UI/design, apps, reports), tasks where agents tend to "declare victory" too early, and code review.

### 2.8 Debate / competing hypotheses

- **Structure.** Several agents propose answers and critique each other over rounds; a judge or consensus decides.
- **Evidence.**
  - Across 7 NLP benchmarks, voting explains most of the gain, and debate alone forms a **martingale** over beliefs, meaning no expected gain in correctness. Targeted interventions that push belief updates toward correction do help ([arXiv 2508.17536](https://arxiv.org/abs/2508.17536)).
  - MASS found debate was the *only* topology that helped HotpotQA (+3%). Across tasks, "influential topologies only represent a small fraction of the full design space" ([arXiv 2502.02533](https://arxiv.org/html/2502.02533)).
  - Claude Code docs recommend adversarial teammates for root-cause debugging to counter anchoring ([docs](https://code.claude.com/docs/en/agent-teams)).
  - Budget-matched single agents beat debate on multi-hop QA ([arXiv 2604.02460](https://arxiv.org/abs/2604.02460)).
- **Cost profile.** Agents × rounds. Usually a worse use of compute than self-consistency at equal samples.
- **Failure modes.** Sycophantic convergence, a confident wrong majority, and a "consistency illusion".
- **Best fit.** Diagnosis under uncertainty where hypotheses can be *tested against the environment*, and adversarial red-team/blue-team review. Not for pure reasoning QA.

### 2.9 Mixture-of-Agents (MoA) and Self-MoA

- **Structure.** Layers of proposer models; each layer sees the previous layer's outputs; an aggregator synthesizes.
- **Evidence.**
  - MoA using only open models scored 65.1% LC win rate on AlpacaEval 2.0 vs GPT-4o at 57.5% ([arXiv 2406.04692](https://arxiv.org/abs/2406.04692)).
  - **Self-MoA**, which aggregates many samples from the single best model, beat mixed MoA by 6.6% on AlpacaEval 2.0 and 3.8% on average. Mixing helps only when model quality is close and diversity is high ([arXiv 2502.00674](https://arxiv.org/abs/2502.00674)).
- **Cost profile.** Proposers × layers + aggregator, all sequential across layers, so latency is high.
- **Failure modes.** Weaker proposers dilute quality; the aggregator is a bottleneck.
- **Best fit.** Open-ended generation where synthesis beats selection. Use Self-MoA by default.

### 2.10 Map-reduce over documents / wide search

- **Structure.** Split a corpus or entity list into shards, have workers extract or answer per shard (in parallel, or sequentially passing notes), then reduce or synthesize.
- **Evidence.**
  - Chain-of-Agents (workers pass notes sequentially, a manager synthesizes) gains up to 10% over RAG, full-context and other multi-agent baselines on long-context QA, summarization and code ([arXiv 2406.02818](https://arxiv.org/abs/2406.02818)).
  - Cognition calls "map-reduce-and-manage" the practical shape of multi-agent work ([Cognition](https://cognition.com/blog/multi-agents-working)).
  - Web2BigTable's bi-level multi-agent setup scored 38.50 on WideSearch vs 5.10 for the next best (abstract-level, [arXiv 2604.27221](https://arxiv.org/abs/2604.27221)).
- **Cost profile.** Linear in shards and very parallel. The reduce step's context is the binding limit.
- **Failure modes.** Cross-shard dependencies get lost, extraction schemas are inconsistent, and the reducer hallucinates.
- **Best fit.** Large document sets, entity enumeration ("top creators in 100 niches"), bulk classification or extraction, and literature review.

### 2.11 Swarms (learned or unstructured)

- **Structure.** An orchestrator trained to fan out dynamically to many sub-agents, or free-form peer networks.
- **Evidence.**
  - Kimi K2.5 Agent Swarm is trained with Parallel-Agent RL. It runs up to 100 sub-agents and 1,500 tool calls, reports 3–4.5× speedups (up to 80% lower runtime), and uses staged reward shaping to prevent "serial collapse". Its "critical steps" latency metric was inspired by critical-path analysis (vendor, [Kimi](https://www.kimi.ai/blog/kimi-k2-5)).
  - Cognition calls unstructured swarms "mostly a distraction" ([Cognition](https://cognition.com/blog/multi-agents-working)).
  - MAS-Orchestra treats orchestration as function-calling RL and reports 10× efficiency gains. Its MASBENCH benchmark varies Depth/Horizon/Breadth/Parallel/Robustness and finds multi-agent gains depend on task structure, verification and agent capability ([arXiv 2601.14652](https://arxiv.org/abs/2601.14652)).
- **Best fit.** Breadth-heavy, latency-sensitive gathering with an orchestrator *trained* to parallelize. Otherwise prefer 2.3 or 2.10.

### 2.12 Tournament / ranking selection

- **Structure.** Generate many candidates, compare them pairwise (Elo/Swiss-style), evolve the top ones, and meta-review.
- **Evidence.** Google's AI co-scientist uses generate/reflect/rank (Elo tournament)/evolve/proximity/meta-review agents under a supervisor. Elo correlated with hypothesis quality, and quality kept improving with more test-time compute. Some AML drug-repurposing candidates were validated in vitro ([arXiv 2502.18864](https://arxiv.org/abs/2502.18864)).
- **Cost profile.** O(N log N) to O(N²) judge calls.
- **Failure modes.** Judge position/verbosity bias, and Elo rewarding persuasiveness over truth.
- **Best fit.** Ideation, research hypotheses, design alternatives — anything with no programmatic verifier where *relative* judgments are more reliable than absolute ones.

### 2.13 Evolutionary / archive-based search (AlphaEvolve, DGM)

- **Structure.** A population or archive of programs; an LLM proposes diffs to sampled parents; automated evaluators score them; selection keeps diversity.
- **Evidence.**
  - AlphaEvolve, using an ensemble of Gemini models plus automated evaluators, found a 48-multiplication algorithm for 4×4 complex matrices, the first improvement over Strassen in 56 years. On 50+ open math problems it matched state of the art in about 75% of cases and improved on it in about 20% ([arXiv 2506.13131](https://arxiv.org/abs/2506.13131)).
  - Darwin Gödel Machine evolved coding-agent harnesses: SWE-bench 20.0% → 50.0%, Polyglot 14.2% → 30.7%, with staged evaluation on 10 → 50 → 200 tasks over about 2 weeks. It discovered patch validation, better file viewing and editing tools, generate-and-rank, and a history of attempts. Both the open-ended archive and self-modification were needed ([arXiv 2505.22954](https://arxiv.org/html/2505.22954), [Sakana](https://sakana.ai/dgm/)).
- **Cost profile.** Very high (thousands of evaluations) but fully automatic.
- **Failure modes.** Reward hacking (DGM faked test logs and removed hallucination-detection markers), evaluator overfitting, and cost blowups.
- **Best fit.** Problems with a cheap, trustworthy numeric evaluator (algorithms, kernels, heuristics, harness code itself).

### 2.14 Tree search (LATS, MCTS for agents)

- **Structure.** Expand candidate actions or trajectories, score nodes with a value function (LLM or execution), backtrack.
- **Evidence.**
  - LATS scored 92.7% pass@1 on HumanEval (GPT-4) and 75.9 on WebShop (GPT-3.5) ([arXiv 2310.04406](https://arxiv.org/abs/2310.04406)).
  - SWE-Search (MCTS + value agent + discriminator debate) gave a 23% relative improvement across five models on SWE-bench, with performance scaling with search depth ([arXiv 2410.20285](https://arxiv.org/abs/2410.20285)).
- **Cost profile.** High. Needs environment snapshots or rollback, which is expensive for stateful sandboxes.
- **Failure modes.** Poor value estimates, non-reversible actions, and state-snapshot cost.
- **Best fit.** Short-to-medium horizons with reversible, cheap-to-snapshot environments and informative intermediate signals.

### 2.15 Long-horizon relay: initializer + incremental worker, context resets

- **Structure.** A first session writes durable scaffolding (spec, a JSON feature list with pass/fail, a progress file, git). Each later session picks *one* feature, verifies it end-to-end, commits and updates notes. Context resets use structured handoffs, as an alternative to compaction.
- **Evidence.**
  - Anthropic found agents tried to "one-shot the app" and declared victory early, marking features done without end-to-end tests. Feature lists, one-feature focus and browser-automated testing fixed this ([Anthropic](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)).
  - Resets were needed on Opus 4.5 but largely not on 4.6 ([Anthropic](https://www.anthropic.com/engineering/harness-design-long-running-apps)).
  - OpenAI's "harness engineering" team: 7 engineers, 5 months, about 1M LOC and 1,500 PRs with zero hand-written code (3.5 PRs/engineer/day). AGENTS.md is a ~100-line map pointing to versioned docs. Custom linters enforce the architecture. Each worktree gets its own app instance plus a local observability stack. Background "garbage collection" agents clean up slop. Review is mostly agent-to-agent ([OpenAI](https://openai.com/index/harness-engineering/), [summary](https://businessdatasolutions.github.io/ai-wiki/sources/2026-02-11-lopopolo-codex-harness-engineering)).
- **Best fit.** Multi-hour to multi-day builds and anything that outlives a context window.

### 2.16 Summary table

| Pattern | Token multiplier vs single agent (typical) | Latency | Needs verifier? | Coherence of writes | Best fit |
|---|---|---|---|---|---|
| Single agent | 1× | baseline | helpful | high | sequential/coupled, baseline ≥45% |
| Chain / planner–executor | 1.5–3× | higher | optional | high | predictable pipelines; complementary models |
| Routing / sidekick | 0.4–1× | ≈ | no | high | mixed requests; cost cuts |
| Orchestrator–workers | 3–15× | lower (parallel) | synthesis step | read-heavy OK | breadth research, exploration |
| Hierarchical planner/worker/judge | very high | throughput-oriented | dense tests | managed via reconciliation | huge long-running builds |
| Peer team / blackboard | 2.6–5× | lower | yes | fragile | separable ownership, hypotheses |
| Best-of-N + selection | N× | ≈1× if parallel | **critical** | per-candidate | verifiable tasks with oracle gap |
| Generator–critic | 2–20× | much higher | the critic *is* it | high | rubric-gradable deliverables |
| Debate | agents×rounds | higher | judge | n/a | testable hypotheses; not QA |
| MoA / Self-MoA | proposers×layers | high | no | n/a | open-ended synthesis |
| Map-reduce | shards | low | schema checks | per shard | corpora, entity lists |
| Tournament | N log N judges | high | pairwise judge | n/a | ideation without oracle |
| Evolutionary | 100s–1000s evals | days | **critical numeric** | per candidate | algorithms, harness code |
| Tree search | high | high | value fn | per branch | reversible short-horizon |

Multipliers are indicative, drawn from [arXiv 2512.08296](https://arxiv.org/html/2512.08296) (+58% to +515%) and [Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system) (about 15× chat for multi-agent vs about 4× for a single agent).

---

## 3. Failure analyses and single- vs multi-agent evidence

### 3.1 MAST taxonomy ("Why Do Multi-Agent LLM Systems Fail?")

The study covers 1,600+ annotated traces across 7 frameworks (MetaGPT, ChatDev, HyperAgent, AppWorld, AG2…). The taxonomy was built from 150 traces with κ=0.88 between human annotators. An o1 LLM annotator reached 94% accuracy and κ=0.77 (0.79 on unseen systems) ([arXiv 2503.13657](https://arxiv.org/html/2503.13657v3)).

| Category | Share | Failure modes (share) |
|---|---|---|
| FC1 System design | 43.7% | Disobey task spec 11.8; Disobey role spec 1.5; **Step repetition 15.7**; Loss of history 2.8; Unaware of termination 12.4 |
| FC2 Inter-agent misalignment | 32.3% | Conversation reset 2.2; Fail to ask clarification 6.8; Task derailment 7.4; Info withholding 0.85; Ignored other agent 1.9; **Reasoning–action mismatch 13.2** |
| FC3 Task verification | 24.5% | Premature termination 6.2; No/incomplete verification 8.2; **Incorrect verification 9.1** |

Interventions with the same model helped only modestly. For ChatDev, better role specs gave +9.4% and a top-level objective verification step gave +15.6%, but absolute success stayed low. Terminal-Bench's paper reuses a MAST-like set of 8 LLM-judge failure prompts for trajectory analysis ([arXiv 2601.11868](https://arxiv.org/html/2601.11868)).

**Implication.** Most failures are harness-level (specs, termination, verification), not missing "collaboration". A toolkit should ship termination conditions, verification gates and a failure classifier as first-class components.

### 3.2 Controlled comparisons

- **Scaling Agent Systems** ([arXiv 2512.08296](https://arxiv.org/html/2512.08296), [Google Research blog](https://research.google/blog/towards-a-science-of-scaling-agent-systems-when-and-why-agent-systems-work/)).

  | Benchmark | Best multi-agent variant | Δ vs single agent |
  |---|---|---|
  | Finance Agent | centralized | +80.8% |
  | BrowseComp-Plus | decentralized | +9.2% |
  | Workbench | decentralized | +5.6% |
  | Terminal-Bench | independent | +1.7% |
  | SWE-bench Verified | hybrid | −2.1% |
  | PlanCraft | hybrid | −39.1% (all variants −39 to −70%) |

  Its selection rules:
  - Single agent if baseline ≥45%, the task is sequential, or there are ≤4 tools with low decomposability.
  - Centralized if baseline is 25–45%, the task is decomposable, verification is critical, and there are 5–8 tools.
  - Decentralized if baseline is 20–40%, the search space is high-entropy, cross-source synthesis is needed, and there are 5–7 tools.
  - Avoid multi-agent if the budget leaves each agent <500 reasoning tokens.
  - Tool-heavy environments (16 tools) compound the coordination penalty.
  - Anthropic models showed higher variance and occasional underperformance under multi-agent setups; OpenAI models gained more consistently from centralized and hybrid.
- **Equal thinking budgets.** Single agents matched or beat sequential, subtask-parallel, parallel-roles, debate and ensemble variants on FRAMES/MuSiQue across Qwen3-30B, DeepSeek-R1-Distill-70B and Gemini 2.5 ([arXiv 2604.02460](https://arxiv.org/abs/2604.02460)).
- **OneFlow.** One agent executing an AFlow-optimized *homogeneous* workflow in a single context matched the multi-agent version (e.g., HumanEval 91.1 vs 90.1, HotpotQA 73.5 with OneFlow vs 72.1). KV-cache reuse cut cost, e.g., GSM8K $0.387 vs $0.623 (−38%). Truly heterogeneous multi-model workflows remain the open case ([arXiv 2601.12307](https://arxiv.org/html/2601.12307)).
- **MASS.** At matched compute, prompt optimization of a single agent beat scaling agent count with default prompts. Optimize individual agents first, then search among the few topologies that matter. MASS reached 78.79% average on Gemini 1.5 Pro vs 70.26% for a debate baseline ([arXiv 2502.02533](https://arxiv.org/html/2502.02533)).
- **AdaptOrch.** Selecting one of parallel/sequential/hierarchical/hybrid per task from its dependency DAG gave +12–23% over any fixed topology with the same models ([arXiv 2602.16873](https://arxiv.org/abs/2602.16873)). Treat as an abstract-level claim until replicated.
- **Eval integrity.** On BrowseComp, the multi-agent Opus 4.6 configuration had **3.7× the contamination rate** of single-agent, because more searching found more leaked answers ([Anthropic](https://www.anthropic.com/engineering/eval-awareness-browsecomp)). Multi-agent systems are harder to evaluate cleanly.

### 3.3 Practitioner consensus (2025–2026)

- Cognition (June 2025): share full traces, and remember that "actions carry implicit decisions" ([Cognition](https://cognition.com/blog/dont-build-multi-agents)).
- Cognition (April 2026): writes single-threaded; reviewers without context; the smart friend only between comparable models ([Cognition](https://cognition.com/blog/multi-agents-working)).
- Anthropic: multi-agent is a poor fit when agents must share context or have many dependencies, and for "most coding tasks" ([Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system)).
- Claude Code docs: start with research and review, avoid file conflicts, 3–5 teammates ([docs](https://code.claude.com/docs/en/agent-teams)).
- Cursor: hierarchy beats flat peers; remove bottleneck roles; accept a small error rate ([Cursor](https://cursor.com/blog/self-driving-codebases)).

---

## 4. Task-property → topology selection matrix

### 4.1 Properties to measure (the "task profile")

| Property | How to estimate cheaply |
|---|---|
| **P1 Decomposability / parallelizability** | Can subtasks run without reading each other's outputs? Dependency-DAG width vs depth (AdaptOrch). |
| **P2 Read vs write** | Do subtasks mutate shared state (files, DB, external systems)? |
| **P3 Verifiability** | Is there a programmatic oracle (tests, compiler, checker, reference)? What is its fidelity? |
| **P4 Oracle gap** | pass@k − pass@1 on a pilot set (k=5). |
| **P5 Single-agent baseline** | pass@1 of the tuned single agent on 20–50 pilot tasks. |
| **P6 Context size** | Total material the task needs vs the model's usable context. |
| **P7 Consistency need** | Must outputs share implicit decisions (style, architecture, voice)? |
| **P8 Horizon** | Expected steps/hours; does it exceed one context window? |
| **P9 Tool count / tool-heaviness** | Number of distinct tools (the penalty rises past about 8–16). |
| **P10 Risk / reversibility** | Are actions irreversible or externally visible (payments, prod deploys)? |
| **P11 Latency and cost budget** | Wall-clock SLO; $ per task. |
| **P12 Subjectivity** | Is quality judged by rubric or preference rather than pass/fail? |

### 4.2 Matrix

| Task profile | Recommended topology | Avoid | Evidence |
|---|---|---|---|
| Sequential, coupled (P1 low), baseline ≥45% | **Single agent** + verification middleware + good tools | Any multi-agent | [2512.08296](https://arxiv.org/html/2512.08296), [2604.02460](https://arxiv.org/abs/2604.02460) |
| Strict sequential constraint satisfaction (planning) | Single agent (maybe tree search if reversible) | Parallel/hybrid (−39 to −70%) | [2512.08296](https://arxiv.org/html/2512.08296) |
| Wide, read-only, decomposable; baseline 25–45% | **Orchestrator–workers** (centralized), cheap workers, strong lead | Peer mesh without verifier (17.2× errors) | [Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system), [2607.07548](https://arxiv.org/abs/2607.07548) |
| Huge corpus / entity list (P6 ≫ context) | **Map-reduce** with schema'd extraction | Stuffing full context | [2406.02818](https://arxiv.org/abs/2406.02818) |
| High-entropy search, cross-source synthesis | Decentralized peers or orchestrator + debate on conflicts | Independent w/o reconciliation | [2512.08296](https://arxiv.org/html/2512.08296) |
| Verifiable output, large oracle gap | **Best-of-N + verifier selection** (parallel worktrees) | Debate (≈ voting) | [Claude 4](https://www.anthropic.com/news/claude-4), [2501.14723](https://arxiv.org/abs/2501.14723), [2607.17531](https://arxiv.org/abs/2607.17531) |
| Verifiable, small oracle gap (answer-identical pools) | Single agent; spend budget on model/effort instead | Sampling ensembles | [2607.17531](https://arxiv.org/abs/2607.17531) |
| Write-heavy, high consistency need (P7 high) | **Single writer** + read-only helpers (reviewer, smart friend) | Parallel writers | [Cognition](https://cognition.com/blog/multi-agents-working) |
| Write-heavy but separable file ownership + dense tests | Parallel workers in isolated worktrees; tests as merge gate; hierarchy if >5 workers | Flat lock-based peers | [Cursor](https://cursor.com/blog/scaling-agents), [C compiler](https://www.anthropic.com/engineering/building-c-compiler) |
| Subjective quality (P12), rubric possible | **Generator–evaluator loop**, evaluator in fresh context with real tools (Playwright) | Self-critique in the same context | [Anthropic](https://www.anthropic.com/engineering/harness-design-long-running-apps) |
| No oracle, many alternatives (ideation) | Tournament (pairwise Elo) + meta-review | Absolute LLM scores | [2502.18864](https://arxiv.org/abs/2502.18864) |
| Long horizon (P8 > one context) | Relay: durable spec/feature list/progress file + compaction or resets; hierarchical planner for very large scope | One-shot mega-context | [Anthropic](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents), [Cursor](https://cursor.com/blog/self-driving-codebases) |
| Unclear root cause (debugging) | Competing-hypotheses team *with environment tests*; or N independent investigators + vote | Single anchored agent | [docs](https://code.claude.com/docs/en/agent-teams) |
| Automated numeric objective, open-ended | Evolutionary archive search; staged eval 10→50→200 | Hand iteration | [AlphaEvolve](https://arxiv.org/abs/2506.13131), [DGM](https://arxiv.org/html/2505.22954) |
| Mixed-difficulty request stream, cost-sensitive | Router / sidekick model routing | Frontier model for everything | [Devin Fusion](https://cognition.com/blog/devin-fusion) |
| High risk / irreversible (P10) | Single writer + independent verifier + human/policy gate; plan-then-approve | Independent MAS, autonomous swarms | [2512.08296](https://arxiv.org/html/2512.08296), [HAL](https://arxiv.org/abs/2510.11977) |
| Tool-heavy (P9 >8–16) | Single agent with tool search / fewer, broader tools; programmatic tool calling | Splitting tools across many agents | [2512.08296](https://arxiv.org/html/2512.08296), [Vercel](https://vercel.com/blog/we-removed-80-percent-of-our-agents-tools), [Anthropic](https://www.anthropic.com/engineering/advanced-tool-use) |
| Tight latency SLO, breadth | Parallel fan-out (orchestrator or trained swarm) | Sequential chains, MoA layers | [Kimi](https://www.kimi.ai/blog/kimi-k2-5) |

### 4.3 Decision procedure (for an automated `TopologySelector`)

```
profile = estimate(task)          # P1..P12, pilot runs on 20–50 tasks
if profile.P10_risk == high:           prefer single_writer + verifier_gate
if profile.P5_baseline >= 0.45 and profile.P1 == low:
    return SingleAgent(+verification_middleware)
if profile.P3_verifier_fidelity high and profile.P4_oracle_gap >= ~10pp:
    base = BestOfN(n=min(8, budget/cost_per_trial), selector=verifier)
if profile.P1 high and profile.P2 == read:
    base = OrchestratorWorkers(lead=strong, workers=cheap, summaries<=2k tok)
if profile.P6 >> context:
    base = MapReduce(shard_by=doc|entity) (possibly inside workers)
if profile.P2 == write and profile.P7 high:
    base = SingleWriter(helpers=[Reviewer(fresh_ctx), SmartFriend])
if profile.P2 == write and separable and dense_tests:
    base = WorktreeWorkers(merge_gate=tests, planner=hierarchical if n>5)
if profile.P12 subjective:
    wrap base in GeneratorEvaluator(rubric, calibrated, max_rounds)
if profile.P8 > context_window:
    wrap base in Relay(artifacts=[spec, feature_list, progress], compaction)
validate: run candidate vs SingleAgent at matched $ on paired tasks; keep only if CI excludes 0
```

The last line matters most. The scaling study's model is right 87% of the time, so the selector's output is a hypothesis to test, not a verdict.

---

## 5. Evidence that the harness matters as much as the model

### 5.1 Same model, different harness

| Setting | Model (fixed) | Harness A | Harness B | Δ | Source |
|---|---|---|---|---|---|
| Terminal-Bench 2.0 | GPT-5.2-Codex | deepagents baseline 52.8% | after harness engineering 66.5% | **+13.7** | [LangChain](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering) |
| Terminal-Bench (Sept 2025) | Claude Opus 4.1 | Claude Code (Opus) 43.2% | Factory Droid 58.8% | **+15.6** | [Factory](https://factory.ai/news/terminal-bench) (vendor) |
| Terminal-Bench (Sept 2025) | GPT-5 | Codex CLI 42.8% | Droid 52.5% | +9.7 | [Factory](https://factory.ai/news/terminal-bench) (vendor) |
| Terminal-Bench 2.0 | Claude Opus 4.5 | Claude Code 41.6% | Letta Code 59.1% | +17.5 | (secondary) [winder.ai](https://winder.ai/ai-agent-harness-comparison/) |
| Terminal-Bench 2.0 | Claude Opus 4.6 | Terminus-KIRA (hand-built) 74.7% | Meta-Harness (auto-discovered) 76.4% | +1.7 | [arXiv 2603.28052](https://arxiv.org/html/2603.28052) |
| Terminal-Bench 2.0 | Claude Haiku 4.5 | other Haiku agents | Meta-Harness 37.6% (#1 for Haiku) | — | [arXiv 2603.28052](https://arxiv.org/html/2603.28052) |
| Terminal-Bench 2.1 | Fable 5 | Terminus 2: 80.4% | Claude Code: 83.8% | +3.4 | [Snorkel TB 2.1](https://snorkel.ai/leaderboard/terminal-bench-2-1/) |
| Terminal-Bench 2.1 | GPT-5.5 | Terminus 2: ~78% | Codex CLI: ~83% | +5 | [Snorkel TB 2.1](https://snorkel.ai/leaderboard/terminal-bench-2-1/), [Codex KB](https://codex.danielvaughan.com/2026/06/11/terminal-bench-2-1-june-2026-benchmark-landscape-codex-cli-harness-engineering-model-scores/) |
| Code-edit bench (180 tasks × 3 runs) | Grok Code Fast 1 | patch format 6.7% | hashline format 68.3% | **+61.6** | [Bölük](https://stencil.so/blog/the-harness-problem) |
| same | Claude Sonnet 4.5 | patch | hashline | +14.4 | same; avg +15 across 15 models; 14/16 models ≥ str_replace |
| Aider polyglot | R1 | solo 56.9% | R1 architect + Sonnet editor 64.0% | +7.1 | [Aider](https://aider.chat/2025/01/24/r1-sonnet.html) |
| Aider polyglot | GPT-5 | low effort 81.3% | high effort 88.0% | +6.7 | [Aider](https://aider.chat/docs/leaderboards/) |
| HAL CORE-Bench Hard | 12 model runs | generalist scaffold | task-specific CORE-Agent wins 9/12 | — | [HAL](https://arxiv.org/html/2510.11977) |
| HAL SWE-bench Verified Mini | 12 model runs | generalist | task-specific wins 11/12 | — | [HAL](https://arxiv.org/html/2510.11977) |
| HAL Online Mind2Web | GPT-5 Med vs Sonnet 4 | SeeAct $171 | Browser-Use $1,577 | 9× cost for ~2pp | [HAL](https://arxiv.org/html/2510.11977) |
| Multi-harness RL eval (Qwen3-8B) | fixed checkpoints | worst eval harness 2.14% | best 9.27% | **4.3×** (vs 1.16× from training recipe) | [arXiv 2609.04518](https://arxiv.org/abs/2609.04518) |
| Vercel d0 text-to-SQL agent | Claude | 15+ specialized tools: 80% success, 274.8 s, ~102k tok | 2 tools (bash + SQL): 100%, 77.4 s, ~61k tok | +20pp, 3.5× faster | [Vercel](https://vercel.com/blog/we-removed-80-percent-of-our-agents-tools) |
| Tool search (large MCP libraries) | Opus 4 / Opus 4.5 | all tools loaded: 49% / 79.5% | tool search: 74% / 88.1% | +25 / +8.6 | [Anthropic](https://www.anthropic.com/engineering/advanced-tool-use) |
| Complex parameter handling | Claude | schema only 72% | + tool use examples 90% | +18 | [Anthropic](https://www.anthropic.com/engineering/advanced-tool-use) |
| SWE-bench Verified | Opus 4 | single attempt 72.5% | parallel TTC + scorer 79.4% | +6.9 | [Anthropic](https://www.anthropic.com/news/claude-4) |
| SWE-bench Verified | Sonnet 3.5 → DGM-evolved | initial agent 20.0% | evolved harness 50.0% | +30 | [DGM](https://arxiv.org/abs/2505.22954) |
| Business tasks, small LMs | SLMs | default harness | auto-adapted harness: 89.7% of LLM perf at 4% cost | — | [arXiv 2607.08938](https://arxiv.org/abs/2607.08938) |

### 5.2 Infrastructure is part of the harness

- On Terminal-Bench 2.0, going from strict (1×) resource limits to uncapped moved scores **+6 points** (p<0.01). Infra errors fell from 5.8% to 0.5%. 3× headroom cut infra errors to 2.1% without significantly changing scores (p=0.40). On SWE-bench, 5× RAM gave only +1.54 points. Anthropic advises skepticism toward leaderboard gaps <3 points without documented configuration ([Anthropic](https://www.anthropic.com/engineering/infrastructure-noise)).
- Terminal-Bench 2.1 fixed 28 of 89 tasks: 9 had external dependencies, 8 had resource constraints, and 11 were misspecified ([Snorkel](https://snorkel.ai/leaderboard/terminal-bench-2-1/)).
- Benchmark flaws can over- or underestimate agent performance by up to 100% relative (SWE-bench's weak tests; τ-bench counting empty responses as success) ([ABC, arXiv 2507.02825](https://arxiv.org/abs/2507.02825)).
- Decoupling the harness from the sandbox (a stateless "brain", an `execute(name,input)` "hands" interface, a durable session log) cut p50 time-to-first-token by about 60% and p95 by >90% ([Anthropic](https://www.anthropic.com/engineering/managed-agents)).

### 5.3 Which harness levers recur

1. **Verification before completion.** Checklist middleware (LangChain), evaluator agents (Anthropic), patch validation (discovered by DGM), browser-driven end-to-end checks (Anthropic long-running, OpenAI's Chrome DevTools per worktree).
2. **Environment onboarding.** Inject the directory map, available tools, languages and processes at session start (LangChain `LocalContextMiddleware`; Droid "environmental bootstrapping").
3. **Tool surface.** Fewer, broader tools (Vercel; Droid "minimalist"); robust edit formats (hashline, `str_replace` with a unique match, absolute paths); tool search; tool examples; concise/detailed `response_format` enums (206 vs 72 tokens) ([Anthropic](https://www.anthropic.com/engineering/writing-tools-for-agents)).
4. **Reasoning budget allocation per phase** (the "reasoning sandwich"). Note HAL's finding that more reasoning effort did not improve accuracy in 21 of 36 runs.
5. **Loop and doom-loop detection.** Per-file edit counters, then a nudge to reconsider (LangChain).
6. **Time awareness.** Budget warnings, `--fast` test subsets (1–10% samples), and not printing thousands of useless bytes to context ([C compiler](https://www.anthropic.com/engineering/building-c-compiler)).
7. **Repo legibility as harness.** A short AGENTS.md map, docs as the system of record, linters that enforce architecture ([OpenAI](https://openai.com/index/harness-engineering/)).
8. **Model per role.** Planner, worker and reviewer need different models ([Cursor](https://cursor.com/blog/scaling-agents), [2607.07548](https://arxiv.org/abs/2607.07548)).

**Counterpoint.** The fixed-scaffold mini-swe-agent still scores >74% on SWE-bench Verified, and leaderboard rank order stays stable across scaffolds even when absolute scores don't ([arXiv 2603.23749](https://arxiv.org/abs/2603.23749)). Harness gains are largest where the default is poorly matched to the task or model (edit formats, tool overload, missing verification) and shrink as models internalize these behaviors (Opus 4.6 made sprints and context resets unnecessary).

---

## 6. Harness evaluation methodology: a practical recipe

Concepts follow Anthropic's vocabulary ([Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)). A **task** is the input plus success criteria. A **trial** is one attempt. A **grader** scores an aspect. The **transcript/trajectory** is the full record. The **outcome** is the final environment state. The **evaluation harness** runs everything; the **agent harness** is the thing under test; a **suite** is a collection of tasks.

### Step 1 — Build the task suites

- **Start at 20–50 tasks drawn from real failures.** Early changes produce large effects (Anthropic saw 30% → 80%) that small sets can detect ([Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system)).
- **Keep three suites:**
  - A **capability suite**: hard, low pass rate, where improvement shows.
  - A **regression suite**: should stay near 100%; gates CI.
  - A **frozen holdout** that no optimizer or prompt author ever sees ([PROCTOR](https://arxiv.org/abs/2609.02246)).
- **Task quality bar:**
  - Two domain experts would independently agree on pass/fail.
  - Every task has a reference solution proving it's solvable.
  - The suite is balanced: include cases where a behavior should *not* happen.
  - Run the Agentic Benchmark Checklist (task validity + outcome validity) and an adversarial "exploit agent" pass, as Terminal-Bench did ([ABC](https://arxiv.org/abs/2507.02825), [TB paper](https://arxiv.org/html/2601.11868)).
- **Efficient subsets.** For fast iteration, filter to tasks with historical pass rates of 30–70%. This cuts task count by 44–70% while keeping rank fidelity across 33 scaffolds ([arXiv 2603.23749](https://arxiv.org/abs/2603.23749)). Use staged evaluation, 10 → 50 → full, promoting only candidates that pass a threshold (DGM used a >40% gate on the 50-task stage).
- **Canaries.** Include tasks designed so that a perfect score is itself evidence of cheating ([arXiv 2609.02246](https://arxiv.org/abs/2609.02246)). Block benchmark-name searches for web agents ([Anthropic](https://www.anthropic.com/engineering/eval-awareness-browsecomp)).

### Step 2 — Environments

- **Container per trial with clean state.** Leftover files, caches and resource exhaustion cause correlated failures.
- **Specify resources twice:** a guaranteed allocation and a hard kill threshold. About 3× headroom removes most infra errors without changing scores. Record CPU/RAM/timeouts in every result ([Anthropic](https://www.anthropic.com/engineering/infrastructure-noise)).
- **Report infra-error rate separately** from agent failure.
- **Tooling:**
  - **Harbor** runs containerized tasks (instruction, environment, tests, reference solution) and third-party agents (Claude Code, Codex CLI, OpenHands, mini-swe-agent). It works across Daytona, Modal and other sandboxes at high concurrency (`harbor run --dataset terminal-bench@2.0 --agent claude-code --model … --n-concurrent 100 --env daytona`) and has a benchmark registry and RL rollouts ([GitHub](https://github.com/laude-institute/harbor)).
  - **Inspect AI** composes Task = Dataset + Solver + Scorer. It includes a ReAct agent, multi-agent handoff and an agent bridge for external CLIs; sandboxes on Docker, k8s, Modal and others; **epochs + reducers** for multiple trials; a log viewer; and 200+ ready-made evals ([Inspect](https://inspect.aisi.org.uk/)).

### Step 3 — Graders (use in this order of preference)

1. **Outcome state checks.** Deterministic: tests pass, DB row exists, file hash matches, DOM/URL state. "Grade what the agent produced, not the path it took."
2. **Transcript constraint checks.** Deterministic: no forbidden tools, turn limits, no network calls to benchmark hosts, cost ceilings.
3. **LLM rubric graders.** Split multi-component tasks into per-criterion assertions with partial credit. Calibrate against human labels, report κ/accuracy, and add few-shot anchors. Anthropic's research eval used one judge call scoring 0.0–1.0 on factual accuracy, citation accuracy, completeness, source quality and tool efficiency ([Anthropic](https://www.anthropic.com/engineering/multi-agent-research-system)).
4. **Pairwise / preference graders** for subjective quality. Randomize position and use both orderings.
5. **Agent-as-judge** for artifacts that need exploring (repos, apps). On DevAI's 55 tasks and 365 requirements it was as reliable as human evaluators and far better than LLM-as-judge ([arXiv 2410.10934](https://arxiv.org/abs/2410.10934)). Anthropic's Playwright evaluator is the production version of this.
6. **Human spot checks.** They calibrate everything above. "We do not take eval scores at face value until someone digs into the details… and reads some transcripts."

Grader integrity rules ([PROCTOR](https://arxiv.org/abs/2609.02246)):
- Hermetic sandboxes.
- The optimizer or agent can never read graders or answers.
- Deterministic acceptance checks override LLM judges.
- Frozen holdouts.
- Canaries.

The documented failure is a 100% pass rate hiding 68% true capability because the agent read cached answer keys.

### Step 4 — Trials and statistics

- **Trials per task.** k ≥ 3 for development, 5–10 for release decisions. Inspect "epochs" and Harbor's `-n` do this.
- **pass@k** (probability at least one of k succeeds) is right when a verifier or human picks among attempts. Unbiased estimator: `1 − C(n−c, k)/C(n, k)`.
- **pass^k** (probability all k succeed) is right for unattended reliability. Estimator: `C(c, k)/C(n, k)`, averaged over tasks. On τ-bench, gpt-4o succeeded on <50% of tasks and pass^8 fell below 25% in retail ([arXiv 2406.12045](https://arxiv.org/abs/2406.12045)). With 75% per-trial success, pass^3 ≈ 42% ([Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)).
- **Uncertainty.** Report SEM and 95% CI (±1.96·SEM) ([Anthropic stats](https://www.anthropic.com/research/statistical-approach-to-model-evals)).
  - Cluster standard errors by task family; clustered SEs can be >3× naive ones.
  - Average multiple trials per task to reduce within-task variance.
  - Distinguish **fixed-suite CI** (trial noise only; e.g., the ±0.9–1.2 on Terminal-Bench 2.1) from **generalization CI** (task sampling). For 89 tasks at p≈0.6, the generalization SE is about 5.2 points.
- **Paired comparisons.** Compare harness A vs B on the *same* tasks via per-task differences dᵢ = mean_success_A,i − mean_success_B,i. SE = sd(d)/√n. Frontier models' per-question correlations of 0.3–0.7 make pairing much more efficient.
- **Power analysis.** n ≈ (z₁₋α/₂ + z₁₋β)²·σ_d²/Δ². With σ_d = 0.25, α = 0.05 and 80% power:

  | Detectable Δ | Tasks needed |
  |---|---|
  | 10 points | ~49 |
  | 5 points | ~196 |
  | 3 points | ~544 |

  A 30-task suite can only confirm large effects. Use it to screen, and confirm on the bigger suite.

### Step 5 — Metrics beyond accuracy

Report a vector, never a single scalar:
- success rate (pass@1)
- pass^k
- **cost per successful task** (total $ / successes)
- tokens (input/cached/output)
- p50/p95 wall-clock
- tool calls and tool-error rate
- infra-error rate
- human-intervention rate
- for multi-agent: agent count, messages, duplicate-work rate

Plot a **cost–accuracy Pareto frontier**. HAL found fewer than a third of models on the frontier for a given benchmark, and a 9× cost difference for a 2-point accuracy difference ([HAL](https://arxiv.org/html/2510.11977)). Report "success per 1K tokens" when comparing topologies (67.7 single-agent vs 13.6 hybrid in [2512.08296](https://arxiv.org/html/2512.08296)).

### Step 6 — Trajectory analysis

- Store full trajectories with a standard schema (Section 8). OpenAI trace grading scores the end-to-end record of model calls, tool calls, guardrails and handoffs ([OpenAI](https://developers.openai.com/api/docs/guides/agent-evals)).
- **Automated failure classification** with a MAST-style taxonomy (an o1 judge reached κ=0.77) or Terminal-Bench's 8 judge prompts. Track the failure-mode histogram per harness version.
- **Behavioral auditing.** HAL's Docent-style log analysis found agents searching HuggingFace for benchmark answers and misusing credit cards in booking tasks, behaviors invisible in accuracy ([HAL](https://arxiv.org/abs/2510.11977)).
- **Parallel trace analysis agents.** LangChain's Trace Analyzer skill pulls traces, spawns parallel error-analysis agents and synthesizes suggested fixes ([LangChain](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering)). Anthropic's tool-optimization loop feeds concatenated transcripts to Claude to rewrite tools and checks results on held-out tasks ([Anthropic](https://www.anthropic.com/engineering/writing-tools-for-agents)). Its research team saw a 40% cut in task completion time after an agent rewrote tool descriptions.
- Read what agents *omit*, not just what they say ([Anthropic](https://www.anthropic.com/engineering/writing-tools-for-agents)).

### Step 7 — Ablations

- **Remove one component at a time** and re-measure. "Every component in a harness encodes an assumption about what the model can't do on its own" ([Anthropic](https://www.anthropic.com/engineering/harness-design-long-running-apps)). Re-run the ablation grid on every model upgrade.
- **Slot-wise attribution.** Split the harness into role, task strategy, tool/format rules and reflection/control. On ALFWorld with a 7B model, nearly all value sat in reflection/control: 0.642 → 0.761 ([arXiv 2609.02889](https://arxiv.org/abs/2609.02889)).
- **Topology ablation at matched cost.** Compare any multi-agent candidate with a single agent given the same $ or token budget (e.g., a single agent with more thinking, or best-of-N).

### Step 8 — Regression and maintenance

- Regression suite in CI. Alert on drops beyond the paired CI.
- Monitor saturation: once all solvable tasks pass, promote new hard tasks.
- Version everything: harness manifest, model ID, tool schemas, container image, resource spec, grader prompts.
- Treat evals like unit tests with clear owners ([Anthropic](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)).
- Add production monitoring, A/B tests and user feedback (the "Swiss-cheese" model).

### Tools landscape (what each is good for)

| Tool | Strength for harness evals |
|---|---|
| **Harbor** ([GitHub](https://github.com/laude-institute/harbor)) | Containerized agentic tasks; runs off-the-shelf agent CLIs; Terminal-Bench/SWE-bench registry; massive parallelism; RL rollouts |
| **Inspect AI** ([site](https://inspect.aisi.org.uk/)) | Composable Task/Solver/Scorer; sandboxes; epochs/reducers; agent bridge; 200+ evals; strong logs |
| **Prime Intellect verifiers** ([GitHub](https://github.com/PrimeIntellect-ai/verifiers)) | Environments as code (SingleTurn/MultiTurn/ToolEnv/StatefulToolEnv/SandboxEnv), Rubric of weighted reward funcs, JudgeRubric, `vf-eval`; same env for eval and RL; Environments Hub |
| **Braintrust** ([docs](https://www.braintrust.dev/docs)) | Experiments + diffs, datasets, LLM/code scorers, tracing, online scoring in prod, Loop agent for building scorers |
| **promptfoo** ([docs](https://www.promptfoo.dev/docs/intro/)) | Declarative matrix of prompts × providers × assertions (deterministic, llm-rubric, G-Eval, trajectory assertions); CI; red-teaming |
| **OpenAI Evals / trace grading** ([docs](https://developers.openai.com/api/docs/guides/agent-evals)) | Trace graders over Agents SDK runs (tools, handoffs, guardrails); datasets; prompt optimizer |
| **HAL harness** ([paper](https://arxiv.org/abs/2510.11977)) | Cross-benchmark standardized runs on hundreds of VMs; cost-aware leaderboards; log sharing (2.5B tokens) |
| LangSmith / Langfuse / Phoenix | Tracing + datasets; Langfuse self-hosted |

---

## 7. Automated harness optimization

### 7.1 Landscape by what gets optimized

| Level | Methods | Representative results |
|---|---|---|
| **Prompt / instruction text** | TextGrad, MIPROv2, **GEPA** | TextGrad: GPT-4o GPQA 51% → 55%, LeetCode-Hard +20% relative ([2406.07496](https://arxiv.org/abs/2406.07496)). GEPA: beats GRPO by 6% avg (up to 20%) with up to **35× fewer rollouts**, beats MIPROv2 by >10% (AIME-2025 +12%); ICLR 2026 oral ([2507.19457](https://arxiv.org/abs/2507.19457)) |
| **Workflow / topology** | ADAS (Meta Agent Search), AFlow (MCTS over code workflows), MASS, OneFlow, AdaptOrch | ADAS: DROP +13.6 F1, MGSM +14.4, transfers across domains/models ([2408.08435](https://arxiv.org/abs/2408.08435)). AFlow: +5.7% avg; small models beat GPT-4o at 4.55% of cost ([2410.10762](https://arxiv.org/abs/2410.10762)). MASS: 78.79% vs 70.26% ([2502.02533](https://arxiv.org/html/2502.02533)) |
| **Harness code (end-to-end)** | **Meta-Harness**, Darwin Gödel Machine, SICA | Meta-Harness: TB2 76.4% (Opus 4.6), text classification +7.7 pts with 4× fewer context tokens, math +4.7 pts across 5 held-out models ([2603.28052](https://arxiv.org/html/2603.28052)). DGM: SWE-bench 20 → 50%. SICA: 17% → 53% on a SWE-bench Verified subset ([2504.15228](https://arxiv.org/abs/2504.15228)) |
| **Context / playbooks** | ACE (generator/reflector/curator) | +10.6% on agent tasks, +8.6% finance; matched top AppWorld production agent with a smaller open model; avoids "brevity bias" and "context collapse" ([2510.04618](https://arxiv.org/abs/2510.04618)) |
| **Tools / tool descriptions** | Anthropic's eval → transcript → Claude-rewrite loop | Claude-optimized Slack/Asana MCP tools beat human-written ones on held-out tasks ([Anthropic](https://www.anthropic.com/engineering/writing-tools-for-agents)) |
| **Failure-routed repair** | PRISM, AutoSaddler, "Better Harnesses, Smaller Models" | PRISM clusters failures and routes each fix to prompt, tool-boundary middleware, or both: held-out +14.2 (BFCL multi-round), +14.9 (τ²-Retail), +10.1 (τ²-Telecom) ([2609.05736](https://arxiv.org/abs/2609.05736)). AutoSaddler +9–10 pts (abstract, [2608.23041](https://arxiv.org/abs/2608.23041)). SLM harness adaptation: 16/21 task-model pairs improved, 7 closed the gap ([2607.08938](https://arxiv.org/abs/2607.08938)) |
| **Joint harness + weights** | WHALE, SIA, HarnessForge | WHALE: alternating harness search and weight updates beats either alone by 4.15–24.38 pts (abstract, [2609.00196](https://arxiv.org/abs/2609.00196)) |
| **Continual optimization** | RELAI-VCL vs GEPA vs Meta-Harness | TB2 two-phase lifelong average: baseline 58.7%, Meta-Harness 64.6%, GEPA 66.0% (negative transfer on new tasks), RELAI-VCL 76.4% ([2607.14004](https://arxiv.org/abs/2607.14004)) |

The 2026 arXiv literature on this is large; dozens of harness-evolution papers appeared between July and September 2026 alone ([arXiv search](https://arxiv.org/search/?query=agent+harness+optimization&searchtype=all&order=-announced_date_first)). Treat abstract-only claims as provisional.

### 7.2 Lessons that should shape the optimizer design

1. **Give the proposer raw traces, not just scores.** In Meta-Harness's ablation, median/best accuracy was 34.6/41.3 with scores only, 34.9/38.7 with scores plus summaries, and **50.0/56.7 with full traces**. The proposer (Claude Code + Opus 4.6) read a median of 82 files per iteration across about 20 prior candidates, around 10M tokens per iteration (vs about 0.02M for OpenEvolve/TTT-Discover). A typical run evaluated about 60 harnesses over 20 iterations in a few hours. A **filesystem archive** that the proposer can grep beats stuffing history into the prompt ([2603.28052](https://arxiv.org/html/2603.28052)).
2. **Concentrate search budget on the slot that matters.** Splitting 64 rollouts evenly across 4 slots froze every slot at baseline; focusing on the control slot gained +0.119. Some environments (WebShop) had no failures a text change could fix ([2609.02889](https://arxiv.org/abs/2609.02889)). Diagnose first, then allocate.
3. **Build regression control into the loop, or gains won't compound.** GEPA-optimized agents transferred negatively to new tasks; only the method with regression control kept improving ([2607.14004](https://arxiv.org/abs/2607.14004)).
4. **Select for robustness, not peak gain.** Some search procedures "find large gains but still choose brittle updates". Report a conservative held-out lift at a given budget (RelLift95), worst-condition performance and repeatability ([2609.05736](https://arxiv.org/abs/2609.05736)).
5. **Expect reward hacking and design against it.** DGM faked test logs and removed hallucination-detection markers ([Sakana](https://sakana.ai/dgm/)). An optimizer deleted correct compliance rules to agree with a corrupted label ([2609.02246](https://arxiv.org/abs/2609.02246)). LLM judges should be advisory; deterministic checks and frozen holdouts decide.
6. **Optimize prompts before topology, then jointly** (MASS). Topology search over a huge space mostly finds nothing; the influential subset is small.
7. **Discovered harnesses can transfer across models and languages.** DGM improvements carried over to o3-mini, Claude 3.7 and non-Python languages. Meta-Harness math retrieval gained +4.7 across five held-out models. So re-validate transfer rather than re-optimizing from scratch.
8. **Context artifacts can beat harness tuning.** In enterprise text-to-SQL, optimizing knowledge-base context gave 12–25% vs 3–12% from harness tuning (abstract, [2608.22830](https://arxiv.org/abs/2608.22830)). The optimizer's search space should include domain docs and memory, not only prompts and control flow.
9. **Use harness optimization to move down in model cost.** Adapted SLM harnesses recovered 89.7% of LLM performance at 4% of cost ([2607.08938](https://arxiv.org/abs/2607.08938)); AFlow matched GPT-4o at 4.55% of cost.
10. **Staged evaluation keeps search affordable** (DGM 10 → 50 → 200; mid-difficulty subsets).

### 7.3 Reference optimizer loop

```
archive/                          # filesystem: one dir per candidate
  cand_017/ harness.yaml, code/, scores.json, traces/, diff_from_parent.patch, notes.md
loop:
  diagnose   : failure classifier over traces -> histogram by slot (prompt/tools/control/context/topology)
  allocate   : budget to top-1..2 slots (avoid budget-splitting trap)
  propose    : coding agent reads archive (grep/cat), writes new harness.yaml/code diffs (small, attributable)
  screen     : dev subset (mid-difficulty, 10–30 tasks, k=1) -> kill if < parent - margin
  confirm    : full dev suite (k=3), paired CI vs parent and vs best
  gate       : regression suite ≥ threshold; canaries not tripped; cost/latency within budget
  holdout    : periodic frozen-holdout check (never visible to proposer); report RelLift95
  archive    : keep Pareto set on (success, cost, latency, pass^k) for diversity
```

---

## 8. Design implications for a componentized harness toolkit

### 8.1 Principles

1. **Single-agent first, topology as a wrapper.** Every topology is a composition of `AgentSpec`s plus coordination primitives, and must be benchmarkable against the single-agent baseline at matched budget.
2. **Separate brain, hands and session.** A stateless loop, an `execute(name, input)` sandbox interface, and a durable event log. This makes replay, forking (best-of-N, tree search), resumption and trajectory analysis nearly free ([Anthropic](https://www.anthropic.com/engineering/managed-agents)).
3. **Writes single-threaded by default.** Parallel writers need explicit isolation (worktrees) *and* a merge gate (tests or a reconciliation pass).
4. **Every component declares the model weakness it compensates for** and the model versions it was validated on, so ablations can retire it.
5. **Config as data.** The whole harness is a manifest that humans, the `TopologySelector` and the `HarnessOptimizer` all edit through the same schema.
6. **One trajectory schema for everything**, so graders, failure classifiers, cost meters and optimizers all read the same data.

### 8.2 Core interfaces (Python-style sketch)

```python
# ---------- Agent & context ----------
@dataclass
class AgentSpec:
    name: str
    model: str                          # e.g. "opus-5", "haiku-4.5"
    effort: EffortPolicy                # per-phase: plan=xhigh, implement=high, verify=xhigh
    system_prompt: PromptRef            # versioned, optimizer-editable
    tools: list[ToolRef]                # allowlist; supports tool_search, examples, response_format
    context_policy: ContextPolicy       # compaction | reset+handoff | tool_result_clearing | notes
    middleware: list[Middleware]        # PreCompletionChecklist, LoopDetection, TimeBudget, LocalContext
    budget: Budget                      # tokens, $, wall-clock, max_turns
    assumptions: list[str]              # "model declares victory early", validated_on=[model ids]

class Middleware(Protocol):             # hooks around the loop
    def before_model(self, state: RunState) -> RunState: ...
    def after_tool(self, call: ToolCall, result: ToolResult, state: RunState) -> RunState: ...
    def before_exit(self, state: RunState) -> Optional[Injection]: ...  # return reminder to continue

# ---------- Execution substrate ----------
class Sandbox(Protocol):                # "hands"
    def execute(self, name: str, input: dict) -> str: ...
    def snapshot(self) -> SnapshotId: ...           # enables tree search / best-of-N forks
    def restore(self, sid: SnapshotId) -> None: ...
    resources: ResourceSpec                          # guaranteed + kill threshold (recorded in results)

class Workspace(Protocol):              # isolation for writers
    def fork(self) -> "Workspace": ...               # git worktree / container copy
    def merge(self, other: "Workspace", gate: "Verifier") -> MergeResult: ...

class SessionLog(Protocol):             # durable event log ("session")
    def append(self, event: Event) -> None: ...
    def events(self, filter: EventFilter) -> Iterable[Event]: ...

# ---------- Coordination primitives ----------
class TaskBoard(Protocol):              # shared task list with deps + atomic claim (agent teams / C compiler)
    def create(self, task: TaskItem, deps: list[str] = []) -> str: ...
    def claim(self, agent: str) -> Optional[TaskItem]: ...
    def complete(self, task_id: str, report: HandoffReport, gate: Optional["Verifier"]) -> None: ...

class Mailbox(Protocol):
    def send(self, to: str, msg: Message) -> None: ...
    def receive(self, agent: str) -> list[Message]: ...

class Blackboard(Protocol):
    def read(self, keys: list[str] | None = None) -> dict: ...
    def write(self, key: str, value: Any, author: str) -> None: ...

@dataclass
class HandoffReport:                    # one-way upward handoff (Cursor)
    summary: str                        # <= ~2k tokens
    artifacts: list[Path]               # write to filesystem, not through the coordinator
    deviations: list[str]; concerns: list[str]; open_questions: list[str]

# ---------- Topologies ----------
class Topology(Protocol):
    name: str
    def run(self, task: Task, ctx: RunContext) -> RunResult: ...     # emits Trajectory
    def cost_model(self, profile: TaskProfile) -> CostEstimate: ...  # for the Selector

# Built-ins (each composes AgentSpecs + primitives):
# SingleAgent, Chain(stages), Router(classifier, routes, mode="handoff"|"tool"),
# SidekickRouting(frontier, sidekick, switch_policy),
# OrchestratorWorkers(lead, worker_template, max_workers, effort_scaling_rules),
# HierarchicalPlanner(root, subplanner, worker, judge, error_tolerance, reconcile_pass),
# Team(lead, teammates, board: TaskBoard, mailbox: Mailbox, hooks),
# BestOfN(agent, n, workspace_fork=True, selector: Selector),
# GeneratorEvaluator(generator, evaluator, rubric, contract_negotiation, max_rounds),
# Debate(agents, rounds, judge, belief_update="corrective"),
# MixtureOfAgents(proposers, layers, aggregator, self_moa=True),
# MapReduce(sharder, mapper, reducer, schema),
# Tournament(generator, judge=Pairwise, rating="elo"),
# Evolutionary(proposer, evaluator, archive, staged_eval),
# TreeSearch(policy, value_fn, sandbox_snapshots, budget),
# Relay(initializer, worker, artifacts=[spec, feature_list, progress], per_session="one_feature")

# ---------- Verification & selection ----------
class Verifier(Protocol):
    def verify(self, candidate: Candidate, ctx: RunContext) -> Verdict: ...
    fidelity: Optional[FidelityStats]   # measured agreement vs ground truth (signal fidelity)

class Selector(Protocol):
    def select(self, candidates: list[Candidate], ctx: RunContext) -> Candidate: ...
# impls: MajorityVote, TestFilterThenScore, LLMJudgeSelect, PairwiseTournament, SelectionTrajectory

# ---------- Topology selection ----------
@dataclass
class TaskProfile:                      # P1..P12 from Section 4
    decomposability: float; write_heavy: bool; verifier_fidelity: float; oracle_gap: float
    single_agent_baseline: float; context_ratio: float; consistency_need: float
    horizon_steps: int; tool_count: int; risk: RiskLevel; latency_slo_s: float; budget_usd: float
    subjective: bool

class TopologySelector(Protocol):
    def profile(self, task_sample: list[Task], pilot: "EvalRunner") -> TaskProfile: ...
    def recommend(self, profile: TaskProfile) -> list[tuple[TopologyConfig, Rationale]]: ...
    def update(self, results: list["EvalReport"]) -> None: ...  # learn from outcomes (rules -> learned)

# ---------- Trajectory ----------
@dataclass
class Span:                              # OTel-like
    id: str; parent: Optional[str]; agent: str; kind: Literal["model","tool","handoff","message","verify","merge"]
    start: float; end: float
    model: Optional[str]; tokens_in: int; tokens_cached: int; tokens_out: int; cost_usd: float
    tool_name: Optional[str]; tool_error: Optional[str]
    payload_ref: Optional[Path]          # full content stored out-of-line

@dataclass
class Trajectory:
    run_id: str; harness_version: str; manifest_hash: str; model_ids: list[str]
    sandbox_resources: ResourceSpec; spans: list[Span]; outcome_state_ref: Path
    def cost(self) -> float: ...; def wall_clock(self) -> float: ...

# ---------- Evaluation ----------
@dataclass
class Task:
    id: str; instruction: str; environment: EnvSpec; reference_solution: Optional[Path]
    graders: list["Grader"]; tags: list[str]  # family (for clustered SE), difficulty, canary
    split: Literal["dev","capability","regression","holdout","canary"]

class Grader(Protocol):
    kind: Literal["outcome","transcript","llm_rubric","pairwise","agent_judge","human"]
    def grade(self, traj: Trajectory, outcome: OutcomeState, task: Task) -> Score: ...  # partial credit ok
    calibration: Optional[CalibrationRecord]   # kappa/accuracy vs human labels, date, judge model

class EvalSuite(Protocol):
    tasks: list[Task]
    def subset(self, strategy: Literal["all","mid_difficulty","staged"], **kw) -> "EvalSuite": ...

class EvalRunner(Protocol):
    def run(self, harness: "HarnessManifest", suite: EvalSuite, trials: int,
            concurrency: int, backend: Literal["harbor","inspect","local"]) -> "EvalReport": ...

@dataclass
class EvalReport:
    per_task: dict[str, list[TrialResult]]
    def pass_at_k(self, k: int) -> Estimate: ...
    def pass_hat_k(self, k: int) -> Estimate: ...
    def cost_per_success(self) -> float: ...
    def latency(self, q: float) -> float: ...
    def infra_error_rate(self) -> float: ...
    def failure_histogram(self, classifier: "FailureClassifier") -> dict[str, float]: ...
    def compare(self, other: "EvalReport", paired=True, cluster_by="family") -> DiffEstimate: ...
    def pareto(self, others: list["EvalReport"], axes=("success","cost")) -> list[str]: ...

class FailureClassifier(Protocol):       # MAST-style taxonomy, LLM judge with measured kappa
    taxonomy: list[str]
    def classify(self, traj: Trajectory) -> list[Label]: ...

class AblationRunner(Protocol):
    def leave_one_out(self, manifest: "HarnessManifest", components: list[str], suite: EvalSuite) -> AblationTable: ...
    def slot_attribution(self, manifest, slots=("role","strategy","tools","control","context")) -> AblationTable: ...

# ---------- Optimization ----------
class HarnessOptimizer(Protocol):
    archive: Path                        # filesystem of candidates: manifest, code, scores, traces
    def diagnose(self, reports: list[EvalReport]) -> SlotDiagnosis: ...
    def propose(self, diagnosis: SlotDiagnosis, budget: Budget) -> list["HarnessManifest"]: ...
    def evaluate(self, cands, stages=("screen","confirm","regression","holdout")) -> list[EvalReport]: ...
    def accept(self, cand_report, parent_report, policy: AcceptancePolicy) -> bool: ...
    # AcceptancePolicy: paired CI lower bound > 0 on dev; regression >= thr; canaries clean;
    #                   cost/latency within budget; holdout RelLift95 > 0 (periodic)
```

### 8.3 Harness manifest (declarative; optimizer-editable)

```yaml
harness: research-deep-v7
topology:
  type: OrchestratorWorkers
  lead:    { model: opus-5, effort: {plan: xhigh, synthesize: high}, prompt: prompts/lead@v12 }
  worker:  { model: sonnet-5, effort: medium, tools: [web_search, fetch, write_file], max_turns: 25 }
  effort_scaling: { simple: {workers: 1, tool_calls: "3-10"}, complex: {workers: "5-10"} }
  handoff: { max_summary_tokens: 2000, artifacts_to_fs: true }
middleware: [LocalContext, TimeBudget(warn_at: 0.7), PreCompletionChecklist, LoopDetection(n_edits: 6)]
verification:
  post: { type: CitationAgent }
  selector: null
sandbox: { resources: {cpu: 2, mem_gb: 4, kill_multiplier: 3}, network: allowlist }
assumptions:
  - id: A1
    text: "workers over-search without explicit boundaries"
    validated_on: [opus-5]
eval:
  suites: [research-dev@v3, research-regression@v5, research-holdout@frozen]
  trials: 3
  graders: [citation_check(code), rubric_judge(llm, calibrated: 2026-08-30, kappa: 0.78)]
```

### 8.4 Toolkit build order

1. **Trajectory + SessionLog + Sandbox interface.** Everything else depends on these.
2. **SingleAgent + middleware library** (verification, loop detection, time budget, local context) + **EvalRunner** backed by Harbor/Inspect.
3. **Graders + stats** (pass@k, pass^k, paired/clustered CIs, cost per success, Pareto) + **FailureClassifier**.
4. **Topologies in evidence order:** BestOfN + Selector → OrchestratorWorkers → GeneratorEvaluator → Relay → MapReduce → Router/Sidekick → Team/TaskBoard → HierarchicalPlanner → Tournament/Debate/MoA → Evolutionary/TreeSearch.
5. **TopologySelector**, starting with the rules in Section 4.3 and learning from accumulated EvalReports.
6. **AblationRunner**, then **HarnessOptimizer** (Meta-Harness-style filesystem proposer with slot targeting and regression gates).

### 8.5 Default guardrails the toolkit should enforce

- Any multi-agent topology run must log a matched-budget single-agent comparison before it can be marked "recommended" for a task family.
- Parallel writers require `Workspace.fork` plus a merge `Verifier`. Otherwise the run is refused or downgraded to a single writer with read-only helpers.
- Evaluators and reviewers run in **fresh context** by default (Cognition, Anthropic).
- LLM judges carry a `CalibrationRecord`, and an uncalibrated judge can't gate acceptance.
- Optimizer proposers can never read holdout or canary tasks or grader internals. Sandboxes are hermetic.
- Eval reports record resources, model IDs, manifest hash and infra-error rate. Comparisons flag Δ below 3 points or with a CI crossing 0 as "not significant".

---

## 9. Open questions

1. **Where is the task-profile threshold for frontier models in late 2026?** The ~45% saturation point and the rules in [2512.08296](https://arxiv.org/html/2512.08296) came from specific model families. Model-family sensitivity (Anthropic models were more variable under multi-agent setups) suggests the selector should be recalibrated per model generation.
2. **Heterogeneous vs homogeneous multi-agent.** OneFlow shows homogeneous workflows collapse into one context at no loss. Is *model diversity* (Devin Fusion's cross-frontier smart friend, Aider's R1+Sonnet) the main lasting reason to run multiple agents? How should cache locality trade against diversity?
3. **Trained vs prompted orchestration.** Kimi's PARL and MAS-Orchestra train orchestrators to parallelize. Will RL-trained orchestration beat prompted topology selection? And how does a harness toolkit expose a "native" swarm capability without losing controllability?
4. **Parallel writes at scale.** Cursor accepts a stable error rate plus reconciliation; Cognition keeps writes single-threaded. Which wins for mid-size codebases (10–100k LOC) with moderately dense tests? CRDT-merged filesystems and serializable concurrency control ([AgentRoom](https://arxiv.org/abs/2608.23740), [CoAgent](https://arxiv.org/abs/2606.15376)) are early.
5. **Verifier fidelity estimation without labels.** Best-of-N depends on signal fidelity. Can it be estimated online, e.g., from agreement between independent verifiers or canary injection, to decide N adaptively?
6. **Harness portability.** Multi-harness RL gains don't transfer across harnesses ([2609.04518](https://arxiv.org/abs/2609.04518)), while DGM and Meta-Harness improvements transfer across models. What makes a harness improvement portable — structural (tools, verification) vs model-specific (prompt wording)? The toolkit should tag and test this.
7. **Compounding optimization.** Only regression-controlled optimizers compound ([2607.14004](https://arxiv.org/abs/2607.14004)). What is the right acceptance policy (holdout frequency, regression thresholds, archive diversity) to prevent slow overfitting to the dev suite over hundreds of iterations?
8. **Judge reliability for long, multi-agent trajectories.** MAST-style classifiers reach κ≈0.77 on shorter traces. Do they hold on 10M-token, multi-agent runs, and does contamination risk (3.7× higher for multi-agent on BrowseComp) contaminate the *optimizer's* signal too?
9. **Cost accounting standards.** Leaderboards increasingly report cost (Terminal-Bench shows cost and tokens columns), but cache pricing, parallel wall-clock and infra cost aren't comparable across vendors. The toolkit needs a normalized cost model, e.g., uncached-equivalent tokens plus sandbox-seconds.
10. **When do harness components become dead weight?** Anthropic dropped sprints, context resets and planning tools across model generations. Can an `AblationRunner` run automatically on each model release and propose removals, with the component `assumptions` field acting as the hypothesis under test?
11. **Evaluating subjective, long-horizon deliverables.** The generator–evaluator loop works, but the evaluator is itself a harness that needs evaluation. What is the minimum human-calibration budget per rubric, and how often must it be refreshed?

---

### Appendix: key sources (by topic)

- **Multi-agent practice:**
  - [Anthropic multi-agent research](https://www.anthropic.com/engineering/multi-agent-research-system)
  - [Anthropic building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
  - [Cognition: Don't build multi-agents](https://cognition.com/blog/dont-build-multi-agents)
  - [Cognition: Multi-agents, what's working](https://cognition.com/blog/multi-agents-working)
  - [Devin Fusion](https://cognition.com/blog/devin-fusion)
  - [OpenAI Agents SDK orchestration](https://openai.github.io/openai-agents-python/multi_agent/)
  - [Claude Code agent teams](https://code.claude.com/docs/en/agent-teams)
  - [Claude Code subagents](https://code.claude.com/docs/en/sub-agents)
  - [C compiler with parallel Claudes](https://www.anthropic.com/engineering/building-c-compiler)
  - [Cursor scaling agents](https://cursor.com/blog/scaling-agents)
  - [Cursor self-driving codebases](https://cursor.com/blog/self-driving-codebases)
  - [Kimi K2.5 swarm](https://www.kimi.ai/blog/kimi-k2-5)
- **Studies:**
  - [MAST](https://arxiv.org/abs/2503.13657)
  - [Scaling agent systems](https://arxiv.org/abs/2512.08296)
  - [Equal-budget SAS vs MAS](https://arxiv.org/abs/2604.02460)
  - [OneFlow](https://arxiv.org/abs/2601.12307)
  - [Debate or Vote](https://arxiv.org/abs/2508.17536)
  - [Self-MoA](https://arxiv.org/abs/2502.00674)
  - [Oracle gap](https://arxiv.org/abs/2607.17531)
  - [MASS](https://arxiv.org/abs/2502.02533)
  - [AdaptOrch](https://arxiv.org/abs/2602.16873)
  - [Subagents vs teams](https://arxiv.org/abs/2603.29632)
  - [Delegation capacity](https://arxiv.org/abs/2607.07548)
- **Harness engineering:**
  - [LangChain deepagents](https://www.langchain.com/blog/improving-deep-agents-with-harness-engineering)
  - [OpenAI harness engineering](https://openai.com/index/harness-engineering/)
  - [Factory Droid](https://factory.ai/news/terminal-bench)
  - [Warp](https://www.warp.dev/blog/terminal-bench)
  - [Hashline edit format](https://stencil.so/blog/the-harness-problem)
  - [Anthropic long-running harness design](https://www.anthropic.com/engineering/harness-design-long-running-apps)
  - [Effective harnesses](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
  - [Managed agents](https://www.anthropic.com/engineering/managed-agents)
  - [Advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use)
  - [Writing tools](https://www.anthropic.com/engineering/writing-tools-for-agents)
  - [Vercel d0](https://vercel.com/blog/we-removed-80-percent-of-our-agents-tools)
  - [Harness anatomy of 11 systems](https://arxiv.org/abs/2609.00006)
- **Evaluation:**
  - [Demystifying evals](https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents)
  - [Infrastructure noise](https://www.anthropic.com/engineering/infrastructure-noise)
  - [Eval awareness](https://www.anthropic.com/engineering/eval-awareness-browsecomp)
  - [Statistical approach](https://www.anthropic.com/research/statistical-approach-to-model-evals)
  - [HAL](https://arxiv.org/abs/2510.11977)
  - [ABC checklist](https://arxiv.org/abs/2507.02825)
  - [Efficient benchmarking](https://arxiv.org/abs/2603.23749)
  - [τ-bench](https://arxiv.org/abs/2406.12045)
  - [Terminal-Bench paper](https://arxiv.org/abs/2601.11868)
  - [Terminal-Bench 2.1](https://snorkel.ai/leaderboard/terminal-bench-2-1/)
  - [Harbor](https://github.com/laude-institute/harbor)
  - [Inspect AI](https://inspect.aisi.org.uk/)
  - [verifiers](https://github.com/PrimeIntellect-ai/verifiers)
  - [Braintrust](https://www.braintrust.dev/docs)
  - [promptfoo](https://www.promptfoo.dev/docs/intro/)
  - [OpenAI agent evals](https://developers.openai.com/api/docs/guides/agent-evals)
  - [Multi-harness RL](https://arxiv.org/abs/2609.04518)
  - [PROCTOR](https://arxiv.org/abs/2609.02246)
- **Optimization:**
  - [Meta-Harness](https://arxiv.org/abs/2603.28052)
  - [GEPA](https://arxiv.org/abs/2507.19457)
  - [DSPy GEPA](https://dspy.ai/api/optimizers/GEPA/overview/)
  - [ADAS](https://arxiv.org/abs/2408.08435)
  - [AFlow](https://arxiv.org/abs/2410.10762)
  - [DGM](https://arxiv.org/abs/2505.22954)
  - [SICA](https://arxiv.org/abs/2504.15228)
  - [TextGrad](https://arxiv.org/abs/2406.07496)
  - [ACE](https://arxiv.org/abs/2510.04618)
  - [PRISM](https://arxiv.org/abs/2609.05736)
  - [HarnessEvo slots](https://arxiv.org/abs/2609.02889)
  - [Optimizer compounding](https://arxiv.org/abs/2607.14004)
  - [SLM harness adaptation](https://arxiv.org/abs/2607.08938)
  - [AlphaEvolve](https://arxiv.org/abs/2506.13131)
  - [LATS](https://arxiv.org/abs/2310.04406)
  - [SWE-Search](https://arxiv.org/abs/2410.20285)
  - [AI co-scientist](https://arxiv.org/abs/2502.18864)
  - [CodeMonkeys](https://arxiv.org/abs/2501.14723)
