# What existing frameworks get wrong (and how harness-forge responds)

Sources: research/04 (Google ADK 2.9, Mastra 1.67, LibreChat 0.8.8, read from source, issues and changelogs, Sep 2026) and research/05 (LangGraph/deepagents, OpenAI Agents SDK, Vercel AI SDK 7, Pydantic AI V2, CrewAI, Microsoft Agent Framework/AutoGen, smolagents, Letta, Claude Agent SDK, OpenHands SDK, Strands, Agno, DSPy, BeeAI, AgentKit, Dify/n8n/Flowise).

## Ranked recurring deficiencies
| # | Deficiency | Examples | harness-forge answer |
|---|---|---|---|
| 1 | **Transcript invariant corruption** (tool call/result pairing, reasoning signatures broken by compaction, handoff, resume or approval) | ~12 of 16 frameworks: LangChain #38352, OpenAI SDK #2020, Vercel #8516, Letta #2605, OpenHands #4591 | Append-only epochs; `validateTranscript` + repair before every send; seeds never carry orphan tool calls; thinking stripped at epoch boundaries |
| 2 | **Context management late, lossy or unaccounted** (count-based triggers, destructive summaries, summarizer calls outside budget) | Mastra #11805 (5.7× token blowup), #14115; LibreChat silent emergency truncation (#15218) | Token-based profiles; reversible masking before lossy summaries; deterministic artifact trail; side calls go through `session.generate` (accounted, hooked); `degraded` events |
| 3 | **Fail-open safety gates** (hooks swallowed or bypassed) | ADK #4910 (first plugin returning a value skips governance hooks); Mastra iteration hook swallows errors; CrewAI hooks bypassed | Tiered HookBus: `policy` hooks always run, fail closed, and deny can't be downgraded; `observer` hooks always run |
| 4 | **Soft stop conditions, no stuck detection, no hierarchical budgets** | ADK `max_llm_calls` 500, Mastra `maxSteps`, LangGraph recursion limit 1000; runaway-loop bugs in ADK #3940/#5054, Mastra #9387/#21897, LibreChat #14371; a $47k agent loop | Typed statuses; goal tracker with verified completion; stuck detector + loop judge + recovery ladder; budget pools shared across subagents and episodes; unknown model states stop instead of looping |
| 5 | **Sandboxes that aren't** | smolagents local executor CVEs; ADK `BashToolPolicy` allows `*` by default; Mastra LocalSandbox not isolated; Dify/n8n/Flowise CVEs | Environment port with seatbelt/bwrap/docker/worktree; `auto` picks the strongest local sandbox; path confinement even for local |
| 6 | **Churn and breaking changes** | Mastra 67 minors in 8 months with beta banners; AI SDK v5→v7 in 11 months; AutoGen→MAF; Letta architectures ×4 | Zero runtime deps; small stable core contracts; components are independent files; blueprints are plain data |
| 7 | **Hidden prompts: "can't see what's sent"** | CrewAI role templates; undocumented Claude SDK reminders; DSPy compiled prompts | `hforge describe` prints the exact system prompt; `buildRequest()` is data; `recorder` middleware; ScriptedProvider exposes requests in tests; prompt snippets are attributed and versioned |
| 8 | **Multi-agent handoff context loss, duplication, ping-pong** | AutoGen #5045, MAF #1266, OpenAI SDK #2171, CrewAI #6414, Mastra #15734 | Explicit subagent briefs and condensed returns; single-writer default; read-only workers; depth/concurrency limits; stuck detection on stop churn |
| 9 | **Durable execution leaks** (side-effect replay, node replay) | LangGraph #7780, Mastra #22209 re-ran completed work, ADK 2.9 flipped resume semantics | Tool `effect` annotations; journal resume resolves interrupted calls by effect; `defer` pauses before execution |
| 10 | **Provider abstraction leaks** | OpenAI SDK reasoning coupling; Vercel provider-tool history corruption; ADK LiteLLM translation bugs | Opaque parts replayed verbatim; thinking signatures preserved; per-model capability registry that warns on unknown models |
| 11 | **Observability lock-in** | LangSmith breaks LibreChat runs (#15740); CrewAI telemetry defaults | Local JSONL journal + run reports; OTel GenAI export optional; sinks can never break the loop |
| 12 | **Testing is hard** | Few frameworks ship test doubles | ScriptedProvider + MemoryEnvironment; eval kit with pass^k and ablations |

## Framework by framework (one-liners)
- **Google ADK.**
  - *Steal:* context as a view compiled from an event log; honest resumability docs; environment abstraction.
  - *Avoid:* the only loop policy is a 500-call cap; no cancel API (#2425); first-returns-wins plugins; Workflow can't be a sub-agent (#5872); best eval metrics are tied to Vertex.
- **Mastra.**
  - *Steal:* named processor stages; uniform tool hooks; steering signals; programmable stop conditions with judge feedback; recorded-LLM tests.
  - *Avoid:* continuation computed from a finish-reason deny-list, causing runaway loops; Observational Memory blocking the hot path (#15677, #21849); 45–91 MB snapshots (#17284); can't abort a suspended run (#22532).
- **LibreChat.**
  - *Steal:* observation masking at 80% pressure; token-count calibration against provider usage; cache-stable truncation tiers; per-provider overflow signatures; allow/ask/deny tool rules; stream guards (`maxToolCallArgBytes`).
  - *Avoid:* harness only usable inside the app; behavior differs by entry point (#12476, #14249); silent emergency truncation; the Stop button didn't cancel MCP calls (#15515).
- **LangGraph / deepagents.**
  - *Steal:* checkpointers; `interrupt`; filesystem offload of large results.
  - *Avoid:* the harness (`create_agent`) isn't composable; recursion limit as the only brake.
- **OpenAI Agents SDK.**
  - *Steal:* serializable `RunState` approvals; many sandbox providers.
  - *Avoid:* observe-only hooks; history semantics that changed twice; tracing defaults to OpenAI.
- **Vercel AI SDK.**
  - *Steal:* `prepareStep` and composable `stopWhen`.
  - *Avoid:* no context management built in; high churn; `WorkflowAgent` unlimited by default.
- **Pydantic AI.**
  - *Steal:* a full hook grid; `TestModel`/`FunctionModel` test doubles; durable-execution integrations.
  - *Avoid:* V1→V2 in under 10 months; history processor pairing bugs.
- **OpenHands SDK.**
  - *Steal:* event-sourced conversation; condenser-as-event; `StuckDetector`.
  - *Avoid:* monologue detector false positives on reasoning models (#2482).
- **Claude Agent SDK.**
  - *Steal:* hooks with `defer`; subagents; auto-compaction.
  - *Avoid (as a framework):* the loop runs inside a CLI subprocess; Claude-only. harness-forge uses Claude Code through overlays and engines instead of fighting it.
- **12-Factor Agents.**
  - *Adopt:* own your prompts, context window and control flow; compact errors; stateless reducer; pause between tool selection and execution.
  - *Don't adopt blindly:* "3–20 step micro-agents" and custom non-message context formats (these fight caching and model training).

## What practitioners actually do (2026)
1. A thin provider client with explicit cache control and abort.
2. A hand-written while loop with a step budget and an error counter.
3. A few broad tools (bash + filesystem in a sandbox).
4. A durable workflow engine around the loop for long work.
5. OTel tracing.
6. Hand-written context management (resets from handoff files, filesystem memory).
7. A framework only where it pays for itself (UI streaming, trace viewers).

harness-forge is designed to be *that stack as reusable parts*: the loop is small and readable, and everything else is a removable component.
