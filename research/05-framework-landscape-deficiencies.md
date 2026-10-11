# Agent Framework Landscape: Deficiencies, Lessons, and Design Implications

*Research report, 2026-09-14. Scope: LangChain/LangGraph (incl. deepagents, LangSmith Deployment), CrewAI, AutoGen/AG2/Microsoft Agent Framework, OpenAI Agents SDK, Pydantic AI, smolagents, Vercel AI SDK, Agno, Letta, DSPy, Strands Agents, OpenHands Software Agent SDK, Claude Agent SDK, CAMEL, MetaGPT, Dify/n8n/Flowise, BeeAI, Atomic Agents, Inngest AgentKit, VoltAgent. Google ADK, Mastra, and LibreChat are covered in a separate report.*

*Method. Primary sources were official docs, release notes, and GitHub issues. Issue numbers and titles were checked with the GitHub API where possible. Practitioner critiques came from HN threads, blogs, and engineering posts. Items marked "(unverified)" could not be confirmed. Version numbers are as of mid-September 2026. Several frameworks have moved past the versions in the brief: Vercel AI SDK is on **v7**, Pydantic AI on **V2**, and AG2 on **v1.0**.*

---

## 1. Executive summary

**1. Every framework reduces to the same loop, and the loop is not where they fail.** The core is: call the model, execute tool calls, append results, repeat until a stop condition. Braintrust calls it ["the canonical agent architecture: a while loop with tools"](https://www.braintrust.dev/blog/agent-while-loop). Thorsten Ball built a working coding agent [in about 315 lines](https://ampcode.com/notes/how-to-build-an-agent). [mini-swe-agent](https://github.com/swe-agent/mini-swe-agent) reaches >74% on SWE-bench Verified in about 100 lines with only bash. The failures cluster in what surrounds the loop:
- context and transcript management;
- stop, budget, and stuck policy;
- approval and safety gates;
- durability and resume;
- handoff context transfer;
- provider-specific message invariants.

**2. The most common concrete bug class is broken transcript invariants.** Tool-call/tool-result pairs, reasoning items, and thinking signatures get corrupted during compaction, handoff, resume, or approval. Nearly every framework has multiple open or recent issues of this kind:
- LangChain [#38352](https://github.com/langchain-ai/langchain/issues/38352)
- OpenAI Agents SDK [#2020](https://github.com/openai/openai-agents-python/issues/2020), [#1660](https://github.com/openai/openai-agents-python/issues/1660)
- Vercel AI SDK [#8516](https://github.com/vercel/ai/issues/8516), [#11602](https://github.com/vercel/ai/issues/11602)
- Pydantic AI [#2050](https://github.com/pydantic/pydantic-ai/issues/2050)
- Strands [#3118](https://github.com/strands-agents/harness-sdk/issues/3118)
- OpenHands [#4591](https://github.com/OpenHands/software-agent-sdk/issues/4591)
- Letta [#2605](https://github.com/letta-ai/letta/issues/2605)

Frameworks store the transcript as a flat list with many writers. A toolkit should make it a validated data structure.

**3. Context management shipped late and is still the least mature subsystem.** Compaction arrived in 2025–2026 across LangChain `SummarizationMiddleware`, MAF `CompactionProvider`, OpenAI `OpenAIResponsesCompactionSession`, Strands `SummarizingConversationManager`, OpenHands condensers, and Letta. It has real data-loss bugs:
- LangChain replaced all history with the error text when the summarizer returned a 429 ([#38867](https://github.com/langchain-ai/langchain/issues/38867)).
- MAF drops summary messages ([#7943](https://github.com/microsoft/agent-framework/issues/7943), [#8099](https://github.com/microsoft/agent-framework/issues/8099)).
- OpenAI compaction tokens are billed but never counted ([#4434](https://github.com/openai/openai-agents-python/issues/4434)).
- Letta's `sliding_window` mode wiped the whole context ([#3270](https://github.com/letta-ai/letta/issues/3270)).
- Strands recurses without a convergence check ([#3338](https://github.com/strands-agents/harness-sdk/issues/3338)).

Anthropic's own long-running harness abandoned summarization for [full context resets from structured handoff files](https://businessdatasolutions.github.io/ai-wiki/sources/2025-11-26-anthropic-effective-harnesses-long-running-agents).

**4. Loop control is mostly step caps, and real stuck detection is rare.** Most frameworks offer `max_turns`, `recursion_limit`, or `max_iter`. LangGraph raised its default recursion limit from 25 to 1000 in 1.0.6 ([docs](https://docs.langchain.com/oss/python/langgraph/graph-api)). Stop conditions are frequently soft:
- Agno's `tool_call_limit` is ignored, with 200+ calls in one message ([#8304](https://github.com/agno-agi/agno/issues/8304)).
- Strands checks token limits only at iteration start.
- Vercel's `WorkflowAgent` has *no default step limit* ([docs](https://ai-sdk.dev/docs/agents/workflow-agent)).

Only OpenHands (`StuckDetector`), AutoGen/MAF's MagenticOne (stall counter), and Strands Swarm (ping-pong detection, off by default) ship stuck heuristics. OpenHands' detector produces false positives on reasoning models ([#2482](https://github.com/OpenHands/software-agent-sdk/issues/2482)). Token and cost budgets that cover sub-agents and internal calls such as summarization are missing almost everywhere (Strands [#4299](https://github.com/strands-agents/harness-sdk/issues/4299), LangChain [#38842](https://github.com/langchain-ai/langchain/issues/38842), DSPy [#9207](https://github.com/stanfordnlp/dspy/pull/9207)).

**5. Safety gates fail open, and this pattern recurs across frameworks.**
- OpenAI: a `needs_approval` predicate returning a non-bool fails open ([#4845](https://github.com/openai/openai-agents-python/issues/4845)), and so do guardrails ([#4854](https://github.com/openai/openai-agents-python/issues/4854)).
- LangChain: a HITL `when` predicate returning `None` skips review ([#40200](https://github.com/langchain-ai/langchain/issues/40200)).
- CrewAI: hooks were bypassed on planning, memory, and instructor paths, and denials were swallowed ([PR #7111](https://github.com/crewAIInc/crewAI/pull/7111)).
- Vercel: approvals could be forged client-side before [PR #15947](https://github.com/vercel/ai/pull/15947).
- Pydantic AI: approval is a plain serialized bool ([#5536](https://github.com/pydantic/pydantic-ai/issues/5536)).
- OpenHands: the security analyzer trusts the LLM's self-assigned risk rating ([#4157](https://github.com/OpenHands/software-agent-sdk/issues/4157)).
- smolagents: the local executor has accumulated multiple CVEs, including a CVSS 10 incomplete-fix bypass, and is now officially "not a security boundary" ([SECURITY.md](https://github.com/huggingface/smolagents/blob/main/SECURITY.md)).

**6. Churn is itself a top-tier deficiency.** Between mid-2025 and September 2026:
- AutoGen went into maintenance mode and was replaced by Microsoft Agent Framework (MAF 1.0, April 2026), which then renamed its core types.
- AG2 rewrote again (v1.0, July 2026).
- Letta retired its Python server (archived August 2026) in favor of Letta Code.
- Vercel AI SDK shipped v5, v6, and v7 in 11 months.
- Pydantic AI went V1 → V2 in under 10 months and shortened its stability window.
- OpenAI is shutting down Agent Builder (Nov 30, 2026) and moving the harness into a managed Agents API.
- Agno shipped three majors in 19 months.
- smolagents releases stalled after May 2026.

**7. Serious production teams mostly hand-roll.**
- In the *Measuring Agents in Production* study ([arXiv 2512.04123](https://arxiv.org/abs/2512.04123), ICML 2026), **17 of 20 production case studies (85%) were built in-house on direct API calls**. Some teams started on CrewAI and migrated off before production.
- Flowise's maintainers shut it down in Aug 2026 ([notice](https://github.com/FlowiseAI/Flowise/discussions/6727)), saying rigid low-code workflows "quickly hit the limit" as coding agents rise.
- Low-code agent platforms carry the worst security record of the ecosystem: n8n CVE-2025-68613 is in CISA KEV, and Flowise CVE-2025-59528 (CVSS 10) has been exploited in the wild.

**8. The meta-complaints are consistent:**
- "Frameworks hide the prompt."
- "I can't see what's sent to the model."
- "Too much magic / too many layers."
- "I can't customize the loop without monkey-patching."
- "Defaults change under me."

Anthropic ([Dec 2024](https://www.anthropic.com/engineering/building-effective-agents)), HumanLayer's [12-Factor Agents](https://github.com/humanlayer/12-factor-agents), Armin Ronacher ([Nov 2025](https://lucumr.pocoo.org/2025/11/21/agents-are-hard/)), and Mario Zechner ([Nov 2025](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/)) converge on the same advice: own your prompts, context window, and control flow; start from raw APIs; build to delete.

**9. Frameworks are converging on one shape.** It has four layers:
- a **small loop core**;
- a **typed hook/middleware grid** (before/after/wrap/error on run, model call, and tool call);
- a separate **"harness" batteries package** (filesystem, shell, todo, sub-agents, compaction, memory);
- **pluggable durability and sandboxes**.

Concrete examples: Pydantic AI V2 + Harness, LangChain `create_agent` + deepagents, MAF + Agent Harness, OpenAI Agents SDK + `SandboxAgent`, Strands renaming its repo to `harness-sdk`, and Vercel AI SDK 7's `HarnessAgent`. That convergence is effectively the architecture of a componentized harness toolkit. What none of them has done is make the pieces truly independent (see [LangChain #36310](https://github.com/langchain-ai/langchain/issues/36310), "Expose Deep Agent Harness as Composable LangGraph Primitives") or make every token and decision inspectable.

**Bottom line for the toolkit.** Don't build another `Agent` class. Build:
- an event-sourced, invariant-enforcing transcript;
- a pure step function with reference drivers;
- a context *renderer* whose output is fully inspectable before send;
- composable stop, budget, and stuck policies enforced before execution;
- fail-closed typed decision hooks that cover every internal model call;
- durable, idempotent tool execution with signed approvals;
- a thin provider layer that preserves provider-native items.

Ship opinionated harnesses as small, deletable recipes on top.

---

## 2. Per-framework analysis

### 2.1 LangChain v1 / LangGraph 1.x / deepagents / LangSmith Deployment

**Status.**
- LangChain 1.0 and LangGraph 1.0 went GA on Oct 22, 2025, with a promise of "no breaking changes until 2.0" ([blog](https://www.langchain.com/blog/langchain-langgraph-1dot0)).
- Current releases: `langchain` 1.4.0, `langgraph` 1.2.11, `deepagents` 0.7.13 (still pre-1.0).
- LangGraph Platform was renamed **LangSmith Deployment** ([changelog](https://changelog.langchain.com/announcements/product-naming-changes-langsmith-deployment-and-langsmith-studio)).
- LangChain's own taxonomy ([Oct 2025](https://www.langchain.com/blog/agent-frameworks-runtimes-and-harnesses-oh-my)): LangChain is the *framework*, LangGraph the *runtime*, deepagents the *harness*.

**Core abstractions.** `create_agent` plus middleware sits on top of a LangGraph `StateGraph` with checkpointers, `interrupt()`, `Command`, and `Send`.

```python
agent = create_agent(model="gpt-5.5", tools=[...],
    middleware=[SummarizationMiddleware(...), HumanInTheLoopMiddleware(...), log_before])
# LangGraph: nodes return Command(update=..., goto=...); HITL via interrupt()/Command(resume=...)
approved = interrupt("Approve?")      # node re-runs from the top on resume
```

deepagents adds:
- a `write_todos` planning tool;
- a virtual filesystem (`ls/read_file/write_file/edit_file/glob/grep`) routed through pluggable **backends**. `CompositeBackend` maps path prefixes to State, Store, filesystem, or sandbox backends;
- `task` sub-agents;
- skills and `AGENTS.md` memory;
- eviction of large tool results.

**Steal-worthy.**
- **Hook taxonomy.** Node-style `before_agent/before_model/after_model/after_agent` hooks sit alongside interceptors `wrap_model_call/wrap_tool_call`. Ordering is onion-style and documented. Middleware can contribute typed state and short-circuit with `jump_to` ([docs](https://docs.langchain.com/oss/python/langchain/middleware/custom)).
- **Limits and context strategies.** Call limits are scoped per thread and per run, with an explicit `exit_behavior`. `RemainingSteps` is a managed value the model can read, so it can wind down gracefully. Context management uses distinct strategies: summarization triggered by tokens, messages, or fraction; `ContextEditing` that clears stale tool outputs; and filesystem offload.
- **Durability as a dial.** Checkpointing runs in `exit`/`async`/`sync` modes. Per-thread state is kept separate from a cross-thread `Store`. Time travel is supported. HITL is a resumable *value* that survives restarts.
- **Path-routed virtual filesystem backends.** This is one of the best ideas in the ecosystem, because durable memory and scratch space share a single tool interface.
- **Testing and resilience helpers.** `LLMToolEmulator` (tools simulated by an LLM for tests), `ModelFallbackMiddleware`, and `ToolErrorMiddleware`.

**Deficiencies.**
- **Abstraction and customization ceiling (long-running critique).**
  - Octomind dropped LangChain after 12 months in production because moving to sub-agents was blocked by its abstractions ([post](https://web.archive.org/web/20260610162116/https://octomind.dev/blog/why-we-no-longer-use-langchain-for-building-our-ai-agents/index.html), [HN, 480 pts](https://news.ycombinator.com/item?id=40739982)). One HN commenter put it as "5 layers of abstraction just to change a minute detail."
  - The complaint continues into 2026: "Why I Stopped Using LangGraph" (Apr 2026) describes replacing it in 8 of 10 projects because a rigid state schema forced edits to "type definitions, node signatures, and graph topology" for small changes ([dev.to](https://dev.to/deadlocker/why-i-stopped-using-langgraph-4jo2)). An Ask HN from Feb 2026: "better to own your prompts than to hide them behind five layers of library code" ([HN](https://news.ycombinator.com/item?id=47132187)).
- **Harness is not composable.**
  - [#36310](https://github.com/langchain-ai/langchain/issues/36310), "Expose Deep Agent Harness as Composable LangGraph Primitives" (open, Mar 2026): users must "either use `create_deep_agent` and lose flexibility, or rebuild similar functionality manually."
  - deepagents' `middleware=` can only *append* to the default stack ([TDS, Dec 2025](https://towardsdatascience.com/lessons-learnt-from-upgrading-to-langchain-1-0-in-production/)).
  - Thresholds were hardcoded: summarization at 170k tokens and 6 kept messages ([deepagents #322](https://github.com/langchain-ai/deepagents/issues/322)), and tool-result eviction at 20k tokens, "no way to change it without monkey-patching" ([#2784](https://github.com/langchain-ai/deepagents/issues/2784)).
- **Middleware gaps.**
  - Middleware and a custom `state_schema` were mutually exclusive in alpha ([#33217](https://github.com/langchain-ai/langchain/issues/33217)).
  - Sync and async hooks are dual implementations that drift apart: `awrap_model_call` was missing ([#33474](https://github.com/langchain-ai/langchain/issues/33474)), and HITL middleware still fails under `.ainvoke()` ([#34974](https://github.com/langchain-ai/langchain/issues/34974), open).
  - There is no `wrap_agent_call` hook ([#34766](https://github.com/langchain-ai/langchain/issues/34766), closed not planned).
  - Internal summarization LLM calls leaked into the user-facing stream for about 8 months ([#34382](https://github.com/langchain-ai/langchain/issues/34382)).
- **Compaction data loss.**
  - The summarizer cut point leaves orphan `ToolMessage`s, producing a provider 400 ([#38352](https://github.com/langchain-ai/langchain/issues/38352), open).
  - When the summary call failed (e.g., a 429), the middleware issued `RemoveMessage` for all history and inserted the error text as the "summary" ([#38867](https://github.com/langchain-ai/langchain/issues/38867), fixed Aug 2026).
  - Middleware state does not survive compaction ([#36624](https://github.com/langchain-ai/langchain/issues/36624), "TodoListMiddleware should survive summarization").
- **HITL fails open.**
  - A `when` predicate returning `None` skips review ([#40200](https://github.com/langchain-ai/langchain/issues/40200)).
  - After an *edit* decision, the agent re-attempts the original call ([#33787](https://github.com/langchain-ai/langchain/issues/33787)).
- **Replay semantics leak.**
  - "the runtime restarts the entire node from the beginning" on resume, and resume values match interrupts "strictly index-based" ([docs](https://docs.langchain.com/oss/python/langgraph/interrupts)).
  - Resulting bugs: extra resumes for `interrupt()` in a loop ([#7780](https://github.com/langchain-ai/langgraph/issues/7780)); resume values misrouted between parallel tools ([#6533](https://github.com/langchain-ai/langgraph/issues/6533)); subgraph resume re-running work ([#6792](https://github.com/langchain-ai/langgraph/issues/6792)).
  - Side effects placed before an interrupt must be idempotent. The framework documents this rule but does not enforce it.
- **Loop control.**
  - The default recursion limit went from 25 to **1000** in 1.0.6 ([docs](https://docs.langchain.com/oss/python/langgraph/graph-api)), a 40x looser safety valve.
  - An infinite-loop regression appeared in 1.0.6 ([langgraph #6731](https://github.com/langchain-ai/langgraph/issues/6731)).
  - There is no token budget ([#38842](https://github.com/langchain-ai/langchain/issues/38842), open) and no progress-aware termination ([#36139](https://github.com/langchain-ai/langchain/issues/36139), open).
- **Multi-agent.**
  - `langgraph-supervisor` is effectively abandoned. Its README now recommends using "the supervisor pattern directly via tools rather than this library," and it is incompatible with v1 middleware ([#262](https://github.com/langchain-ai/langgraph-supervisor-py/issues/262), [#278](https://github.com/langchain-ai/langgraph-supervisor-py/issues/278)).
  - A handoff issued in parallel with a real tool call leaves unpaired tool calls ([#5277](https://github.com/langchain-ai/langgraph/issues/5277)).
- **Lock-in and platform.**
  - The `langgraph-api` server runtime is Elastic License 2.0 and needs an enterprise license key to self-host in production, despite the MIT label on the repo ([analysis, Mar 2026](http://rvernica.github.io/2026/03/langchain-license); [#2937](https://github.com/langchain-ai/langgraph/issues/2937)).
  - LangSmith keeps appearing inside the OSS: the ContextHub backend and LangSmith sandboxes.
  - Tracing caused a memory leak across repeated runs ([langsmith-sdk #2097](https://github.com/langchain-ai/langsmith-sdk/issues/2097)).
- **Security and performance.**
  - CVE-2025-68664 "LangGrinch" (CVSS 9.3): serialization injection in `dumps/loads` allowed secret extraction via prompt-injected metadata ([GHSA-c67j-w6g6-q2cm](https://github.com/advisories/GHSA-c67j-w6g6-q2cm)).
  - LangGraph checkpoint deserialization CVEs (CVE-2025-64439, CVE-2026-28277).
  - Full-channel checkpoint serialization on every super-step causes storage bloat ([#7714](https://github.com/langchain-ai/langgraph/issues/7714); a vendor-flavored report).

**Verdict.** LangGraph's durable runtime and the 1.x middleware model are the most sophisticated in the Python ecosystem and worth studying closely. The problems are coupling (harness ↔ runtime ↔ LangSmith), replay semantics that users must understand in depth, and a context layer that has silently destroyed data.

---

### 2.2 OpenAI Agents SDK (Python and JS/TS)

**Status.**
- Launched Mar 11, 2025. Python is **still 0.x** (0.22.2, Sep 2026); JS is at 0.18.0.
- The April 2026 "next evolution" added `SandboxAgent`, `Manifest`, and snapshot/rehydrate with seven sandbox partners ([Help Net Security](https://www.helpnetsecurity.com/2026/04/16/openai-agents-sdk-harness-and-sandbox-update/)).
- On Sep 10, 2026, OpenAI launched the **Agents API** public beta, a managed Codex harness with durable sessions and automatic compaction ([docs](https://developers.openai.com/api/docs/guides/agents-api/overview)). ZDR is unsupported.
- **Agent Builder shuts down Nov 30, 2026** ([docs](https://developers.openai.com/api/docs/guides/agent-builder)).

**Core abstractions.**

```python
billing = Agent(name="Billing", instructions="...", tools=[lookup_order],
                tool_use_behavior="run_llm_again")          # or "stop_on_first_tool" / StopAtTools([...])
triage  = Agent(name="Triage", handoffs=[handoff(billing, input_filter=handoff_filters.remove_all_tools)])
result  = await Runner.run(triage, "Refund order 42", session=SQLiteSession("user-1"), max_turns=10)
```

Other pieces:
- guardrails: input, output, and tool (tripwires);
- `@tool(needs_approval=...)`, which yields `result.interruptions`, then `state = result.to_state(); state.approve(...)`, then `Runner.run(agent, state)`;
- a four-method `Session` protocol with many backends;
- `RunHooks`/`AgentHooks`;
- tracing on by default, exported to OpenAI.

**Steal-worthy.**
- **A small set of primitives.** One practitioner: "largely happy with the abstractions… Building the infra and observability… was a bigger pain" ([HN](https://news.ycombinator.com/item?id=47707530)).
- **Declarative loop exits.** `tool_use_behavior`/`StopAtTools`, plus `error_handlers["max_turns"]` that returns a controlled final output instead of throwing.
- **`RunState`** is a serializable paused run carrying pending approvals. `call_model_input_filter` is a single hook that reshapes exactly what the model sees on each turn.
- **Structured handoff data.** Handoffs receive `HandoffInputData` (`input_history`, `pre_handoff_items`, `new_items`) and can be toggled at runtime with `is_enabled`.
- **Wrapper sessions** (encryption, compaction) layered over a tiny storage protocol.
- **Harness/compute split.** `Manifest` is a portable workspace spec across sandbox providers. An HN commenter called the split "the right architectural move" and noted that sandboxing "doesn't resolve accuracy" ([HN](https://news.ycombinator.com/item?id=47782022)).

**Deficiencies.**
- **Tracing defaults to OpenAI.**
  - Non-OpenAI users see "OPENAI_API_KEY is not set, skipping trace export" ([#190](https://github.com/openai/openai-agents-python/issues/190), [#1387](https://github.com/openai/openai-agents-python/issues/1387)).
  - The exporter honours the key but not `OPENAI_BASE_URL`, so gateway deployments still post spans to `api.openai.com` ([#5008](https://github.com/openai/openai-agents-python/issues/5008), open, Sep 2026).
  - `trace_include_sensitive_data` defaults to True, and ZDR orgs cannot use tracing ([docs](https://openai.github.io/openai-agents-python/tracing/)).
- **Leaks from the Responses API's server-side state.**
  - `Item 'rs_…' not found` with local sessions ([#2020](https://github.com/openai/openai-agents-python/issues/2020), 24 comments).
  - Reasoning item "provided without its required following item" ([#1660](https://github.com/openai/openai-agents-python/issues/1660)).
  - `previous_response_id` runs fail with "No tool output found" ([#1061](https://github.com/openai/openai-agents-python/issues/1061)).
  - Passing reasoning-model items to a non-reasoning model returns a 400 ([#569](https://github.com/openai/openai-agents-python/issues/569)).
  - Session persistence "cannot combine with server-managed state" ([docs](https://openai.github.io/openai-agents-python/sessions/)).
- **Non-OpenAI models are second-class.**
  - LiteLLM combined with Claude thinking breaks tool calls ([#765](https://github.com/openai/openai-agents-python/issues/765)).
  - Thinking blocks were lost ([#1704](https://github.com/openai/openai-agents-python/issues/1704)).
  - Gemini `thought_signature` is missing ([#2137](https://github.com/openai/openai-agents-python/issues/2137)).
  - `reasoning_effort` is sent to providers that do not support it ([#2778](https://github.com/openai/openai-agents-python/issues/2778)).
- **Context management was refused, then bolted on.**
  - A sliding-window "History Cleaning" request was closed as not planned ([#545](https://github.com/openai/openai-agents-python/issues/545)).
  - The item-limit history retrieval can start mid-turn and return a tool output without its call ([#3738](https://github.com/openai/openai-agents-python/issues/3738)).
  - The compaction session is Responses-specific and buggy: items written during compaction are dropped ([#4679](https://github.com/openai/openai-agents-python/issues/4679)), compaction tokens are billed but not counted ([#4434](https://github.com/openai/openai-agents-python/issues/4434)), and streams do not terminate while compaction runs ([#2343](https://github.com/openai/openai-agents-python/issues/2343)).
- **Handoffs are one-way, and their history semantics keep changing.**
  - Returning control to the triage agent is a recurring question ([#714](https://github.com/openai/openai-agents-python/issues/714)).
  - Handoff history was packaged into one message in 0.6, then made opt-in in 0.7 ([release notes](https://openai.github.io/openai-agents-python/release/)).
  - With nesting enabled, the next agent receives duplicate history ([#2171](https://github.com/openai/openai-agents-python/issues/2171)).
  - `Agent.as_tool` hides the nested agent's tool events and streams ([#864](https://github.com/openai/openai-agents-python/issues/864)).
- **Guardrails and approvals fail open.**
  - An input tripwire did not stop tool execution ([#991](https://github.com/openai/openai-agents-python/issues/991)).
  - A non-bool `needs_approval` result fails open ([#4845](https://github.com/openai/openai-agents-python/issues/4845)), and so does a non-bool `tripwire_triggered` ([#4854](https://github.com/openai/openai-agents-python/issues/4854)).
  - The default parallel guardrail mode "may consume some tokens before a tripwire fires."
- **Hooks observe but cannot mutate.** Requests for history access in hooks ([#346](https://github.com/openai/openai-agents-python/issues/346)) and per-tool authorization middleware ([#2868](https://github.com/openai/openai-agents-python/issues/2868)) were redirected to "build it on top."
- **Loop control is `max_turns`.**
  - A tool-call loop was reported still running at 100 turns ([#191](https://github.com/openai/openai-agents-python/issues/191)).
  - One hallucinated tool name "crashed a whole 10-min agent run" before retry settings existed ([#325](https://github.com/openai/openai-agents-python/issues/325)).
  - `Retry-After: inf` hangs forever ([#4021](https://github.com/openai/openai-agents-python/issues/4021)).
- **HITL arrived late.** The top-priority request [#636](https://github.com/openai/openai-agents-python/issues/636) (38 comments) was deferred to TS first and closed in Jan 2026. Resume edge cases still leave orphan tool calls ([#4615](https://github.com/openai/openai-agents-python/issues/4615)).
- **Silent behavior changes.** The default model changed twice, in 0.16 and 0.20. Anyone who never set `model` got a different agent.

**Verdict.** The cleanest *minimal* abstraction set, and the `RunState`/approval model is worth copying. But it is structurally pulled toward OpenAI's server-side state, tracing, and now a managed harness. It is still 0.x after 18 months.

---

### 2.3 Vercel AI SDK (v5 → v6 → v7)

**Status.**
- `ai@5.0.0` (Jul 31, 2025), `ai@6.0.0` (Dec 22, 2025), and **`ai@7.0.0` (Jun 25, 2026)**: three majors in about 11 months ([npm](https://registry.npmjs.org/ai), [v7 blog](https://vercel.com/blog/ai-sdk-7)).
- v7 adds `HarnessAgent`, which wraps Claude Code, Codex, Deep Agents, OpenCode, and Pi behind one API, plus `WorkflowAgent` for durable runs on Workflow DevKit.

**Core abstractions.**

```ts
const agent = new ToolLoopAgent({ model, instructions, tools,
  stopWhen: [isStepCount(20), hasToolCall('finalAnswer')],          // v5/v6: stepCountIs
  prepareStep: async ({ stepNumber }) => stepNumber <= 2
      ? { activeTools: ['search'], toolChoice: 'required' } : { activeTools: ['summarize'] },
  toolApproval: { deploy: 'user-approval' } });                      // v6: needsApproval per tool
```

- `UIMessage` (parts, for UI) is kept separate from `ModelMessage` (sent to the model), with `convertToModelMessages` between them.
- `dynamicTool`, MCP, and per-tool typed `toolsContext` with `contextSchema` (v7).

**Steal-worthy.**
- **Loop control.** Stop conditions are composable predicates over step history. `prepareStep` is a single per-step control point for switching models, gating tools (`activeTools`), and rewriting messages.
- **UI/model message split.** It is the right idea, even though conversion between the two is the source of many bugs.
- **Scoped tool context.** Per-tool context validated by schema means secrets do not leak into every tool.
- **Approval hardening.** v7 adds HMAC-signed approvals and re-validates replayed approvals against schema and policy ([PR #15947](https://github.com/vercel/ai/pull/15947)).
- **`HarnessAgent`.** It treats whole harnesses as swappable backends, which is directly relevant to a toolkit.

**Deficiencies.**
- **Churn.**
  - v5 removed useChat's managed input, renamed `parameters`→`inputSchema`, and replaced `maxSteps` with `stopWhen`.
  - v6 renamed `Agent`→`ToolLoopAgent` and deprecated `generateObject`.
  - v7 went ESM-only on Node 22, renamed `system`→`instructions`, `stepCountIs`→`isStepCount`, and `onFinish`→`onEnd`. It split `experimental_context` into three fields, deprecated `needsApproval`, and changed the *meaning* of `step.response.messages`. It ships 23+ codemods ([v7 migration](https://ai-sdk.dev/docs/migration-guides/migration-guide-7-0)).
  - v6's helper renames were renamed again in v7.
  - `WorkflowAgent` still uses `needsApproval` while `ToolLoopAgent` uses `toolApproval`, so the API is inconsistent within a single release.
- **Provider abstraction leaks on reasoning.**
  - OpenAI reasoning items "provided without required following item" ([#7099](https://github.com/vercel/ai/issues/7099), 49 comments).
  - Gemini 3 "missing a thought_signature" ([#10344](https://github.com/vercel/ai/issues/10344)).
  - Anthropic thinking signatures lost across multi-step tool calls ([#11602](https://github.com/vercel/ai/issues/11602), open).
  - Armin Ronacher reports that Anthropic's server-side web search tool "routinely destroys the message history" through the SDK, and that caching is "much easier when targeting their SDK directly" ([Nov 2025](https://lucumr.pocoo.org/2025/11/21/agents-are-hard/)).
- **History invariants.**
  - `tool_use ids were found without tool_result blocks` ([#8516](https://github.com/vercel/ai/issues/8516), open, 43 comments).
  - Approval tools do not return a `tool_result` ([#10980](https://github.com/vercel/ai/issues/10980)).
  - There is no supported ModelMessage→UIMessage conversion for persistence ([#7180](https://github.com/vercel/ai/issues/7180), open, 39 comments).
- **Loop control.**
  - Stop conditions are evaluated only after tool results return, so a step cannot be cut off mid-call ([docs](https://ai-sdk.dev/docs/agents/loop-control)).
  - **`WorkflowAgent` has no default step limit**: "a model that repeatedly calls tools can make an unlimited number of model calls" ([docs](https://ai-sdk.dev/docs/agents/workflow-agent)). That is a cost-blowup default on the long-running path.
  - Structured output combined with tools errors out in both v5 and v6 ([#10023](https://github.com/vercel/ai/issues/10023), open).
  - Model/provider fallback is still an open request ([#2636](https://github.com/vercel/ai/issues/2636), open since Aug 2024).
- **Approvals were forgeable.** Before PR #15947, approved tool calls were reconstructed "purely from the client-supplied messages array."
- **Durable limits.** `WorkflowAgent` supports only `stream()`, requires serializable context, and gives no durability to tools not marked `'use step'`.

**Verdict.** Best-in-class for streaming UI and per-step loop control. It is a *provider unification* layer, and at real tool-use depth that abstraction leaks. Heavy churn has repeatedly taxed its users.

---

### 2.4 Pydantic AI (V1 → V2)

**Status.**
- V1 shipped Sep 4, 2025, promising no breaks "until V2." **V2 shipped Jun 23, 2026**, less than 10 months later. The current release is 2.43.0.
- V2 shortened the guaranteed window between majors from 6 months to 3 ([version policy](https://pydantic.dev/docs/ai/project/version-policy/), [V2 article](https://pydantic.dev/articles/pydantic-ai-v2)).
- Core now ships only "the loop, the providers, the capability and hooks API." Everything else lives in the separate **Pydantic AI Harness** package: memory, guardrails, context management, filesystem, shell, CodeMode, sub-agents, and spend limits.

**Core abstractions.**

```python
agent = Agent('anthropic:claude-opus-4-7', deps_type=Deps, output_type=[Answer, DeferredToolRequests],
              capabilities=[Thinking(effort='high'), ToolSearch(), TemporalDurability(), hooks])
@agent.tool
async def lookup(ctx: RunContext[Deps], q: str) -> str: return await ctx.deps.db.find(q)
@hooks.on.before_model_request
async def f(ctx, request_context): ...
```

- Also: `agent.iter()` node iteration, toolsets (function, MCP, filtered, prefixed, approval-required), and `TestModel`/`FunctionModel`.
- Output modes: tool, native, prompted, and output functions.

**Steal-worthy.**
- **Small core plus a batteries package.** A capability can "graduate into core" once it proves essential.
- **A uniform hook grid.** Every interception point (run, node, model_request, tool_validate, tool_execute, output_validate, output_process) has `before_*`, `after_*`, `wrap_*`, and `*_error` variants, and model-request hooks can swap the model or skip the request entirely ([hooks](https://pydantic.dev/docs/ai/core-concepts/hooks/)).
- **Deferred tools as a typed output.** A run halts cleanly by returning `DeferredToolRequests`. Approval and external execution resume through the same mechanism.
- **Durability as a capability, with explicit placement rules.** Model, MCP, and tool calls run as activities; `prepare()` runs in the workflow. Non-serializable deps raise.
- **Candid trust-boundary docs.** "Approval is not an authorization boundary against an untrusted client" ([docs](https://pydantic.dev/docs/ai/tools-toolsets/deferred-tools/)).
- **Testing story.** `TestModel`, `FunctionModel`, and `ALLOW_MODEL_REQUESTS=False` are still the best in class.

**Deficiencies.**
- **Maintainers admit over-abstraction.** [#1976](https://github.com/pydantic/pydantic-ai/issues/1976), "Stop using graphs in agents": "They're not helping as much as we had hoped." The global state object "is dwarfing the complexity inherent to what the agentic loop is doing."
- **V2 migration cost.**
  - More than 30 breaking or deprecated items. Notable ones: `OpenAIModel`→`OpenAIChatModel`, the bare `openai:` prefix now meaning the Responses API, and `end_strategy` defaulting to `'graceful'`, which changes whether function tools run alongside output tools ([upgrade guide](https://pydantic.dev/docs/ai/project/changelog/)).
  - `pydantic_graph.persistence` was removed.
  - A reviewer described the migration as "a sprint, not an afternoon" ([byteiota](https://byteiota.com/pydantic-ai-v2-capabilities-harness-stable/)).
- **History processors break invariants.** Processors receive current-run messages, and following the documented summarize example breaks tool-call/result pairing ([#2050](https://github.com/pydantic/pydantic-ai/issues/2050), **open since Jun 2025**). A first-class compaction API was requested only in 2026 ([#4137](https://github.com/pydantic/pydantic-ai/issues/4137)).
- **Streaming paths diverge from run paths.**
  - `run_stream` did not loop with tools ([#2308](https://github.com/pydantic/pydantic-ai/issues/2308)).
  - Output functions ran twice under streaming ([#3624](https://github.com/pydantic/pydantic-ai/issues/3624)).
  - `run_stream()` skips wrap/after hooks on the final node (hooks docs).
- **Hook ordering is unsolved.** There is no way to declare "must be innermost wrapper" ([#8007](https://github.com/pydantic/pydantic-ai/issues/8007), open).
- **Budgets and multi-agent gaps.**
  - No fallback hook when `UsageLimits` trips ([#2605](https://github.com/pydantic/pydantic-ai/issues/2605)).
  - No per-tool limits ([#3352](https://github.com/pydantic/pydantic-ai/issues/3352)).
  - Delegation is DIY, and sub-agent messages are invisible to the parent result ([#1978](https://github.com/pydantic/pydantic-ai/issues/1978)).
  - HITL in multi-agent setups re-invokes sub-agents in a loop ([#3274](https://github.com/pydantic/pydantic-ai/issues/3274), open).
- **Approval is a plain bool.** `ctx.tool_call_approved` has no nonce, binding, or TTL ([#5536](https://github.com/pydantic/pydantic-ai/issues/5536)).
- **Durable execution leaks.**
  - A Temporal cache eviction livelock burned "hours" in single runs ([#6883](https://github.com/pydantic/pydantic-ai/issues/6883)).
  - Payloads are limited to 2 MB, and events are buffered until the activity completes, so real-time streaming is lost ([Temporal docs](https://pydantic.dev/docs/ai/integrations/durable_execution/temporal/)).
  - Cancellation semantics are still at the RFC stage ([#6460](https://github.com/pydantic/pydantic-ai/issues/6460)).
- **SSRF fixes needed multiple rounds.** CVE-2026-25580, followed by incomplete-fix bypasses.

**Verdict.** Architecturally the closest to a "componentized toolkit" (core + capabilities + harness), with the best typing and testing. Its lessons: capability ordering, keeping stream and run paths identical, and transcript invariants under history processing all have to be designed in from day one.

---

### 2.5 CrewAI (Crews and Flows)

**Status.** 1.0.0 shipped Oct 20, 2025. The current release is 1.15.21 (Sep 2026), with **104 releases in 2026 so far**. AMP/Enterprise is the paid platform.

**Core abstractions.**

```python
researcher = Agent(role="Market Analyst", goal="...", backstory="...", tools=[...], max_iter=15)
task = Task(description="Analyze Q1", expected_output="Report", agent=researcher,
            guardrails=[validate_word_count, "Must be engaging"])
crew = Crew(agents=[researcher], tasks=[task], process=Process.hierarchical, manager_llm="gpt-4o")

class ExampleFlow(Flow[MyState]):
    @start()
    def init(self): ...
    @router(init)
    def decide(self): return "path_a"
    @listen("path_a")
    def run_crew(self): return MyCrew().crew().kickoff(inputs={...})
```

**Steal-worthy.**
- **Layered determinism.** A Flow is an event-driven skeleton with typed state (`@start/@listen/@router`), and autonomous Crews run as steps inside it.
- **Guardrails as a list.** Code and natural-language validators are mixed, with retry budgets.
- **A typed hook contract.** Hooks proceed, mutate, replace, or abort (`HookAborted(reason, source)`), filtered per agent or tool.
- **Checkpoint lineage.** Resume, fork, diff, and prune (1.14).
- **Scoped memory tree.** Hierarchical memory scopes with composite recency/semantic/importance scoring.

**Deficiencies.**
- **Telemetry controversy (2024–2026).**
  - HN, Jul 2024: packet captures showed prompts and task descriptions sent despite docs saying otherwise ([HN](https://news.ycombinator.com/item?id=40923121)).
  - The founder initially pondered not allowing opt-out ([#372](https://github.com/crewAIInc/crewAI/issues/372)).
  - Spans were still sent to `telemetry.crewai.com` with `OTEL_SDK_DISABLED=true` on 0.193 ([#4525](https://github.com/crewAIInc/crewAI/issues/4525), fixed in 1.5).
  - An interactive tracing prompt added about 20 s per run ([#3789](https://github.com/crewAIInc/crewAI/issues/3789)).
  - Disabling telemetry disabled SIGTERM handling ([#4041](https://github.com/crewAIInc/crewAI/issues/4041)).
  - In Aug 2026 the founder merged PRs that inject an "AMP — when to bring it up" section into generated `AGENTS.md` files for coding assistants ([PR #6779](https://github.com/crewAIInc/crewAI/pull/6779)), add an **ungated** "Crew Completed" span ([PR #7118](https://github.com/crewAIInc/crewAI/pull/7118)), and write a `project_id` to link OSS usage to enterprise accounts ([PR #6791](https://github.com/crewAIInc/crewAI/pull/6791)).
- **The hierarchical manager does not orchestrate.**
  - TDS (Nov 2025): "the Crew Manager does not perform any orchestration, instead simply executing all the tasks sequentially." A 200-token answer cost 15,759 tokens and 38 s, and an irrelevant agent's output overwrote the correct one ([article](https://towardsdatascience.com/why-crewais-manager-worker-architecture-fails-and-how-to-fix-it/)).
  - The manager does tasks itself despite "MUST NEVER" in its backstory ([#2838](https://github.com/crewAIInc/crewAI/issues/2838)).
  - Delegation schema validation failures ([#1744](https://github.com/crewAIInc/crewAI/issues/1744)).
  - Delegation ping-pong with no cycle detection ([#6414](https://github.com/crewAIInc/crewAI/issues/6414), open).
- **Fabricated tool use.**
  - "Agent does not actually invoke tools, only simulates tool usage with fabricated output" ([#3154](https://github.com/crewAIInc/crewAI/issues/3154), 66 comments, open ~6 months).
  - For models without stop-word support, the recovery path had been "dead code since #2483" ([#6449](https://github.com/crewAIInc/crewAI/issues/6449)).
  - Text ReAct parsing ("Missing 'Action:' after 'Thought'", [#103](https://github.com/crewAIInc/crewAI/issues/103)) is the underlying legacy.
- **Hooks were not a security boundary.** Before [PR #7111](https://github.com/crewAIInc/crewAI/pull/7111) (Aug 2026), a `HookAborted` "never reached the caller," "every internal `except Exception` absorbed" it, the converter "retried the call just denied," and "most calls were never offered to the hooks at all" (planning, memory, instructor).
- **Side-effect safety.**
  - Tool re-execution on retry has no idempotency guard: "duplicate payments, emails, trades possible" ([#5802](https://github.com/crewAIInc/crewAI/issues/5802), open).
  - Tool-result caching was **on by default**, so a second identical call to a state-mutating tool "is silently dropped" ([PR #6509](https://github.com/crewAIInc/crewAI/pull/6509)).
- **Context and accounting.**
  - Overflow with `respect_context_window=False` called `SystemExit`, killing the host process ([#3774](https://github.com/crewAIInc/crewAI/issues/3774)).
  - Usage metrics over-count N× for N agents sharing one LLM ([PR #7260](https://github.com/crewAIInc/crewAI/pull/7260)).
  - `kickoff()` truncates output ([#4603](https://github.com/crewAIInc/crewAI/issues/4603)).
  - The default memory embedder is OpenAI, which requires `OPENAI_API_KEY` (lock-in that dates back to [#21](https://github.com/crewAIInc/crewAI/issues/21)).
- **Hygiene.** Stale-bot closes unresolved bugs (#2885, #3774, #4495), and the pickle and remote module loading paths are code-execution risks ([PR #6871](https://github.com/crewAIInc/crewAI/pull/6871)).

**Verdict.** Flows (a deterministic skeleton with embedded agents) is the right idea. The role/backstory "crew" metaphor hides prompts and produces orchestration that does not actually orchestrate. The telemetry and upsell behavior is a textbook trust failure for OSS infrastructure.

---

### 2.6 Microsoft AutoGen → AG2 fork → Microsoft Agent Framework (MAF, incl. Semantic Kernel)

**Status.**
- AutoGen 0.2 was followed by a ground-up **0.4 actor-model rewrite** (Jan 2025, no upgrade path).
- The creators left Microsoft and forked **AG2** in Nov 2024, keeping the `pyautogen` PyPI name and the Discord. Microsoft maintainers cite "blocked permission" ([discussion #4216](https://github.com/microsoft/autogen/discussions/4216)).
- AutoGen is now in **maintenance mode** (README), last released 0.7.5 on Sep 30, 2025.
- **MAF** merges AutoGen and Semantic Kernel. Python 1.0 shipped Apr 2026, the Agent Harness and Hosted Agents went GA Aug 2026 ([InfoQ](https://www.infoq.com/news/2026/08/agent-framework-harness-ga/)), and the current release is python-1.18.0.
- Semantic Kernel's README: "Semantic Kernel is now Microsoft Agent Framework!"
- **AG2 v1.0 (Jul 27, 2026) is another non-drop-in rewrite.** The old API moved to `ag2-classic` ([release](https://github.com/ag2ai/ag2/releases/tag/v1.0.0)).

**Core abstractions.**

```python
# AutoGen 0.4–0.7: composable termination
team = RoundRobinGroupChat([writer, critic],
    termination_condition=TextMentionTermination("APPROVE") | MaxMessageTermination(12))
# MAF 1.x
agent = Agent(client=FoundryChatClient(...), name="HelloAgent", instructions="...")
workflow = WorkflowBuilder(start_executor=writer_exec, checkpoint_storage=storage).add_edge(writer_exec, reviewer_exec).build()
```

MAF also provides:
- `AgentSession` with context providers (`HistoryProvider`, `CompactionProvider`);
- three middleware layers: agent, function, and chat;
- orchestration builders: Sequential, Concurrent, Handoff, GroupChat, and Magentic;
- `request_info` for HITL;
- CodeAct in Hyperlight micro-VMs;
- harness providers: `FileMemoryProvider`, `TodoProvider`, `BackgroundAgentsProvider`.

**Steal-worthy.**
- **Composable termination conditions** (`A | B`, `A & B`) as first-class objects ([docs](https://microsoft.github.io/autogen/0.4.7//user-guide/agentchat-user-guide/tutorial/termination.html)).
- **Non-destructive compaction.** MAF marks messages as excluded and tags each summary with `SUMMARY_OF_MESSAGE_IDS`, so data is never destroyed and every summary records what it replaced. The idea is right; the implementation is buggy (see below).
- **Three middleware layers with documented onion order.** Chat middleware moved *inside* the tool loop, so it runs once per model call.
- **MagenticOne task and progress ledgers with stall counting.** This is one of the few built-in stuck detectors.
- **Safe checkpoint loading.** Restricted pickle with an allowlist became the default in 1.0.1.
- **Observability and code execution.** OTel with GenAI semantic conventions on by default. CodeAct runs in micro-VMs, with vendor-claimed −52% latency and −64% tokens ([BUILD 2026](https://devblogs.microsoft.com/agent-framework/microsoft-agent-framework-at-build-2026-announce/)).

**Deficiencies.**
- **The worst churn story in the landscape.** A 2024 AutoGen 0.2 user has since had to choose among AG2 Classic, AutoGen 0.4, and MAF, and then faced AG2 1.0 and MAF's pre-GA renames:
  - `ChatAgent→Agent`, `AgentThread→AgentSession`, `@ai_function→@tool`;
  - all event subclasses merged into `WorkflowEvent`;
  - `OpenAIResponsesClient→OpenAIChatClient` while the *old* `OpenAIChatClient→OpenAIChatCompletionClient`, so the same name now points at a different API;
  - `.env` no longer auto-loaded.
  - Breaking changes continued after GA: `@workflow(checkpoint_storage=)` was removed in 1.14, and a storage path change is "NOT auto-migrated" ([significant changes](https://learn.microsoft.com/en-us/agent-framework/support/upgrade/python-2026-significant-changes)).
  - HN: "Given Microsoft's track record, come back in a few years and see if it still lives" ([HN](https://news.ycombinator.com/item?id=46378128)).
  - Cognition singled out AutoGen (with Swarm) as pushing "the wrong way of building agents" ([Jun 2025](https://cognition.com/blog/dont-build-multi-agents)).
- **Loop defaults.** AutoGen's `AssistantAgent` did **one tool call per invocation** until `max_tool_iterations` arrived in Jun 2025 ([PR #6651](https://github.com/microsoft/autogen/pull/6651)).
- **Stuck and termination.**
  - Swarm agents fail to emit handoffs and loop ([#5611](https://github.com/microsoft/autogen/issues/5611), open).
  - Empty-message infinite loops ([#5831](https://github.com/microsoft/autogen/issues/5831)).
  - `SelectorGroupChat` randomly ignores the selector function ([#4289](https://github.com/microsoft/autogen/issues/4289)).
- **Handoff context bugs.**
  - Tool outputs were not transferred to the next Swarm agent ([#5045](https://github.com/microsoft/autogen/issues/5045)).
  - Thought content was lost on handoff ([#6295](https://github.com/microsoft/autogen/issues/6295)).
  - MAF Sequential passes the *entire* context, including images, to a non-vision agent ([#1266](https://github.com/microsoft/agent-framework/issues/1266)).
  - HandoffBuilder loses context via a stale `previous_response_id` ([#4053](https://github.com/microsoft/agent-framework/issues/4053)) and drops the agent's compaction strategy when cloning participants ([#8320](https://github.com/microsoft/agent-framework/issues/8320)).
- **Compaction is new and fragile.**
  - Synthetic summaries are dropped ([#7943](https://github.com/microsoft/agent-framework/issues/7943)).
  - Summaries are lost from `AgentResponse` while exclusion flags persist ([#8099](https://github.com/microsoft/agent-framework/issues/8099)).
  - Compaction "silently no-ops behind any middleware that replaces messages" and pays for a summarizer call on every loop iteration ([#8313](https://github.com/microsoft/agent-framework/issues/8313)).
  - Encrypted reasoning payloads are counted as prompt text ([#8348](https://github.com/microsoft/agent-framework/issues/8348)).
- **Middleware is not an enforcement boundary.**
  - Setting `Terminate` "might result in your chat history being left in an inconsistent state… unusable for further runs."
  - MAF points to a *separate* "Agent Hooks" layer for "fail-closed control" ([middleware docs](https://learn.microsoft.com/en-us/agent-framework/agents/middleware/)).
- **Durability.** Checkpoint-based retry replays tool calls that already had side effects ([#3938](https://github.com/microsoft/agent-framework/issues/3938), open). AutoGen state save/load was riddled with serialization bugs (#6793, #5912).
- **Distributed runtime.** AutoGen's gRPC runtime stayed "experimental," and MAF "focuses on single-process composition today."
- **Sandboxing.**
  - `LocalCommandLineCodeExecutor` runs LLM code unsandboxed ([#7462](https://github.com/microsoft/autogen/issues/7462), open).
  - The Docker executor mounts the host filesystem without validation ([#7917](https://github.com/microsoft/autogen/issues/7917)).

**Verdict.** Good primitives (composable termination, ledgers, non-destructive compaction, micro-VM CodeAct) delivered through repeated rewrites. The meta-lesson for a toolkit is that *governance and API stability are features*.

---

### 2.7 Hugging Face smolagents

**Status.** Releases were frequent through 2025. The last one is v1.26.0 (May 29, 2026); since then the repo has had only docs, CI, and security-policy commits, with about 800 open issues and PRs ([releases](https://github.com/huggingface/smolagents/releases)). v1.26 removed the WebAssembly executor.

**Core abstractions.** The model writes Python as its action (`CodeAgent`), or JSON tool calls (`ToolCallingAgent`). Memory is typed step objects. Code runs in a pluggable executor: local AST interpreter, E2B, Modal, Docker, or Blaxel.

```python
with CodeAgent(model=InferenceClientModel(), tools=[...], executor_type="e2b",
               max_steps=20, planning_interval=3, step_callbacks=[prune_screenshots]) as agent:
    agent.run("...")
agent.replay(); agent.memory.steps   # TaskStep / PlanningStep / ActionStep, mutable via callbacks
```

**Steal-worthy.**
- Code as the action format, with interpreter variables persisting across steps.
- Memory as an editable list of typed steps, plus `replay()`.
- Step callbacks that can prune context in place.
- A pluggable executor interface.
- A candid [SECURITY.md](https://github.com/huggingface/smolagents/blob/main/SECURITY.md): "The local code executor is not a security boundary."

**Deficiencies.**
- **The in-process sandbox keeps failing.**
  - CVE-2025-5120 (CVSS 9.9): local executor sandbox escape.
  - CVE-2025-9959: dunder-attribute escape ([JFrog](https://research.jfrog.com/vulnerabilities/smolagents-local-python-sandbox-escape-jfsa-2025-001434277/)).
  - CVE-2025-14931 (CVSS 10): pickle deserialization RCE in remote executors.
  - CVE-2026-2654: SSRF.
  - CVE-2026-4963: a bypass of the CVE-2025-9959 fix. Severity ratings differ between sources.
  - `ctypes` escape still open ([#2094](https://github.com/huggingface/smolagents/issues/2094)).
  - The tutorial still says the local executor was used "without ever observing any damage."
- **Remote executors do not support managed (multi-)agents**, because secrets are not forwarded ([docs](https://huggingface.co/docs/smolagents/main/en/tutorials/secure_code_execution)).
- **Fragile code parsing.**
  - Regex-based code-block extraction fails: "Error in code parsing" ([#201](https://github.com/huggingface/smolagents/issues/201), open, 39 comments).
  - `stream_outputs=True` causes "a never-ending cycle of syntax errors" ([#1872](https://github.com/huggingface/smolagents/issues/1872)).
- **No compaction.** Full history is re-sent on every step ([#901](https://github.com/huggingface/smolagents/issues/901), open).
- **Leaky sub-agent summaries.** Tool calls and responses leak into the parent context, "potentially PII/secrets" ([#2565](https://github.com/huggingface/smolagents/issues/2565)).
- **No pre-tool authorization hook** ([#2117](https://github.com/huggingface/smolagents/issues/2117)).
- **No async tools** ([#334](https://github.com/huggingface/smolagents/issues/334), open since Jan 2025).
- **Executor timeout bugs.** A timed-out worker mutates state for later runs ([#2199](https://github.com/huggingface/smolagents/issues/2199)), and the timeout can deadlock ([#2465](https://github.com/huggingface/smolagents/issues/2465)).

**Verdict.** Code-as-action is validated elsewhere: MAF CodeAct, Pydantic AI CodeMode, and Anthropic/Cloudflare "code mode" patterns. The lesson is that **a denylist Python-in-Python interpreter is not a sandbox**. Isolation has to come from a process, container, or VM boundary.

### 2.8 Letta (formerly MemGPT)

**Status.** The project's architecture has changed four times in about 12 months:
1. The MemGPT loop.
2. `letta_v1_agent` (Oct 2025), which removed heartbeats, the `send_message` tool, and prompted inner thoughts, to stay "in-distribution" with how models are post-trained ([blog](https://www.letta.com/blog/letta-v1-agent/)).
3. The Mar 2026 pivot to **Letta Code** ([blog](https://www.letta.com/blog/our-next-phase/)). Memory tools like `core_memory_replace` are to be replaced by plain filesystem operations, and templates and tool rules are deprecated.
4. The Python server was **archived** in Aug 2026. The README now points to `letta-ai/letta-code` ([repo](https://github.com/letta-ai/letta)).

**Core abstractions.**
- **Legacy server.** Memory blocks with character limits are pinned in context, plus recall memory and archival (vector) memory, all backed by Postgres/pgvector. Sleep-time agents rewrite memory in the background. Agent File (`.af`) is a portable serialization format.
- **Current Letta Code.** **MemFS** stores memory as a git repo of markdown files. `system/*.md` is always loaded; other files load on demand. Every edit is a commit, and background "dreaming" sub-agents edit in git worktrees ([docs](https://docs.letta.com/concepts/memfs)).

**Steal-worthy.**
- White-box, diffable, versioned memory.
- A split between pinned and on-demand memory.
- Asynchronous memory consolidation run as a separate agent.
- A portable agent-state file.
- An honest post-mortem showing that tool-mediated control flow (heartbeats) worked against models' native agentic training.

**Deficiencies.**
- **Churn cost capabilities.** Under v1, non-reasoning models "will no longer generate reasoning," and tool rules no longer apply to assistant messages. SDK 1.0 renamed the client and params and required server ≥0.14. Self-hosters were blocked by Docker images that lagged the SDK ([forum](https://forum.letta.com/t/announcement-letta-v1-sdk/114?page=2)).
- **Compaction is the largest bug class** (release 0.16.7 lists "21 fixes").
  - `sliding_window` wiped the whole context ([#3270](https://github.com/letta-ai/letta/issues/3270)).
  - "Lossy compression on lossy compression" from counting `total_tokens` ([#3242](https://github.com/letta-ai/letta/issues/3242)).
  - The context cap also applied to the summarizer, so it could not compact an overflowed context ([#3279](https://github.com/letta-ai/letta/issues/3279)).
  - Summarization trimmed a tool call but kept its response ([#2605](https://github.com/letta-ai/letta/issues/2605)).
  - The default window for unknown models was 32k, called "the most common source of 'everything breaks'."
- **Memory correctness.**
  - `conversation_search` returned nothing for v1 agents ([#3222](https://github.com/letta-ai/letta/issues/3222)).
  - Archival memory hardcoded the OpenAI embedding model ([#3210](https://github.com/letta-ai/letta/issues/3210)).
  - Block limits silently stopped being enforced (0.16.7).
  - The sleep-time trigger fired mid-response ([#3104](https://github.com/letta-ai/letta/issues/3104)).
  - Memory persistence failed silently through a fire-and-forget task ([#3151](https://github.com/letta-ai/letta/issues/3151)).
- **Skepticism about persistent memory itself.** Memory "quickly fills up with useless garbage and sometimes even plain incorrect statements" ([HN, Dec 2025](https://news.ycombinator.com/item?id=46294274)).

**Verdict.** The most thoughtful work on memory, delivered through the most disruptive platform churn. The convergence on **files plus git as the memory substrate** matches Manus ("file system as context") and Anthropic's note-taking guidance.

### 2.9 Claude Agent SDK (as a framework)

**Status.**
- Renamed from the Claude Code SDK in late Sep 2025 (`ClaudeCodeOptions` became `ClaudeAgentOptions`; [migration](https://code.claude.com/docs/en/agent-sdk/migration-guide)).
- Python is at v0.2.152 and TypeScript at v0.3.270; both release almost daily.
- Architecturally it drives the **Claude Code CLI as a subprocess**. Since TS 0.2.113 that is a native binary rather than Node.

**Core abstractions.** `query()` handles one-shot or streaming queries; `ClaudeSDKClient` is a stateful client. Configuration covers `allowed_tools`, `permission_mode`, a `system_prompt` string or preset, `setting_sources`, skills, sub-agents, in-process SDK MCP servers, resume/fork, and hooks.

```python
options = ClaudeAgentOptions(hooks={"PreToolUse": [HookMatcher(matcher="Write|Edit", hooks=[protect_env_files])]})
async with ClaudeSDKClient(options=options) as client:
    await client.query("..."); async for m in client.receive_response(): print(m)
```

**Steal-worthy.**
- The full production harness of Claude Code (context gathering, compaction, tools, skills, sub-agents) as a library, following the "gather context → take action → verify" loop ([blog](https://claude.com/blog/building-agents-with-the-claude-agent-sdk)).
- `PreToolUse` can return allow, deny, ask, **defer**, or `updatedInput`. Defer ends the run so approval can happen asynchronously and the run can resume later.
- Hook timeouts are designed so that unattended runs never hang.
- Layered settings sources, and skills loaded on demand (only descriptions sit in context).
- `startup()` pre-warming, and resume/fork as first-class operations.
- The docs explicitly list what isolation does *not* cover.

**Deficiencies.**
- **Subprocess architecture.**
  - About 12 s of overhead per `query()` with no process reuse ([ts#34](https://github.com/anthropics/claude-agent-sdk-typescript/issues/34)).
  - 20–30 s initialization per instance in multi-instance servers ([py#333](https://github.com/anthropics/claude-agent-sdk-python/issues/333)).
  - "[Architecture] The Subprocess-based Agent Loop causes poor performance and memory bottlenecks in server-side/high-concurrency scenarios" ([ts#372](https://github.com/anthropics/claude-agent-sdk-typescript/issues/372), open).
  - `listSessions()` spawns a full CLI process, about 900 MB ([ts#268](https://github.com/anthropics/claude-agent-sdk-typescript/issues/268)).
  - Zombie MCP processes ([ts#219](https://github.com/anthropics/claude-agent-sdk-typescript/issues/219)).
  - The CLI transport leaks through: a `system_prompt` of 131 KB or more fails with "Argument list too long" ([py#1096](https://github.com/anthropics/claude-agent-sdk-python/issues/1096)).
  - HN: "built for single-user cli, not multi-tenant web backends" ([HN](https://news.ycombinator.com/item?id=47682835)).
- **Limited control of the prompt and loop.**
  - Undocumented reminders are injected into the system prompt ([ts#404](https://github.com/anthropics/claude-agent-sdk-typescript/issues/404)).
  - A structured-output nudge injected as a *user* message is sometimes refused as prompt injection ([ts#379](https://github.com/anthropics/claude-agent-sdk-typescript/issues/379)).
  - There is no way to view the resolved system prompt ([py#948](https://github.com/anthropics/claude-agent-sdk-python/issues/948)) or to set temperature ([py#273](https://github.com/anthropics/claude-agent-sdk-python/issues/273)).
  - Mario Zechner's broader complaint about Claude Code: "the system prompt and tools also change on every release" ([Nov 2025](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/)).
- **Isolation leakage.**
  - Managed policy, `~/.claude.json`, auto-memory, and claude.ai connectors are read even with `settingSources: []`. The docs warn: "Do not rely on default query() options for multi-tenant isolation" ([docs](https://code.claude.com/docs/en/agent-sdk/claude-code-features)).
  - A `session_id` does not isolate context in a long-lived client ([py#560](https://github.com/anthropics/claude-agent-sdk-python/issues/560)).
- **Hook gaps.**
  - The Python SDK lacks several hook events that TypeScript has.
  - `PreToolUse` never fires for the built-in `Read` inside cwd, leaving "no layer" to observe reads ([ts#401](https://github.com/anthropics/claude-agent-sdk-typescript/issues/401)).
  - A hook denial causes an API 400 ([py#265](https://github.com/anthropics/claude-agent-sdk-python/issues/265)).
- **Compaction and cost.**
  - No non-interactive `/compact` ([py#23](https://github.com/anthropics/claude-agent-sdk-python/issues/23), open since Jun 2025).
  - Cost tripled between versions ([ts#93](https://github.com/anthropics/claude-agent-sdk-typescript/issues/93)).
  - The prompt cache is never read in multi-turn headless runs ([py#974](https://github.com/anthropics/claude-agent-sdk-python/issues/974)).
- **Lock-in and breaking changes.**
  - Claude models only. Anthropic API, Bedrock, and Vertex are supported; Python and TypeScript are the only languages.
  - Breaking changes land in patch releases: tool `Task`→`Agent` was reverted as "unintentional" in 0.2.69, and the v2 session API was removed in 0.3.142.

**Verdict.** Excellent for *embedding a proven harness*, and weak as a *toolkit for building your own*. Its hook and permission model is worth studying. Treat it as one backend a toolkit can drive (as Vercel's `HarnessAgent` does), not as the foundation.

### 2.10 OpenHands Software Agent SDK

**Status.** v1.47.0 (Sep 2026), releasing every few days. It powers the OpenHands CLI and Cloud. Paper: [arXiv:2511.03690](https://arxiv.org/abs/2511.03690) (Nov 2025, v2 Apr 2026).

**Core abstractions.**

```python
agent = Agent(llm=LLM(model="gpt-5.5", ...), tools=[Tool(name=TerminalTool.name), Tool(name=FileEditorTool.name)])
conversation = Conversation(agent=agent, workspace=os.getcwd())   # Local or Remote, same API
conversation.send_message("..."); conversation.run()
```

- **Event-sourced `ConversationState`.** Immutable events are persisted as JSON. The paper reports median persist time of 0.2 ms and 7.4 ms to recover from a crash.
- **`LLMSummarizingCondenser`.** Condensation is recorded as an *event*; the log itself is never deleted.
- **`StuckDetector`** with thresholds for repeated action/observation (4), action/error (3), monologue (3), and alternating patterns (6).
- **Security.** `LLMSecurityAnalyzer` combined with a `ConfirmRisky` policy, which puts the conversation in a `WAITING_FOR_CONFIRMATION` state.
- **Workspaces.** Local, Docker, or remote.

**Lessons from V0 to V1** (from the paper; directly relevant to toolkit design):
- V0 assumed every tool runs in a Docker sandbox. Sandbox crashes corrupted sessions.
- Configuration was spread across "140+ fields, 15 classes, and 2.8K lines."
- V1 principles: isolation is **opt-in**; components are immutable Pydantic models; conversation state is the *only* mutable thing; the agent core is separate from applications, in 4 packages.
- Result: system-attributable failures dropped **61%**.

**Steal-worthy.** An append-only event log, with condensation stored as an event. The same API for local and remote. Stuck detection as a configurable service. Risk annotation kept separate from enforcement policy. Frozen, serializable agent configs.

**Deficiencies.**
- **Security analysis trusts the model.** The analyzer reads the risk level the LLM assigned to its own action, and "any action classified LOW auto-executes" ([#4157](https://github.com/OpenHands/software-agent-sdk/issues/4157)). Secret masking covers "1 tool out of 13" ([#4677](https://github.com/OpenHands/software-agent-sdk/issues/4677)).
- **Stuck-detector false positives.**
  - The monologue threshold fires on extended-thinking models ([#2482](https://github.com/OpenHands/software-agent-sdk/issues/2482)).
  - Detection jumps straight to a terminal STUCK state with no corrective nudge ([#4331](https://github.com/OpenHands/software-agent-sdk/issues/4331)).
- **Condenser problems.**
  - Triggering by event count caused premature forgetting on large-context models, and the agent "loops back" ([#911](https://github.com/OpenHands/software-agent-sdk/issues/911)).
  - Condensation loops ([#2034](https://github.com/OpenHands/software-agent-sdk/issues/2034)).
  - Claude thinking-block invariants break ([#1438](https://github.com/OpenHands/software-agent-sdk/issues/1438)).
- **Event-log invariants still break.** An orphaned observation "permanently brick[s] conversations after a restart" ([#4591](https://github.com/OpenHands/software-agent-sdk/issues/4591)). Reopening a paused conversation drops the `tool_use` ([#4532](https://github.com/OpenHands/software-agent-sdk/issues/4532)).
- **Process-global state inside a "stateless" design.** A global sub-agent registry leaks across conversations ([#4661](https://github.com/OpenHands/software-agent-sdk/issues/4661)), and a process-wide lock serializes all requests ([#4675](https://github.com/OpenHands/software-agent-sdk/issues/4675)).
- **Multi-agent is acknowledged as immature** in the paper.

**Verdict.** The best *engineering reference* for a harness kernel: event-sourcing, condensers as events, stuck detection, and a local/remote-symmetric API. Its bugs show that event sourcing does not remove the need for invariant validation on replay.

### 2.11 Strands Agents (AWS)

**Status.** Python 1.0 shipped Jul 15, 2025, and Python is now at 1.55.1; TypeScript is at 1.17.0. The repo was **renamed to `strands-agents/harness-sdk`** ("Build an agent harness and control it end-to-end", [repo](https://github.com/strands-agents/harness-sdk)). Amazon Bedrock is the default model provider.

**Core abstractions.**

```python
agent = Agent(tools=[calculator], conversation_manager=SummarizingConversationManager(summary_ratio=0.3))
agent("...", limits={"turns": 5, "total_tokens": 10000})
Swarm([coder, researcher, reviewer], max_handoffs=20, execution_timeout=900.0,
      repetitive_handoff_detection_window=8, repetitive_handoff_min_unique_agents=3)
```

**Steal-worthy.**
- **Typed hook events with writable fields**: `BeforeToolCallEvent.cancel_tool`/`.selected_tool`, `AfterToolCallEvent.retry`, `AfterModelCallEvent.retry`, `AfterToolsEvent.end_turn` ([hooks](https://strandsagents.com/docs/learning/control-your-agent-with-hooks/)).
- **Per-invocation budgets as stop reasons**, plus explicit cancellation checkpoints.
- **Ping-pong handoff detection**, node-level timeouts, `pin_first` message pinning, and idempotency tokens.

**Deficiencies.**
- **Overflow recovery does not terminate.** It recurses "with no attempt counter and no convergence check" ([#3338](https://github.com/strands-agents/harness-sdk/issues/3338)).
- **Overflow detection is string matching per provider**, so it misses formats it has not seen ([#3969](https://github.com/strands-agents/harness-sdk/issues/3969), [#3769](https://github.com/strands-agents/harness-sdk/issues/3769)).
- **Leaky message model.** Tool-use pairs live in a flat list with multiple writers. The after-the-fact `_fix_broken_tool_use` "has required fixes in #859, #2028, and #2296" ([#3118](https://github.com/strands-agents/harness-sdk/issues/3118)).
- **Budget scoping.** Nested agents and summarization bypass the root budget ([#4299](https://github.com/strands-agents/harness-sdk/issues/4299)). "Limits are checked at iteration start; a single turn may exceed token budgets."
- **Multi-agent correctness.**
  - A cancelled Graph child is treated as completed ([#3798](https://github.com/strands-agents/harness-sdk/issues/3798)).
  - Fan-in nodes double-execute on resume ([#3633](https://github.com/strands-agents/harness-sdk/issues/3633)).
  - Swarm nodes lose history ([#4295](https://github.com/strands-agents/harness-sdk/issues/4295)).
  - Ping-pong detection is off by default.
- **Status lies.** Failed tools report `"success"` ([#3493](https://github.com/strands-agents/harness-sdk/issues/3493)), and failed graph nodes emit OK spans ([#4166](https://github.com/strands-agents/harness-sdk/issues/4166)).

### 2.12 Agno (formerly Phidata)

**Status.** v1 shipped Jan 2025 (the Phidata rebrand), v2 in Sep 2025, and **v3 on Aug 24, 2026** (breaking, requires a DB migration). The current release is 3.0.9. It is now positioned as "framework and runtime" with AgentOS (FastAPI, 50+ endpoints).

**Steal-worthy (v3).**
- **Tool-result offloading.** Results over 16k characters go to a store and are replaced by a preview plus `result_id` and `read_result`/`search_result` tools, with no model call needed.
- **Media offloading.** One example dropped from 151k to 2.9k chars.
- **CodeMode**, which replaces wide tool schemas.
- **Runs as rows**, which fixed O(N²) session writes.
- **A durable background queue with idempotency keys** ([v3 notes](https://github.com/agno-agi/agno/releases/tag/v3.0.0)).

**Deficiencies.**
- **Soft stop conditions.** `tool_call_limit` does not stop the loop, with "200+ tool-call attempts in one user message" ([#8304](https://github.com/agno-agi/agno/issues/8304), open). `tool_choice` is still sent after the limit, which loops forever ([#9385](https://github.com/agno-agi/agno/issues/9385)).
- **No token-aware context management.** History grows until the provider rejects it ([#4952](https://github.com/agno-agi/agno/issues/4952), open since Oct 2025).
- **Storage bloat.** "Exponential Growth in session.runs Due to Recursive History Storage" ([#5741](https://github.com/agno-agi/agno/issues/5741)).
- **Silent persistence loss.** A single `Decimal` value prevents the session from being written, logged only at WARNING ([#9399](https://github.com/agno-agi/agno/issues/9399)).
- **Telemetry on the hot path.**
  - About 1 s added to every `agent.run()` (1.147 s vs 0.108 s) ([#8181](https://github.com/agno-agi/agno/issues/8181)).
  - 60 s added per Team run when the telemetry endpoint is unreachable (air-gapped) ([#8294](https://github.com/agno-agi/agno/issues/8294)).
  - The README's "529× faster than LangGraph" instantiation benchmark itself warned "do not take these results at face value."
- **Hook and HITL gaps.** `continue_run` skips hooks ([#9084](https://github.com/agno-agi/agno/issues/9084)). The Team leader "re-plans from scratch" after a member HITL resume ([#7697](https://github.com/agno-agi/agno/issues/7697)).

### 2.13 DSPy (as agent programming)

**Status.** 3.0 shipped Aug 2025, 3.3.0 Aug 2026, and 3.4.0b1 Sep 2026 ("the LM transition release; 3.5 is the migration deadline"). The project is decoupling from LiteLLM.

**Core abstractions.**

```python
class QA(dspy.Signature):
    """Answer using tools."""
    question: str = dspy.InputField(); history: dspy.History = dspy.InputField(); answer: str = dspy.OutputField()
agent = dspy.ReAct(QA, tools=[search], max_iters=10)
optimized = dspy.GEPA(metric=metric, reflection_lm=lm).compile(dspy.Flex("question -> answer"), trainset=trainset)
```

**Steal-worthy.**
- **Prompts as compiled artifacts.** A Signature is a declarative I/O contract, adapters render it per provider, and optimizers (MIPROv2, GEPA, SIMBA) rewrite instructions and demos. `Flex` + GEPA can even rewrite the program's structure.
- **ReActV2 (3.3).** Native tool calling, ID-paired calls and results, a terminal `submit` tool, and forced submission if the model never calls it.
- **3.3 hardening.** Parsing model output into `Image`/`File` types no longer triggers implicit I/O.

**Deficiencies.**
- **Hidden prompts.** "When I discovered that none of my actual optimized prompts were extractable, I got cold feet." Others report "Spent tens of dollars running evals, but every time, there would be no improvement" ([HN, Mar 2026](https://news.ycombinator.com/item?id=47490365)).
- **Hard to debug.** "Opaque feedback loops: prompts can't be stepped through" ([Payne](https://skylarbpayne.com/posts/dspy-engineering-patterns/)).
- **Classic ReAct loop problems.**
  - The whole trajectory is packed into one user message.
  - Intermittent `AdapterParseError` even on the official MCP tutorial ([#8377](https://github.com/stanfordnlp/dspy/issues/8377), open).
- **Churn and missing controls.**
  - CodeAct is deprecated for RLM.
  - LM types from 3.3 are retired in 3.4.
  - No cost tracking or budgets ([#9207](https://github.com/stanfordnlp/dspy/pull/9207)).
  - The adapter is effectively global ([#10099](https://github.com/stanfordnlp/dspy/pull/10099)).
  - `dspy.History` is manual boilerplate, and there is no compaction.

**Verdict.** DSPy is not a harness. Its idea that prompts are *compiled from specs and metrics* belongs in a toolkit's prompt layer, but only if the compiled prompt remains fully inspectable.

---

### 2.14 Smaller and low-code frameworks (brief)

**CAMEL** (camel-ai, v0.2.91a7, still pre-1.0).
- **Core pieces:**
  - `ChatAgent`.
  - `RolePlaying`: an AI-user agent paired with an AI-assistant agent.
  - `Workforce`: a coordinator plus a task planner plus workers, with named recovery strategies (retry, replan, decompose).
- **Worth taking:** failure recovery as named policy options.
- **Problems:**
  - Snapshots are shallow copies, so later task mutations alter a saved snapshot. The report was closed as not planned ([#4166](https://github.com/camel-ai/camel/issues/4166)).
  - The interpreter's safe mode can be bypassed via MRO traversal ([#4224](https://github.com/camel-ai/camel/issues/4224), open).
  - Shell and code toolkits have no approval boundary (#4037, #4038).
  - An unbounded `mcp` dependency broke imports when mcp 2.x shipped ([#4293](https://github.com/camel-ai/camel/issues/4293)).
  - The roadmap is research-driven (scaling laws for agents, simulations with a million agents).

**MetaGPT** ("Code = SOP(Team)").
- **Core pieces:** Roles subscribe to message types via `_watch` and hand structured artifacts (PRD, design, tasks) to each other.
- **Worth taking:**
  - Structured documents as the handoff contract, instead of free chat.
  - A team-wide budget cap (`invest`).
- **Status:** effectively dormant.
  - Last release v0.8.2 (Mar 2025); last commit Jan 2026.
  - The company pivoted to the MGX product, rebranded Atoms (Jan 2026) ([KrASIA](https://kr-asia.com/from-metagpt-to-atoms-deepwisdom-leads-chinas-push-into-vibe-coding)).
  - Nine 2026 CVEs, mostly eval and command injection, remain unpatched in any release.
- **Evidence from failure research:** the [MAST study](https://arxiv.org/abs/2503.13657) found 41–86.7% failure rates across 7 open multi-agent systems. MetaGPT's SOPs reduced misalignment failures but produced **1.56× more task-verification failures** than ChatDev. Structure moves failures around rather than eliminating them.

**Dify** (v1.17.1).
- **Core pieces:** visual workflows with an Agent node whose strategies (Function Calling, ReAct) are plugins.
- **Worth taking (from 1.17):**
  - The agent strategy as a swappable plugin.
  - A separate sandbox service and SSRF-proxy service.
  - Tiered compaction: "clear old tool results first, then summarize older history" ([release](https://github.com/langgenius/dify/releases/tag/1.17.0)).
  - Snapshots of the agent's home directory.
- **Problems:**
  - **The license is "modified Apache 2.0"**: no multi-tenant SaaS without authorization, and no removing the logo ([LICENSE](https://github.com/langgenius/dify/blob/main/LICENSE)).
  - About 14 services in the default Docker stack; plugin-daemon install failures ([#27720](https://github.com/langgenius/dify/issues/27720)).
  - The max-iterations setting was silently capped at 5 ([#19589](https://github.com/langgenius/dify/issues/19589)).
  - 21 security advisories, including a code-node sandbox escape with root permissions (CVE-2025-3466, CVSS 9.8).

**n8n** (2.38.x).
- **License:** Sustainable Use License.
- **Core pieces:** a LangChain-based AI Agent node (Tools Agent), max iterations defaulting to 10, and per-tool human review gates.
- **Problems:**
  - **Memory stores only input and output, not tool calls**, so the model "learns" to claim tool calls it never made ([#14361](https://github.com/n8n-io/n8n/issues/14361), open, 56 comments).
  - Tool errors kill the workflow instead of being fed back to the agent ([#24042](https://github.com/n8n-io/n8n/issues/24042)).
  - "Agent stopped due to max iterations" across providers; closed as stale ([#18892](https://github.com/n8n-io/n8n/issues/18892)).
- **Security:** 180 advisories, 166 of them in 2026.
  - **CVE-2025-68613** (expression-injection RCE, CVSS 9.9) is **in CISA KEV** ([THN](https://thehackernews.com/2026/03/cisa-flags-actively-exploited-n8n-rce.html)).
  - CVE-2026-21858 "Ni8mare" is an unauthenticated RCE rated CVSS 10 ([Cyera](https://www.cyera.com/research/ni8mare-unauthenticated-remote-code-execution-in-n8n-cve-2026-21858)).
  - Repeated sandbox-escape bypasses: CVE-2026-25049 bypassed the fix for 68613.

**Flowise** is **end-of-life**.
- **Timeline:** Workday acquired it in Aug 2025; the repo was archived Aug 13, 2026; support ended Aug 31, 2026 ([discussion](https://github.com/FlowiseAI/Flowise/discussions/6727)).
- **The maintainers' own reason:** "developers are increasingly relying on new coding agents… The typical rigid workflow low-code approach quickly hits the limit when it comes to complexity."
- **Security:** 130 advisories, 41 critical.
  - CVE-2025-59528 (CVSS 10): the CustomMCP config is passed to `Function()`, and it has been **exploited in the wild** ([THN](https://thehackernews.com/2026/04/flowise-ai-agent-builder-under-active.html)).
  - Advisories were still being filed after the archive, with no maintainers left.
- **HN reaction:** "A graph of predefined nodes and edges is useful when you already know the exact sequence… but the point of an AI agent is that it can decide what to do next" ([HN](https://news.ycombinator.com/item?id=49176920)).

**BeeAI Framework** (IBM, now at the Linux Foundation; v0.1.x).
- **Its strongest idea: `RequirementAgent`.** Declarative rules are compiled into per-step tool availability and `tool_choice` ([docs](https://framework.beeai.dev/modules/agents/requirement-agent)).
  ```python
  RequirementAgent(llm=..., tools=[ThinkTool(), WeatherTool(), SearchTool()], requirements=[
      ConditionalRequirement(ThinkTool, force_at_step=1),
      ConditionalRequirement(SearchTool, only_after=[WeatherTool], min_invocations=1),
      AskPermissionRequirement([DeployTool])])
  ```
  This gets small models to follow procedures without a hand-written state machine. Permission checks reuse the same mechanism.
- **Problems:**
  - TypeScript `Serializer.deserialize()` passed payloads to `Function()`, a CVSS 10 RCE. The first "fix" PR only added a README comment ([#1514](https://github.com/i-am-bee/beeai-framework/issues/1514)).
  - Hidden, provider-specific cache defaults broke Gemini and Bedrock ([#1369](https://github.com/i-am-bee/beeai-framework/issues/1369), [#1436](https://github.com/i-am-bee/beeai-framework/issues/1436)).
  - Forced `tool_choice` is unsupported on some models (#1441).
  - Its protocol, ACP, was merged into A2A about 6 months after launch.

**Atomic Agents** (v2.10).
- **Philosophy:** "anti-framework." It is schema-first on Instructor/Pydantic: `AtomicAgent[InSchema, OutSchema]`, `SystemPromptGenerator`, `BaseDynamicContextProvider.get_info()`.
- **Worth taking:**
  - Context providers as a tiny interface for injecting context.
  - Tools copied into your project, shadcn-style.
  - Agents and tools that chain by matching schemas.
- **Problems:**
  - There is no loop, durability, or parallelism; you write orchestration yourself.
  - Extension points had no declared contract until `BaseChatHistory` was added ([#262](https://github.com/BrainBlend-AI/atomic-agents/issues/262)).
  - v2.0 renamed everything and required Python 3.12 ([upgrade doc](https://github.com/BrainBlend-AI/atomic-agents/blob/main/UPGRADE_DOC.md)).

**Inngest AgentKit** (last release 0.13.2, Nov 2025; stagnating).
- **Core pieces:** `createAgent` and `createNetwork({agents, router, maxIter})`.
  - **Code routers** (`({callCount, lastResult}) => agent`) are the default; LLM routing is opt-in.
  - Each model or tool call becomes a memoized, retried Inngest step.
  ```ts
  createNetwork({ agents:[classifier, writer], maxIter:5,
    router: ({ callCount }) => callCount === 0 ? classifier : getDefaultRoutingAgent() })
  ```
- **Problems:**
  - The basic loop fails with `maxIter > 0` on both Anthropic and OpenAI ([#276](https://github.com/inngest/agent-kit/issues/276), open).
  - Resume drops Gemini thought signatures and hits "Duplicate step ID" ([#325](https://github.com/inngest/agent-kit/issues/325)).
  - The Zod v3/v4 split breaks MCP ([#312](https://github.com/inngest/agent-kit/issues/312)).
  - Durability depends on the Inngest platform.

**VoltAgent** (core 2.10, MIT; VoltOps observability is paid SaaS).
- **Core pieces:**
  - An `Agent` built on AI SDK models.
  - Supervisor and sub-agents via an injected `delegate_task` tool, with configurable stream-event forwarding.
  - A rich hook surface: `onPrepareMessages` *and* `onPrepareModelMessages`, plus `onToolEnd` output override, `onRetry`, and `onFallback`.
- **Problems:**
  - The maintainer-endorsed RFC [#1373](https://github.com/VoltAgent/voltagent/issues/1373) says the core API "creates semantic drift, duplicated types, and blocked access to newer ai-sdk capabilities" (it pins `ai:^6` while v7 is out). A VoltAgent 3 migration is coming.
  - The memory API has no ownership check, allowing cross-user conversation access, and a report sent by email got no response ([#1371](https://github.com/VoltAgent/voltagent/issues/1371)).
  - An output guardrail on the supervisor makes SSE streams never terminate ([#1415](https://github.com/VoltAgent/voltagent/issues/1415)).

**Cross-ecosystem security pattern.** The same five bug classes recur:
1. Executable deserialization: BeeAI, LangChain CVE-2025-68664, LangGraph checkpoint CVEs, smolagents, MetaGPT, Flowise.
2. In-process "sandboxes" (vm2, NodeVM, Pyodide validators, AST allowlists) with patch-bypass CVEs: n8n, Flowise, smolagents, CAMEL.
3. MCP config treated as trusted input (Flowise CustomMCP).
4. Tenant authorization bolted on afterwards: Flowise, Dify, VoltAgent, Agno CVE-2025-64168.
5. SSRF deny-lists in `baseUrl` and loaders: Pydantic AI's CVE-2026-25580 needed two follow-up CVEs.

**Adoption data.**
- The *Measuring Agents in Production* study ([arXiv 2512.04123](https://arxiv.org/abs/2512.04123), ICML 2026) looked at 20 production case studies.
  - **17 (85%) were built "entirely in-house with direct API calls."** Two more teams "start[ed] with frameworks like CrewAI during the experimental prototyping phase but migrat[ed] to custom in-house solutions for production."
  - 68% run at most 10 steps before a human intervenes.
  - The study's survey arm (n=86) disagrees, reporting 60.7% framework use. Hand-rolled loops are more common in serious deployments than in surveys.
- LangChain's (vendor) [State of Agent Engineering](https://www.langchain.com/state-of-agent-engineering) survey (n=1,340, Dec 2025) found quality is the top blocker (32%) and 89% of teams have observability.

---

## 3. 12-Factor Agents and practitioner principles

### 3.1 12-Factor Agents (HumanLayer, Dex Horthy)

[12-Factor Agents](https://github.com/humanlayer/12-factor-agents) (CC BY-SA 4.0 content / Apache-2.0 code) came out of HumanLayer in spring 2025. Dex Horthy [presented it at AI Engineer World's Fair 2025](https://www.youtube.com/watch?v=8kMaTybvDUw) and again at [MLOps Community Agents in Production (Aug 2025)](https://home.mlops.community/public/videos/12-factor-agents-patterns-of-reliable-llm-applications-dexter-horthy-agents-in-production-2025-2025-08-06). It is the most-cited practitioner rebuttal to framework-first agent building. Its starting observation: most production "agents" that work are "mostly deterministic code, with LLM steps sprinkled in at just the right points." Teams that start on a framework tend to reach 70–80% quality and then have to reverse-engineer the framework to go further. The [brief history section](https://github.com/humanlayer/12-factor-agents/blob/main/content/brief-history-of-software.md) describes the naive loop (LLM picks the next step, deterministic code runs it, the result is appended to context, repeat until "done"). It then names the failure mode: *"Agents get lost when the context window gets too long - they spin out trying the same broken approach over and over again."* The fix it proposes is **micro-agents inside deterministic DAGs**, each handling a well-scoped 3–20 step task.

The factors, and what each means for a toolkit:

| # | Factor | Core claim | What it means for a harness toolkit |
|---|---|---|---|
| 1 | Natural language → tool calls | The atomic unit is "LLM turns NL into a structured intent" | The model call is a function `context → intent`. It is not an opaque agent. |
| 2 | [Own your prompts](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-02-own-your-prompts.md) | Framework black-box prompts are "difficult to tune and/or reverse engineer to get exactly the right tokens into your model" | No hidden system prompts. Every token has to be inspectable and overridable. Prompts are code (templated, versioned, tested). |
| 3 | [Own your context window](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-03-own-your-context-window.md) | "Everything is context engineering." You don't have to use the standard message format. Serialize a `Thread{events: Event[]}` into a custom, dense format (e.g., XML-tagged blocks), and hide resolved errors | Keep the event log (source of truth) separate from the context renderer (a projection). The renderer should be pluggable. |
| 4 | [Tools are just structured outputs](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-04-tools-are-structured-outputs.md) | "The LLM decides what to do, but your code controls how it's done." | The model emitting an intent and the harness executing it are separate steps, and there is a gap between them (for approval, rewrite, deferral, batching). |
| 5 | [Unify execution state and business state](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-05-unify-execution-state.md) | Infer "current step / waiting / retry count" from the event thread instead of storing it separately. Benefits: serialization, debugging, recovery, forking, human-readable UIs | Event-sourced state. The thread is the checkpoint. |
| 6 | [Launch/pause/resume with simple APIs](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-06-launch-pause-resume.md) | "Often AI orchestrators will allow for pause and resume, but not between the moment of tool selection and tool execution." | Pausing between tool *selection* and tool *execution* must be supported, and a pause must survive process restarts. |
| 7 | [Contact humans with tool calls](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-07-contact-humans-with-tools.md) | `request_human_input` is just another intent. This allows "outer loop" agents (Agent→Human, triggered by cron or events) | HITL is a tool plus a durable wait. It is not a UI feature bolted onto a chat loop. |
| 8 | [Own your control flow](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-08-own-your-control-flow.md) | A switch over `next_step.intent` where some intents break the loop. Owning the loop lets you add summarization, LLM-as-judge, compaction, logging, rate limiting and "durable sleep / pause / wait for event" | The loop is user code or a small replaceable reference implementation. Extension points go around every step. |
| 9 | [Compact errors into context](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-09-compact-errors.md) | Feed formatted errors back for self-healing, cap `consecutive_errors` (~3), then escalate | Error formatting and a retry budget are first-class policies. Consecutive-failure counters feed stuck detection. |
| 10 | [Small, focused agents](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-10-small-focused-agents.md) | "3–10, maybe 20 steps max." Stay "really, really, really just close to the edge of the model capability" | Composition primitives (agent-as-step inside a workflow) matter more than autonomous swarms. |
| 11 | Trigger from anywhere | Webhooks, cron, Slack, email. Meet users where they are | The entry point is decoupled from the loop, and the transport is an adapter. |
| 12 | [Stateless reducer](https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-12-stateless-reducer.md) | Agent = `foldl(step, initial_state, events)` (the author calls it "mostly just for fun") | Pure step function, so replay, fork, deterministic tests and horizontal scale come cheaply. |
| 13 | [Pre-fetch context](https://github.com/humanlayer/12-factor-agents/blob/main/content/appendix-13-pre-fetch.md) | "If you already know what tools you'll want the model to call, just call them DETERMINISTICALLY" | Deterministic context-assembly stages run before the model call. |

**Critique of 12-factor itself.** It was written for "outer-loop" business workflows (deploy bots, ops approvals), not long-horizon coding or research agents. Coding/research agents since late 2025 have gone the other way. Anthropic's [long-running harness post (Nov 26, 2025)](https://businessdatasolutions.github.io/ai-wiki/sources/2025-11-26-anthropic-effective-harnesses-long-running-agents), Vercel's [d0 simplification (Dec 22, 2025)](https://vercel.com/blog/we-removed-80-percent-of-our-agents-tools) and [mini-swe-agent](https://github.com/swe-agent/mini-swe-agent) all give a strong model broad tools (bash plus a filesystem) and *fewer* deterministic rails. The "3–20 steps" rule is model-generation-dependent, and the factor 10 text itself admits this. Factor 3's custom non-message context formats also fight provider prompt caching and native tool-calling training, which is the lesson in [Manus's KV-cache post](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus). The durable part of 12-factor is the *ownership* principles (2, 3, 5, 6, 8, 9, 12). The specific topology advice (10, 13) ages quickly.

### 3.2 Other practitioner canon (what people do instead)

- **Anthropic, "Building effective agents" (Dec 19, 2024)**: [link](https://www.anthropic.com/engineering/building-effective-agents). It separates *workflows* ("LLMs and tools orchestrated through predefined code paths") from *agents* ("LLMs dynamically direct their own processes and tool usage"). On frameworks it says they "often create extra layers of abstraction that can obscure the underlying prompts and responses, making them harder to debug," and it recommends that developers "start by using LLM APIs directly: many patterns can be implemented in a few lines of code." Its three principles are simplicity, transparency (show planning steps), and a carefully engineered agent-computer interface (ACI). The live page has since been updated to list Anthropic's own Claude Agent SDK and AWS Strands among framework options, which quietly softens the "no framework" reading.
- **Anthropic, "Effective context engineering for AI agents" (Sept 2025)**: [link](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents). It describes three long-horizon techniques: **compaction**, **structured note-taking** (agentic memory outside the window), and **sub-agent architectures** that keep search context isolated. Its "Building agents with the Claude Agent SDK" post ([link](https://claude.com/blog/building-agents-with-the-claude-agent-sdk)) frames the loop as *gather context → take action → verify work → repeat*.
- **Anthropic, "Effective harnesses for long-running agents" (Nov 26, 2025)**: [summary](https://businessdatasolutions.github.io/ai-wiki/sources/2025-11-26-anthropic-effective-harnesses-long-running-agents), [code](https://github.com/anthropics/cwc-long-running-agents). Summarization alone was not enough for very long jobs. The harness had to tear down the session and rebuild it from a structured handoff file (feature list plus git commits). That is a **context reset**, not compaction.
- **Cognition, "Don't Build Multi-Agents" (Walden Yan, June 12, 2025)**: [link](https://cognition.com/blog/dont-build-multi-agents). Two principles: *"Share context, and share full agent traces, not just individual messages"* and *"Actions carry implicit decisions, and conflicting decisions carry bad results."* It names OpenAI Swarm and AutoGen as frameworks that "actively push concepts which I believe to be the wrong way of building agents." Cognition later refined the rule to: writes stay single-threaded, and extra agents contribute intelligence, not actions.
- **Manus, "Context Engineering for AI Agents" (Yichao 'Peak' Ji, July 18, 2025)**: [link](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus). The team rebuilt its framework four times. "KV-cache hit rate is the single most important metric for a production-stage AI agent" (input:output ratio is about 100:1). Other rules: *mask, don't remove* tools (logit masking over a stable tool prefix); use the filesystem as unbounded context; recite objectives (todo.md) to steer attention; *keep the wrong stuff in*; avoid few-shot uniformity.
- **Armin Ronacher, "Agent Design Is Still Hard" (Nov 21, 2025)**: [link](https://lucumr.pocoo.org/2025/11/21/agents-are-hard/), [HN](https://news.ycombinator.com/item?id=46013935). He reports that SDK abstractions (the Vercel AI SDK in particular) break under real tool use, saying "the differences between models are significant enough that you will need to build your own agent abstraction." He cites provider-side tools such as Anthropic web search that "routinely destroys the message history" through the SDK. He now prefers explicit cache management. Other points: reinforcement messages injected via tool results; isolating failures in sub-agents or through context editing; a shared virtual filesystem between tools; evals remain "the hardest unsolved problem."
- **Mario Zechner, "What I learned building an opinionated and minimal coding agent" (Nov 30, 2025)**: [link](https://mariozechner.at/posts/2025-11-30-pi-coding-agent/). Pi ships 4 tools (read/write/edit/bash) and a system prompt plus tool definitions under 1k tokens. He criticizes Claude Code because "the system prompt and tools also change on every release," and says harnesses "inject stuff behind your back that isn't even surfaced in the UI"; "I want to inspect every aspect of my interactions with the model. Basically no harness allows that." His unified LLM API (`pi-ai`) takes provider quirks seriously: `max_tokens` vs `max_completion_tokens`, unsupported `store`, converting thinking traces across providers mid-session, **abort support** ("many unified LLM APIs completely ignore providing a way to abort requests"), and **split tool results** (an LLM part and a UI part). He deliberately leaves out MCP (Playwright MCP costs 13.7k tokens), sub-agents, plan mode and todo lists, and he runs in "YOLO" mode because "as soon as your agent can write code and run code, it's pretty much game over" for in-process security theater.
- **Thorsten Ball, "How to Build an Agent, or: The Emperor Has No Clothes" (Apr 15, 2025)**: [link](https://ampcode.com/notes/how-to-build-an-agent). A working code-editing agent in about 315 lines of Go: "an LLM, a loop, and enough tokens."
- **Braintrust, "The canonical agent architecture: A while loop with tools" (Aug 7, 2025)**: [link](https://www.braintrust.dev/blog/agent-while-loop), [HN](https://news.ycombinator.com/item?id=45158559). Claude Code and the OpenAI Agents SDK both reduce to this loop, which "wins for the same reason as UNIX pipes and React components."
- **mini-swe-agent (SWE-agent team)**: [link](https://github.com/swe-agent/mini-swe-agent). Roughly 100 lines, bash only, no tool-calling API, linear history (trajectory == messages). It reports >74% on SWE-bench Verified, which suggests that as models improve, harness *complexity* is not what drives performance.
- **Vercel d0 (Dec 22, 2025)**: [link](https://vercel.com/blog/we-removed-80-percent-of-our-agents-tools). They removed 14 specialized tools and replaced them with one sandboxed bash tool over files. Success went from 80% to 100%, time dropped 3.5x, and tokens dropped 37%. "We were constraining reasoning because we didn't trust the model to reason."
- **Phil Schmid, "The importance of Agent Harness in 2026" (Jan 5, 2026)**: [link](https://www.philschmid.de/agent-harness-2026). The model is the CPU and the harness is the OS. He adds "Build to delete": the Bitter Lesson means harness code must be easy to rip out as models change.
- **Octomind, "Why we no longer use LangChain" (June 2024)**: [link](https://web.archive.org/web/20260610162116/https://octomind.dev/blog/why-we-no-longer-use-langchain-for-building-our-ai-agents/index.html), [HN](https://news.ycombinator.com/item?id=40739982). After 12 months in production, the team found that moving to sub-agents that interact with a parent was blocked by LangChain's rigid abstractions. Replacing it with modular building blocks simplified the codebase.
- **HN sentiment (2025–2026)**: "Obscuring core logic is the most egregious part of most agent frameworks. One needs a clear view of what, exactly, is being sent to the underlying language model" (kristjansson, [Apache Burr thread, 2026](https://news.ycombinator.com/item?id=48478157)). "If you are writing a workflow, use a workflow engine (Airflow, Temporal, etc), and call some LLMs with a small LLM library" (lukebuehler, same thread). "these agent frameworks do very little in terms of value add. Main thing they do is handling tool calling and some prompt wrapping and maybe naive chat history management" (0x457, [July 2025](https://news.ycombinator.com/item?id=44435860)). The counter-argument from the same 2026 thread: one env var giving "a UI where i can nicely go through all of my traces... is something a hand rolled solution just can't really compete with" (fxwin). Observability, evals and deployment are the value frameworks still hold.

**Synthesis of what practitioners do instead.** The observed stack in 2026:
1. A thin, provider-aware model client (native SDKs or a small unifier), with explicit cache control and abort.
2. A hand-written while loop (tens to hundreds of lines) with a step budget and a consecutive-error counter.
3. Few, broad tools (bash/filesystem in a sandbox) instead of many narrow ones.
4. A workflow/durable-execution engine (Temporal, Inngest, DBOS, Restate) *outside* the loop for long-running work. The [Temporal × OpenAI Agents SDK integration](https://docs.temporal.io/develop/python/integrations/openai-agents) runs "the agent loop, tool selection, and handoffs" inside the Workflow and model calls as Activities, "so they retry durably and are not repeated during Workflow replay." It was [announced in 2025](https://temporal.io/blog/announcing-openai-agents-sdk-integration) and third parties report it went GA in Mar 2026. The docs still mark the sandbox and streaming features as pre-release.
5. OTel-based tracing. The [GenAI semantic conventions](https://dev.to/azena-ai/opentelemetrys-genai-semantic-conventions-are-not-stable-yet-heres-what-actually-shipped-in-2026-3mke) (`invoke_agent` → `chat` → `execute_tool`) were still all "Development" status as of July 2026.
6. Context management written by hand: compaction, resets from handoff files, filesystem memory.
7. A framework only where it pays for itself: UI streaming protocols, traces UI, or durable checkpoints.

---

## 4. Cross-framework comparison

Legend: ● strong or first-class, ◐ partial, buggy, or bolted on, ○ absent or DIY. "Churn" counts major API breaks or rewrites between mid-2025 and Sep 2026.

| Framework (Sep 2026) | Loop ownership / customization | Stop & budget controls | Stuck detection | Context / compaction | Durability & HITL | Hooks / middleware | Multi-agent | Sandboxing | Lock-in / telemetry | Churn |
|---|---|---|---|---|---|---|---|---|---|---|
| **LangGraph / LangChain 1.x / deepagents** | ◐ graph = full control; `create_agent` = middleware; harness not composable | ◐ recursion limit (default 1000), call limits; no token budget | ○ | ◐ summarization, context editing, FS offload; data-loss bugs | ● checkpointers, `interrupt`; ◐ node-replay semantics | ● before/after/wrap, `jump_to`; async gaps | ◐ supervisor lib abandoned; subagents via tools | ◐ sandbox backends; local shell unsafe | ◐ LangSmith pull; server runtime ELv2 | Medium (1.0 reset; v3 stream events) |
| **OpenAI Agents SDK** | ◐ fixed Runner loop; `call_model_input_filter` | ◐ `max_turns`, `StopAtTools`, error handlers | ○ | ◐ Responses-only compaction session; buggy | ● `RunState` approvals; Temporal integration | ◐ observe-only hooks; guardrails | ◐ one-way handoffs; history semantics changed twice | ● `SandboxAgent` + 7+ providers (beta) | ◐ tracing → OpenAI by default; Responses-state coupling | High (0.x; default model changes; managed Agents API) |
| **Vercel AI SDK 7** | ● `prepareStep`, composable `stopWhen`, own loop easy | ● step predicates; ◐ `WorkflowAgent` unlimited by default | ○ | ○ DIY via `prepareStep` | ◐ `WorkflowAgent` (stream only); signed approvals | ◐ lifecycle callbacks | ○ DIY; `HarnessAgent` wraps others | ◐ via harness sandboxes | ● provider-neutral; ◐ reasoning-item leaks | Very high (v5, v6, v7 in 11 mo) |
| **Pydantic AI V2** | ● `iter()` nodes, capabilities, hook grid | ◐ `UsageLimits`; no per-tool limits | ○ | ◐ history processors (pairing bug); Harness compaction | ● Temporal/DBOS/Prefect capability; deferred tools | ● before/after/wrap/error everywhere; ordering unsolved | ○ DIY delegation | ◐ CodeMode via Monty (Harness) | ● neutral; Logfire optional | High (V1→V2 in <10 mo) |
| **CrewAI 1.15** | ○ role/backstory prompts hidden; Flows give skeleton | ◐ `max_iter`, `max_execution_time` | ○ (request closed) | ◐ `respect_context_window`; `SystemExit` bug | ◐ Flow persistence, checkpoints (new) | ◐ hooks bypassed until Aug 2026 | ◐ hierarchical manager unreliable; ping-pong | ○ (deprecated → E2B/Modal) | ○ aggressive telemetry, AMP upsell; OpenAI embedder default | High (104 releases in 2026) |
| **MAF (AutoGen+SK)** | ◐ workflows explicit; agent loop fixed | ● composable termination (AutoGen); MAF limits | ◐ Magentic stall counter | ◐ non-destructive `CompactionProvider`; many bugs | ● superstep checkpoints, `request_info`; ◐ side-effect replay | ● 3-layer middleware; ◐ not fail-closed | ● many builders; ◐ handoff context bugs | ● CodeAct in Hyperlight micro-VMs | ◐ Azure/Foundry gravity; OTel default | Extreme (0.2→0.4→MAF; AG2 fork→v1) |
| **smolagents** | ◐ `step()` manual loop possible | ◐ `max_steps` | ○ | ○ none | ○ | ◐ step callbacks (post-step only) | ◐ managed agents; leak into parent | ◐ E2B/Modal/Docker; local executor = CVE magnet | ● neutral | Low, but stalled since May 2026 |
| **Letta / Letta Code** | ○ server-owned loop (legacy); harness CLI now | ◐ | ○ | ◐ summarizer/compaction (21 fixes in one release) | ● server-persisted agents; ◐ | ◐ | ◐ shared blocks, sleep-time agents | ◐ tool sandbox | ◐ Letta Cloud pull; Postgres | Extreme (4 architectures; server archived) |
| **Claude Agent SDK** | ○ loop inside CLI subprocess; hooks + options only | ◐ max turns, budget options | ○ | ● Claude Code auto-compaction; ◐ no programmatic `/compact` | ◐ resume/fork, hook `defer` | ● rich PreToolUse/permissions; ◐ gaps (Read, Python parity) | ● subagents; ◐ Agent Teams not via SDK | ◐ permission modes; OS sandbox in CLI | ○ Claude-only; Python/TS only | High (patch-level breaks) |
| **OpenHands SDK** | ● event-sourced conversation; agent pluggable | ◐ max iterations, budgets | ● `StuckDetector` (false positives) | ● condenser-as-event | ● event log replay, confirmation policy | ◐ | ○ acknowledged immature | ● local/docker/remote workspaces | ● neutral (LiteLLM) | Medium (V0→V1 done) |
| **Strands (harness-sdk)** | ● model-driven loop + typed mutable hooks | ● turns/tokens limits (checked at iteration start) | ◐ Swarm ping-pong (off by default) | ◐ sliding/summarizing managers; recursion bug | ◐ session managers; interrupts | ● typed writable events | ● Swarm/Graph/A2A; ◐ correctness bugs | ◐ via AgentCore | ◐ Bedrock default | Low–medium |
| **Agno v3** | ◐ | ○ limits not enforced | ○ | ◐ offloading new; no token-aware history | ◐ AgentOS, background queue | ◐ hooks skipped on continue | ◐ Teams re-plan loops | ◐ | ○ telemetry on hot path | High (v1→v2→v3) |
| **DSPy** | ○ modules own prompting; ● optimizable | ◐ `max_iters` | ○ | ○ | ○ | ○ | ○ | ◐ interpreter | ● neutral | Medium (LM layer rewrite) |
| **BeeAI** | ● RequirementAgent rules → per-step tool gating | ● rule-based `force_prevent_stop`, min/max invocations | ○ | ◐ memory types | ◐ serialization | ◐ emitter events | ◐ A2A | ○ | ◐ hidden cache defaults | Medium |
| **Inngest AgentKit** | ● code routers | ◐ `maxIter` (buggy) | ○ | ○ | ● Inngest steps (platform-bound) | ○ | ● networks + routers | ○ | ◐ Inngest platform | Stalled |
| **Dify / n8n / Flowise** | ○ visual graphs | ◐ max iterations (capped/buggy) | ○ | ◐ Dify tiered compaction (new) | ◐ human-input nodes | ○ | ◐ | ○ repeated sandbox-escape CVEs | ○ restrictive licenses; Flowise EOL | — |

**Reading the table.** No framework is strong in all ten columns. The strongest individual designs, one per concern:
- **Vercel AI SDK:** per-step loop control.
- **Pydantic AI:** hook grid and testing.
- **LangGraph:** durability.
- **OpenHands:** event-sourcing and stuck detection.
- **MAF:** micro-VM CodeAct and composable termination.
- **Strands:** typed mutable hook events.
- **BeeAI:** declarative tool-ordering constraints.
- **LangChain deepagents:** path-routed filesystem backends.
- **OpenAI Agents SDK:** serializable `RunState` approvals.

A componentized toolkit can reasonably aim to offer the best version of each column as an independent component.

---

## 5. Recurring deficiencies, ranked

Ranking uses **severity** (data loss, security, unbounded cost, silent failure) × **frequency** (the number of frameworks with documented instances).

| Rank | Deficiency | Severity | Frequency | Representative evidence |
|---|---|---|---|---|
| 1 | **Transcript invariant corruption.** Tool call/result pairing, reasoning items, and thinking signatures break under compaction, handoff, resume, approval, or provider switch | High: hard provider 400s; "permanently bricked" conversations | ~12 of 16 | LC #38352; OAI #2020, #1660; Vercel #8516, #11602; PAI #2050; Strands #3118; OpenHands #4591, #1438; Letta #2605; AgentKit #276, #325; n8n #22181 |
| 2 | **Context management late, lossy, or unaccounted.** Destructive summaries, count-based triggers, summarizer calls outside budgets, middleware state erased | High: silent data loss, cost | ~11 | LC #38867, #36624; MAF #7943, #8099, #8313; OAI #4434; Letta #3270, #3242; Strands #3338; OpenHands #911; Agno #4952; smolagents #901 |
| 3 | **Fail-open safety gates.** Approvals, guardrails, and hooks bypassed, swallowed, or trusting the model | Critical: unreviewed side effects | ~8 | OAI #4845, #4854, #991; LC #40200; CrewAI PR #7111; Vercel PR #15947; PAI #5536; OpenHands #4157; MAF "Terminate" caveat; Claude SDK ts#401 |
| 4 | **Soft stop conditions, no stuck detection, no hierarchical budgets** | High: runaway cost (e.g., a vendor-reported [$47k four-agent loop](https://web.archive.org/web/20260416095534/https://dev.to/waxell/the-47000-agent-loop-why-token-budget-alerts-arent-budget-enforcement-389i)) | ~13 | Agno #8304, #9385; Vercel WorkflowAgent unlimited; LG default limit 1000, #36139, #38842; Strands #4299; CrewAI #6414; OAI #191; AutoGen #5611; DSPy #9207; OpenHands #2482 (false positives) |
| 5 | **Sandboxes that aren't.** In-process interpreters and unsandboxed local executors | Critical: RCE, CVEs exploited in the wild | ~8 | smolagents CVEs; n8n KEV CVE-2025-68613; Flowise CVE-2025-59528; Dify CVE-2025-3466; CAMEL #4224; AutoGen #7462; BeeAI #1514 |
| 6 | **Churn and breaking changes** | High: migration cost, stranded ecosystems | ~14 | AutoGen→MAF, AG2 v1; Letta server archived; AI SDK v5/v6/v7; PAI V2; Agno v3; OAI 0.x default-model changes; DSPy 3.4; Flowise EOL; langgraph-supervisor abandoned |
| 7 | **Hidden or injected prompts; can't see what's sent** | Medium–high: undebuggable behavior drift | Ecosystem-wide | CrewAI role/backstory templates; Claude SDK ts#404, ts#379, py#948; DSPy "prompts not extractable"; Zechner on Claude Code; Anthropic and 12-factor on "black box" prompts |
| 8 | **Multi-agent handoff context loss or duplication; delegation hallucination; ping-pong** | Medium–high | ~9 | AutoGen #5045, #6295; MAF #1266, #4053, #8320; OAI #2171, #864; CrewAI #2838, #6414, TDS critique; smolagents #2565; Strands #4295; Cognition "Don't build multi-agents" |
| 9 | **Durable-execution semantics leak.** Node replay, side-effect replay, index-based resume, payload limits | High: duplicate payments or emails | ~6 | LG #7780, #6533; MAF #3938; CrewAI #5802, PR #6509; PAI #6883, #3359; Vercel WorkflowAgent constraints |
| 10 | **Provider abstraction leaks.** Reasoning and server-state coupling, provider-hosted tools, forced `tool_choice` | Medium–high | ~8 | OAI #569, #765, #2137; Vercel #7099, #10344; Ronacher on web search; BeeAI #1441, #1369; Strands overflow string-matching |
| 11 | **Observability lock-in and telemetry defaults** | Medium: trust, compliance, latency | ~5 | CrewAI #4525, PRs #6779/#7118; OAI #5008; Agno #8181, #8294; langsmith-sdk #2097; VoltOps SaaS |
| 12 | **Silent failures.** Swallowed persistence errors, false "success" statuses, OK spans on failure | High when hit | ~6 | Agno #9399; Letta #3151; Strands #3493, #4166; CrewAI hooks; OAI #5008 (one stderr line) |
| 13 | **Performance overhead** | Medium | ~5 | Claude SDK ts#34, py#333, ts#372; Agno telemetry; LG checkpoint bloat #7714; Agno O(N²) session writes |
| 14 | **Testing and evals are hard** | Medium, but cumulative | Ecosystem-wide | Ronacher: evals "the hardest unsolved problem"; MAP: 74% rely on human eval; only Pydantic AI (TestModel) and LangChain (LLMToolEmulator) ship serious test doubles |

### 5.1 The meta-complaints

1. **"Frameworks hide the prompt."** Anthropic: abstractions "obscure the underlying prompts and responses." 12-factor #2: black-box prompts are "difficult to tune and/or reverse engineer." DSPy users could not extract optimized prompts. CrewAI assembles prompts from role/goal/backstory templates. The Claude SDK injects undocumented reminders.
2. **"I can't see exactly what is sent to the model."** "Obscuring core logic is the most egregious part of most agent frameworks. One needs a clear view of what, exactly, is being sent" ([HN 2026](https://news.ycombinator.com/item?id=48478157)). Zechner: "Basically no harness allows that."
3. **"Too much magic, too many layers."** Octomind's "5 layers of abstraction"; Pydantic AI's maintainers conceding the graph "is dwarfing the complexity inherent to what the agentic loop is doing."
4. **"I can't customize the loop without forking or monkey-patching."** deepagents thresholds; LangChain #36310; Agno #9084 ("without monkey-patching"); the OpenAI SDK redirecting middleware requests to "build it on top."
5. **"The abstraction is at the wrong level for real tool use."** Ronacher: "the differences between models are significant enough that you will need to build your own agent abstraction."
6. **"Multi-agent is oversold."** Cognition; MAST failure rates; the CrewAI manager critique; OpenHands and Pydantic AI admitting multi-agent is immature.
7. **"Defaults change under me."** OpenAI's default model changed twice. Claude Code's prompt changes every release. AI SDK v7 changed `step.response.messages` semantics. LangGraph's recursion limit went from 25 to 1000.
8. **"Frameworks monetize via observability and platform gravity."** LangSmith, CrewAI AMP, VoltOps, OpenAI traces. HN: "Anything beyond this is usually a play to trap you into an ecosystem."

### 5.2 What practitioners do instead (summary)

- A hand-rolled while loop over a thin provider client.
- Few, broad tools (bash plus filesystem in a sandbox).
- A real workflow engine (Temporal, Inngest, DBOS, Restate) *around* the loop for durability.
- OTel tracing.
- Explicit prompt-cache management.
- Filesystem-based memory and notes.
- Context resets from handoff artifacts for very long tasks.
- Deterministic pre-fetching of context.
- Human approval as a tool plus a durable wait.

The MAP study's 85% in-house figure and Flowise's shutdown notice are the strongest 2025–2026 data points that this is the mainstream production path, not a contrarian stance.

---

## 6. Design implications for a componentized harness toolkit

### 6.1 Principles

**P1. The loop is user code. The toolkit ships a kernel and reference drivers, not an `Agent` god-class.**
- The kernel is a pure step function, following 12-factor #12 and OpenHands' event-sourcing: `step(state, input_event) -> (state', effects[])`.
- *Drivers* interpret the effects: sync, async, streaming, and durable (Temporal, Inngest, DBOS, Restate).
- A reference loop should be short enough to read in one sitting, well under 300 lines, so users can fork it without regret.
- This avoids the customization ceiling seen in LangChain #36310, deepagents' hardcoded thresholds, and OpenAI's refusal to add middleware.

**P2. Glass box: every model request is a first-class, inspectable artifact.**
- Before sending, the renderer produces a `ModelRequest` value: system blocks, tool schemas, messages, cache breakpoints, and provider params.
- It can be logged, diffed across versions, snapshot-tested, and replayed.
- Nothing is injected outside it. No hidden reminders (Claude SDK ts#404), no template-built backstories (CrewAI), no unextractable compiled prompts (DSPy).
- Toolkit prompt changes are versioned and show up in a diff.

**P3. The event log is the source of truth; the context window is a projection.**
- Keep an append-only log of typed events (user input, model output with provider-native items, tool call, tool result, approval, compaction, error, handoff).
- A pluggable **context renderer** turns log plus policy into the `ModelRequest`.
- Compaction, tool-result clearing, and memory injection all produce *new projections and marker events*. They never delete from the log. This combines MAF's `SUMMARY_OF_MESSAGE_IDS` idea with OpenHands' condensation-as-event, and makes LangChain #38867-style data loss structurally impossible.

**P4. Transcript invariants are enforced by types and validated before every send.**
- A "turn group" is atomic: an assistant message with its tool calls, reasoning items, and signatures, plus all matching tool results.
- Compaction cut points, handoff filters, session retrieval limits (OpenAI #3738), and approval pauses all operate on whole groups.
- A validator runs before each provider call. On failure it follows a declared *repair policy*, never an ad-hoc `_fix_broken_tool_use`.
- This addresses rank-1 bug class across roughly 12 frameworks.

**P5. Every policy decision fails closed.**
- Hook, guardrail, and approval results are strict tagged unions (`Allow | Deny(reason) | Ask | Defer | Rewrite(input)`), not truthy values.
- An exception or timeout inside a policy counts as a deny.
- Aborts propagate through every internal path with no `except Exception` swallowing (CrewAI PR #7111).
- Hooks must cover **all** model calls, including the summarizer, planner, router, and memory extractor, plus all tools, including built-ins (Claude SDK ts#401).

**P6. Approvals are authorization, not flags.**
- An approval is bound to `(run_id, tool_call_id, hash(tool_name, args), expiry)`, signed server-side, and re-validated against schema and policy on resume (Vercel PR #15947; Pydantic AI #5536).
- The harness can pause **between tool selection and tool execution**, and the pause survives a process restart (12-factor #6).

**P7. Budgets are hierarchical and enforced before spending.**
- Budgets cover tokens (input, output, cached), cost, wall-clock time, tool calls, and per-tool calls.
- They form a tree: sub-agents, summarizers, and routers draw from the parent (Strands #4299).
- They are checked *before* each model or tool call using a worst-case estimate, not only at iteration start. Pre-execution enforcement is what separates a real budget from an alert.
- Every run has a finite default, including durable runs (Vercel `WorkflowAgent` has none).

**P8. Stuck detection is a component with a nudge-then-escalate ladder.**
- Detectors include repeated (tool, args-hash, result-hash), consecutive errors (12-factor #9), alternation and ping-pong, no progress against a declared objective, and monologue. Monologue thresholds must be model-aware to avoid OpenHands #2482.
- Actions escalate in steps: inject a reinforcement message (Ronacher, Manus "recitation"), then switch model or strategy, then request human input, then terminate with a structured reason.

**P9. Side effects are explicit.**
- Tools declare `effect: pure | idempotent | side_effecting`.
- Side-effecting tools get idempotency keys derived from `(run_id, tool_call_id)`, are never cached by default (CrewAI PR #6509), and are never silently replayed on resume (MAF #3938, LangGraph node replay).

**P10. The provider layer is thin and preserves provider-native items.**
- It unifies transport, streaming, **abort** (Zechner), retries and fallback, and usage accounting including cache tokens.
- It *carries through* provider-native items (reasoning items, thought signatures, server-side tool blocks, cache-control markers) rather than normalizing them away.
- It publishes a **capability matrix** (forced tool_choice, parallel tools, native structured output, caching style, context size) that policies can query. This avoids BeeAI's forced-`tool_choice` failures and Strands' string-matched overflow detection.
- Mid-session provider switching is an explicit, lossy conversion step with a report (Zechner's thinking-to-`<thinking>` conversion).

**P11. Observability is local-first and on-standard, with no phone-home.**
- Emit OpenTelemetry GenAI spans (`invoke_agent` → `chat` → `execute_tool`). The conventions are still "Development" status, so pin a version.
- Include a local trace viewer that renders the exact `ModelRequest` and response.
- No telemetry to the toolkit vendor, ever. Exporters are off the hot path and never block runs (Agno #8181, #8294).
- Cost ledgers are computed per call and are cache-aware (CrewAI PR #7260; OpenHands #4817).
- Persistence and export failures are loud (Agno #9399).

**P12. Isolation comes from process or VM boundaries. The docs list what isn't covered.**
- A sandbox interface covers local (explicitly unsafe), container, microVM (Hyperlight, Firecracker), and remote providers.
- A portable **workspace manifest** supports snapshot and rehydrate (OpenAI `Manifest`, Dify home snapshots).
- In-process interpreters are labeled convenience, never security (smolagents SECURITY.md).
- Never deserialize executable state: no pickle, `Function()`, or `eval` in checkpoints or config (BeeAI, LangChain, LangGraph, smolagents CVEs).
- Every stored object carries a tenant or owner (VoltAgent #1371, Agno CVE-2025-64168).
- Isolation claims ship with a "not covered" list, following the Claude Agent SDK docs.

**P13. Contracts are versioned independently from batteries. Build to delete.**
- The transcript schema, hook contract, provider interface, and checkpoint format each carry a semver and migration tooling.
- Batteries (compaction strategies, memory, sub-agents, todo tools, harness presets) version separately and can be removed.
- This avoids the whole-framework majors of AI SDK, Pydantic AI, and Agno, and the stranded add-ons like `langgraph-supervisor`.
- It also reflects Schmid's "build to delete": Manus rebuilt four times; Vercel removed 80% of its tools.

**P14. Multi-agent is explicit context transfer, single-writer by default.**
- Sub-agents and handoffs take a **context-transfer function** `(parent_log) -> child_initial_context` and a **result-transfer function** `(child_log) -> parent_events`. Both are testable and visible in traces.
- Default to single-writer: sub-agents contribute information, not conflicting actions (Cognition).
- Cycle and ping-pong detection is on by default (Strands has it off; CrewAI #6414).

### 6.2 Concrete components

| # | Component | Responsibility | Borrow from | Avoid |
|---|---|---|---|---|
| 1 | `model-io` | Provider adapters, streaming, abort, retries/fallback chains, capability matrix, raw request/response capture, cache-control planning, usage/cost including cache tokens | pi-ai (Zechner), Vercel provider layer, Pydantic AI models | Normalizing away reasoning items and signatures; string-matched errors |
| 2 | `transcript` | Typed append-only event log; turn groups; invariant validator and repair policy; versioned serialization; fork/branch; tenant stamps | OpenHands events, 12-factor Thread/Event, OpenAI `AdvancedSQLiteSession` branching | Flat mutable `list[Message]` with many writers |
| 3 | `context-renderer` | Log to `ModelRequest` projection: system blocks, tool defs (stable prefix, mask-not-remove), memory injection, reminders/recitation, pre-fetched context, token accounting | Manus KV-cache rules, 12-factor #3/#13, Atomic context providers, LangChain `ContextEditing` | Hidden injected text; per-turn tool-set churn that busts the cache |
| 4 | `compaction` | Strategies: clear old tool results, offload large results to handles, summarize (transactional, fails closed, budgeted, pair-aware), **reset-from-handoff-artifact**; token-fraction triggers; convergence guard | Dify tiered compaction, Agno offloading, deepagents eviction, MAF non-destructive markers, Anthropic resets | Count-based triggers; destructive summaries; unaccounted summarizer calls |
| 5 | `kernel` + `drivers` | Pure step reducer; sync/async/stream drivers; durable driver adapters (Temporal, Inngest, DBOS, Restate, SQLite checkpoint); cancellation checkpoints | 12-factor #8/#12, Temporal × OpenAI integration, Strands cancellation points | Node-replay semantics users must reason about; index-based resume |
| 6 | `stop-policy` | Composable predicates (`|`, `&`): step count, tool-called, final-answer tool, text match, budget exhausted, external signal; graceful wind-down via a visible `remaining_steps` | AutoGen termination conditions, Vercel `stopWhen`, OpenAI `StopAtTools`, LangGraph `RemainingSteps`, DSPy `submit` | Single `max_turns`; unlimited defaults |
| 7 | `budget` | Hierarchical token/cost/time/tool budgets with pre-execution enforcement and a per-call ledger | Strands limits, Pydantic AI `UsageLimits`, MetaGPT `invest` | Per-invocation-only scope; alerts instead of enforcement |
| 8 | `stuck` | Detectors (repeat, alternation, error streak, monologue, no-progress) plus an escalation ladder | OpenHands `StuckDetector`, Magentic ledgers, Strands ping-pong | Terminal-only reactions; model-agnostic thresholds |
| 9 | `hooks` | Typed event bus: before/after/wrap/error for run, step, model call, tool validate/execute, compaction, handoff, persistence; typed writable fields; declared ordering constraints; fail-closed | Pydantic AI hook grid, Strands writable events, LangChain onion order, Claude SDK `defer` | Observe-only hooks; separate sync/async implementations that drift; internal calls bypassing hooks |
| 10 | `tools` | Schema and validation, concurrency, timeouts, cancellation, effect declarations, idempotency keys, split LLM-part/UI-part results, error formatting with streak counter, result offloading | pi-ai split results, 12-factor #4/#9, Agno offload | Default caching of side-effecting tools; errors that crash the workflow |
| 11 | `approvals` | Deferred calls, signed and bound approvals, durable waits, `request_human_input` tool, approval UIs as adapters | OpenAI `RunState`, Pydantic AI `DeferredToolRequests`, Vercel HMAC approvals, n8n tool gates | Bool flags; client-reconstructed approvals |
| 12 | `rules` | Declarative tool-ordering and permission requirements compiled to per-step tool availability (masking) | BeeAI `RequirementAgent`, Manus logit masking, Vercel `activeTools` | Hand-written state machines per agent |
| 13 | `sandbox` | Workspace manifest; local, container, microVM, and remote providers; snapshot/rehydrate; filesystem shared between tools | OpenAI `Manifest`, MAF Hyperlight CodeAct, OpenHands workspaces, Ronacher's shared FS | In-process interpreters as "sandboxes"; host mounts without validation |
| 14 | `vfs` | Virtual filesystem with path-routed backends (scratch, durable memory, sandbox, object store) | deepagents `CompositeBackend`, Letta MemFS (git-backed) | Memory as opaque vector blobs only |
| 15 | `memory` | Pinned vs on-demand memory files; background consolidation agent; provenance and expiry to fight "garbage" | Letta MemFS/sleep-time, Anthropic note-taking | Unbounded auto-extracted memories (HN critique) |
| 16 | `delegation` | Agent-as-tool and handoff with explicit context/result transfer functions; single-writer policy; cycle detection; nested streaming visibility | OpenAI `HandoffInputData`, Cognition principles, AgentKit code routers | Hidden sub-agent traces (OAI #864); full-history dumps (MAF #1266) |
| 17 | `observe` | OTel GenAI spans, local trace/`ModelRequest` viewer, cost ledger, redaction, loud export failures | MAF OTel defaults, Braintrust/Logfire UX | Vendor phone-home; blocking exporters |
| 18 | `testkit` | Fake and scripted models, record/replay cassettes of `model-io`, transcript invariant fuzzing (compaction × handoff × resume × approval), tool emulators, eval hooks for harness changes | Pydantic AI `TestModel`/`FunctionModel`, LangChain `LLMToolEmulator` | Tests that require live model calls |
| 19 | `presets` | Thin, deletable recipes: coding agent (4 tools + bash sandbox), research agent (sub-agent fan-out), workflow step agent (12-factor micro-agent), "wrap an existing harness" backend (Claude Agent SDK / Codex / Pi) | Pi, mini-swe-agent, Vercel `HarnessAgent`, deepagents | Presets that can't be decomposed into the components above |

### 6.3 Test matrix the toolkit should ship from day one

These tests follow directly from the bug record above:
- **Compaction:** runs mid-tool-batch; the summarizer fails with 429 or 500; the summarizer exceeds its budget; middleware state survives compaction.
- **Resume:** after a crash between tool selection and execution; with a pending approval; with a side-effecting tool already executed.
- **Handoff:** a handoff issued in parallel with a normal tool call (LangGraph #5277); a handoff to a model without vision or reasoning support.
- **Provider switch mid-session** with reasoning items and thought signatures present.
- **Fail-closed policies:** hook raises, times out, or returns a non-boolean.
- **Budgets:** nested sub-agent budget exhaustion; the ping-pong detector fires.
- **Persistence:** a non-serializable value in state must fail loudly (Agno #9399).

---

## 7. Open questions

1. **Keep failures in context, or remove them?** Manus says "keep the wrong stuff in" so the model updates its beliefs. 12-factor #3 and Ronacher recommend hiding resolved errors or isolating failures in sub-agents. This probably depends on the model and task. The toolkit should make it a renderer policy and evaluate both.
2. **Custom context formats vs native message and tool formats.** 12-factor argues for dense custom (XML-ish) projections. Prompt caching, native tool-calling post-training, and provider-hosted tools all favor native formats. Letta's v1 post-mortem suggests staying "in-distribution" wins as models improve.
3. **How much harness will future models need?** mini-swe-agent (bash only, >74% on SWE-bench Verified), Vercel d0 (fewer tools, 80%→100% success), and Pi (<1k-token prompt) suggest scaffolding should shrink. Anthropic's long-running harness (context resets, initializer/coder split) suggests long horizons still need structure. Components must be cheap to remove.
4. **Own durability, or delegate?** The toolkit could write its own checkpointer (LangGraph, OpenHands) or target Temporal, Inngest, DBOS, and Restate (OpenAI, Pydantic AI, AgentKit). Delegating brings serialization limits, loss of real-time streaming, and cancellation complexity (Pydantic AI #3359, #6883). Owning it brings replay-semantics bugs.
5. **Multi-agent topology.** Anthropic's research system uses parallel sub-agents; Cognition argues for single-writer. Is "sub-agents gather information, a single writer acts" a sufficient default, and how should conflicting parallel writes be detected?
6. **Wrap existing harnesses, or compete with them?** Vercel `HarnessAgent`, OpenAI's managed Agents API, and Claude Managed Agents push the loop to vendors. Should the toolkit treat Claude Code, Codex, and Pi as *backends* behind its transcript and policy layers? And how much control (hooks, budgets, context) survives that boundary, given the Claude SDK's subprocess limits?
7. **Stuck detection on reasoning models.** Monologue and repetition heuristics misfire on extended-thinking models (OpenHands #2482). Is there a model-agnostic progress signal, or does this need an LLM-as-judge progress ledger (Magentic-style) with its own cost?
8. **Memory quality.** File-based memory (Letta MemFS, Manus, Anthropic notes) is converging, but practitioners report memory "fills up with useless garbage." What provenance, expiry, and validation components are needed, and how do you evaluate memory?
9. **Approval UX vs authorization.** Signed, bound approvals are clearly right for security. How do they interact with "always approve" caching, multi-human routing (12-factor #7), and durable waits lasting days?
10. **Standards churn.** The OTel GenAI conventions are still "Development." MCP had a breaking 2.x release (CAMEL #4293). ACP merged into A2A within months. How tightly should contracts bind to these standards versus adapters?
11. **Evaluating harness changes.** Ronacher and the MAP study agree evals are the weakest link. What is the minimal eval harness (trajectory replay, golden `ModelRequest` diffs, outcome metrics) that makes "build to delete" safe?
