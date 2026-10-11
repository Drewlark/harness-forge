# Google ADK, Mastra, LibreChat: what to copy and what to avoid

**Date:** 2026-09-14
**Scope:** How ADK, Mastra and LibreChat are built, what each does well, and where each falls short. The goal is input for a componentized toolkit for building custom agent harnesses.

**Method.** I shallow-cloned and read the source of:
- `google/adk-python` at v2.9.0 (commit 2026-09-12)
- `mastra-ai/mastra` with `@mastra/core` at 1.67.0-alpha.3 (commit 2026-09-14)
- `danny-avila/LibreChat` at v0.8.8-rc3 (commit 2026-09-14)
- `danny-avila/agents` (`@librechat/agents` 3.8.6)

I then searched GitHub issues and discussions with `gh`, read the official docs and changelogs, and read the few practitioner write-ups I could find. Hacker News gave me almost no specific criticism of ADK or Mastra, so most of the evidence here comes from GitHub issues, source code and changelogs. Issue states and dates are as of 2026-09-14. "Open" means unresolved.

---

## Executive summary

1. **All three frameworks have turned into harnesses in the last year, from different starting points.**
   - ADK began as a Gemini-first agent tree. In May 2026 it added a graph workflow engine (ADK 2.0).
   - Mastra began as a TypeScript agent and workflow library. It then added a whole "harness" layer: durable agents, goals, signals, schedules, background tasks and `AgentController`. Most of that layer is still marked beta.
   - LibreChat began as a multi-user ChatGPT clone. It now ships subagents, tool approval, Claude-Code-style hooks, scheduled runs, attached code workspaces, and a durable steering/queueing model.
   - All three are converging on the same set of features. None of them was designed as a set of small parts from the start, and it shows.

2. **Loop control is the weakest area in all three, and it looks the same everywhere.**
   - Termination is "a step or recursion cap, plus whatever the provider's finish reason implies":
     - ADK: `max_llm_calls` defaults to 500.
     - Mastra: `maxSteps` defaults to 5 on a plain agent and 1000 in controller sessions.
     - LibreChat: LangGraph's `recursionLimit`, 50 in the SDK and 25 "steps" in the product docs.
   - None of the three has built-in stuck detection. By that I mean spotting repeated identical tool calls, a run making no progress, or two agents handing a task back and forth.
   - Runaway loops are a recurring bug in all three: ADK #3940, #5054; Mastra #9387, #13012, #15717, #21897; LibreChat #14371.

3. **Hooks exist, but their guarantees are weak.**
   - ADK callbacks and plugins stop at the first handler that returns a value. That let governance hooks be skipped (#4910) and left before/after lifecycles unbalanced (#4775, fixed only in 2.9.0).
   - Mastra's `onIterationComplete` quietly swallows exceptions.
   - LibreChat's SDK has the most complete hook model: `PreToolUse`, `Stop`, `PreCompact` and others, with deny > ask > allow precedence. Operators can only reach it through experimental "agent plugins".

4. **Context management has matured unevenly.**
   - ADK's framing is the one to steal: context is a *view compiled* from session, memory and artifacts by a chain of processors.
   - LibreChat's SDK has the best mechanics:
     - Hiding tool results the model has already acted on ("observation masking").
     - Truncation that stays byte-identical between calls, so the prompt cache survives.
     - Correcting local token counts with the counts providers report.
     - A catalogue of how each provider signals context overflow.
   - Its failure mode is silent, though: after "emergency truncation" the run keeps going on a degraded context (discussion #15218).
   - Mastra's Observational Memory is a clever design, but it adds seconds of blocking I/O on every step (#15677, open). If the observer model fails, the user's turn hangs for about 4 minutes and then aborts (#21849, open). It also silently removes context that subagents should see (#21907).

5. **Durable and long-running execution is new in all three, and fragile.** ADK's resumability is still `@experimental` and at-least-once, and 2.9.0 reversed how a failed node behaves on resume. Mastra has leaked durable-run snapshots that caused finished runs to be run again (#22209), stored 50 MB+ snapshots (#17284), shipped a recovery regression in 1.62 (#22636, open), and cannot abort a suspended run (#22532, open). Cancellation is incomplete everywhere: ADK has no cancel endpoint (#2425, open since 2025-08), and LibreChat's Stop button did not reach MCP tool calls (#15515).

6. **Composition does not go in every direction.** In ADK 2.x, `Workflow` is not a `BaseAgent`, so it cannot be a sub-agent even though `SequentialAgent` is deprecated "in favor of Workflow" (#5872). In Mastra, a workflow owned by a specialist subagent restarts from step 1 on resume, because the subagent gets a new thread ID (#15734, open). In LibreChat, features only work from some entry points: the Agents API ignored `recursionLimit` (#12476), and Responses API calls cannot use subagents (#14249, open).

7. **Portability and churn are major costs.**
   - ADK's best evaluation metrics, memory, sessions and deployment are tied to Vertex AI, and Java still has no 2.0.
   - Mastra core ships three major versions of the Vercel AI SDK provider packages at once (v5, v6, v7). It released 67 minor versions between 1.0 (2026-01-20) and September 2026, and much of that surface is beta with "breaking changes may occur without a major version bump". Multi-agent support has been renamed twice (AgentNetwork → vNext network → `.network()` → deprecated in favour of supervisors), and `Harness` became `AgentController`.
   - LibreChat's harness only exists inside the LibreChat app (Express, MongoDB, Redis) and is tied to LangChain/LangGraph. Turning on LangSmith tracing breaks every agent run (#15740).

8. **Code size is a warning sign.** Mastra `agent.ts` is 10,144 lines. LibreChat `api/server/controllers/agents/client.js` is 6,168 lines. ADK `runners.py` is 2,304 lines. All three accumulate behaviour in central god objects instead of in parts you can swap.

**Bottom line for our toolkit:** build a small, strict loop kernel with:
- typed stop reasons and budgets for steps, tokens, cost and time
- phase-ordered middleware that guarantees lifecycles stay balanced
- an event log as the single source of truth, with context as a view compiled from it
- a first-class side-effect ledger and cancellation token
- one uniform "runnable" interface that agents, workflows, tools and subagents all implement

Everything else plugs in: memory, compaction, sandboxes, permissions, durability backends, evals and exporters. Each plug-in should declare its failure policy and cost profile.

---

## 1. Google Agent Development Kit (ADK)

### 1.1 Snapshot

| | |
|---|---|
| Repos | `google/adk-python` (21.5k stars, 509 open issues), `adk-go` (8.8k), `adk-java` (1.7k), `adk-js` (1.4k), `adk-web` (dev UI), `adk-docs` |
| Versions | Python 2.9.0 (2026-09-10); Go 2.4.0 (2026-09-11); JS 2.0.0 (2026-08-21); **Java 1.9.0 (2026-08-31), no 2.0 yet** |
| Milestones | 1.0 (May 2025); 2.0.0 GA for Python on 2026-05-19, adding the graph workflow engine; Go 2.0 on 2026-06-30 |
| Positioning | "Code-first", model-agnostic in principle, optimised for Gemini, Vertex AI Agent Engine and Cloud Run |

### 1.2 Architecture and core abstractions

**Agents.**
- `BaseAgent` is the tree node. `LlmAgent` (alias `Agent`) runs the model–tool loop.
- `SequentialAgent`, `ParallelAgent` and `LoopAgent` are the 1.x "workflow agents". In 2.x they are `@deprecated` in favour of `Workflow` (see `agents/loop_agent.py`).
- 2.x adds an agent `mode: Literal['chat', 'task', 'single_turn']`: `chat` as a sub-agent, `single_turn` as a workflow node.
- `RemoteA2aAgent` wraps an A2A peer. `LangGraphAgent` wraps a LangGraph graph.

```python
from google.adk.agents import LlmAgent
from google.adk.tools import AgentTool

researcher = LlmAgent(name="researcher", model="gemini-3-flash",
                      instruction="Research {topic}", output_key="notes")
root = LlmAgent(
    name="root", model="gemini-3-flash",
    instruction="Coordinate. Use researcher when facts are needed.",
    tools=[AgentTool(agent=researcher)],   # agent-as-tool (isolated call)
    sub_agents=[...],                      # LLM-driven transfer_to_agent
    before_model_callback=my_guard,        # return LlmResponse to short-circuit
    output_schema=MyModel,                 # adds set_model_response tool when tools present
)
```

**Workflows (2.x).**
- A `Workflow` is a graph of nodes. Nodes can be functions, agents, tools or nested workflows.
- It supports routes, `JoinNode`, `RetryConfig`, `NodeTimeoutError`, dynamic nodes (`ctx.run_node()`), parallel workers, and human input via `RequestInput`.
- It is exported from `google.adk.workflow`. Since 2.9.0 it can also be loaded from YAML.

```python
from google.adk import Agent, Event, Workflow
from google.adk.events import RequestInput

def request_human_review(draft: str):
    yield RequestInput(message=f"Approve, reject, or give feedback:\n{draft}")

def handle_review(node_input: str):
    if node_input == "approve": yield Event(route="approved")
    elif node_input == "reject": yield Event(route="rejected")
    else: yield Event(state={"feedback": node_input}, route="revise")

root_agent = Workflow(name="review", edges=[
    ("START", process_input, draft_email, request_human_review, handle_review),
    (handle_review, {"approved": send_email, "rejected": reject_email, "revise": draft_email}),
])
```
(Adapted from `contributing/samples/workflows/request_input/agent.py`.)

**Runtime.**
- `Runner` (2,304 lines) wires the agent to `SessionService`, `ArtifactService`, `MemoryService`, credential service and plugins.
- `run_async(user_id, session_id, new_message, run_config)` yields `Event`s.
- `InvocationContext` holds per-invocation state.
- `App` is the top-level container: `root_agent`, `plugins`, `events_compaction_config`, `context_cache_config`, `resumability_config`.

**Events and actions.**
- Everything is an `Event` appended to the session.
- Side effects travel in `EventActions`: `state_delta`, `artifact_delta`, `transfer_to_agent`, `transfer_reason` (added in 2.9.0 "to prevent loops"), `escalate`, `skip_summarization`, `requested_auth_configs`, `compaction`.
- `Event.is_final_response()` decides whether the loop ends (`events/event.py`).

**The LLM loop** (`flows/llm_flows/base_llm_flow.py`):

```python
async def run_async(self, invocation_context):
    while True:
      last_event = None
      async with Aclosing(self._run_one_step_async(invocation_context)) as agen:
        async for event in agen:
          last_event = event
          yield event
      if not last_event or last_event.is_final_response() or last_event.partial:
        break
```

- Each step runs these request processors in order (`single_flow.py`):
  - basic
  - auth
  - request confirmation
  - instructions
  - identity
  - compaction
  - interactions
  - contents
  - context cache
  - NL planning
  - code execution
  - output schema
  - agent transfer, in the auto flow
- Then comes the model call with before/after model callbacks, and then function-call handling with before/after tool callbacks.
- The only built-in cap is `RunConfig.max_llm_calls`: default 500, overridable with `ADK_MAX_LLM_CALLS` since 2.8.0; a value ≤ 0 means unbounded.

**State and memory.**
- `Session.state` uses key prefixes for scope: `app:`, `user:`, `temp:`, or none for session scope. 2.x adds optional Pydantic `state_schema` validation.
- Session backends: InMemory, SQLite, Database (SQLAlchemy), VertexAi.
- `BaseMemoryService` has InMemory, `VertexAiMemoryBankService` and `VertexAiRagMemoryService` implementations, exposed to agents through `load_memory` and `preload_memory` tools.
- Artifacts are versioned blobs (InMemory, GCS).

**Callbacks and plugins.**
- Per-agent callbacks: `before/after_agent`, `before/after_model`, `before/after_tool`.
- App-wide `BasePlugin` hooks add: `on_user_message`, `before/after_run`, `on_event`, `on_model_error`, `on_tool_error`, `on_agent_error`, `on_run_error`.
- Returning a non-`None` value short-circuits.
- Built-in plugins: logging, debug logging, `ReflectAndRetryToolPlugin`, `ContextFilterPlugin`, `GlobalInstructionPlugin`, `SaveFilesAsArtifactsPlugin`, `BigQueryAgentAnalyticsPlugin`, `MultimodalToolResultsPlugin`.

**Tools.**
- Types: `FunctionTool`, `LongRunningFunctionTool` (returns a pending result, and the invocation can pause), `AgentTool`, `McpToolset` (OAuth PKCE; MCP SDK 2.x since 2.9.0), `OpenAPIToolset`, Google built-ins (search, Vertex AI Search, code execution), `BashTool` (with `BashToolPolicy`), computer use, and `SkillToolset`.
- Tool confirmation provides human approval.
- `ToolContext` is now the same object as `Context` and `CallbackContext`. It exposes state, actions, artifacts, credentials, `run_node`.

**Execution environments.**
- Code executors: built-in Gemini, Container, GKE, Vertex AI Agent Engine sandbox, Cloud Run sandbox.
- An `@experimental` `BaseEnvironment` interface (`execute`, `read_file`, `write_file`) has Local, E2B and Daytona implementations.

**Evaluation.**
- `adk eval` runs eval sets.
- Metrics include `tool_trajectory_avg_score`, `response_match_score`, `final_response_match_v2`, `rubric_based_*`, `hallucinations_v1`, `safety_v1`, `multi_turn_*`, and a user simulator.
- A GEPA-based prompt optimizer lives in `optimization/`.

**Deployment and A2A.**
- `adk deploy cloud_run | agent_engine | gke | docker`, plus `adk web` and `adk api_server`.
- `to_a2a()` exposes an agent over A2A (a2a-sdk 1.0 support, #5056). `RemoteA2aAgent` consumes A2A peers, and persistent A2A task stores arrived in 1.34.

### 1.3 What ADK does well (worth stealing)

1. **Context as a compiled view.** Google's context-engineering post puts it this way: sessions, memory and artifacts are the *sources*; flows and processors are the *compiler passes*; the working context is the *compiled view* for one call. The processor chain in `base_llm_flow` really is built like that. This is the right mental model for our toolkit. Context should be derived from an event log, never mutated directly.
2. **An append-only event log with typed actions.** State changes travel as `state_delta` on events instead of being written directly. Replay, audit and resume all become possible. Rewind (`sessions/_rewind_utils.py`) builds on the same log.
3. **Scoped state namespaces.** The `app:` / `user:` / `temp:` prefixes are a cheap, readable way to express lifetime and sharing.
4. **Honest resumability contract.** `ResumabilityConfig`'s docstring says outright that resumption is "best-effort", tools "need to be idempotent because we only guarantee at-least-once", and in-memory state is lost. Our toolkit should make that contract a typed property of every tool.
5. **Compaction that does not break human-in-the-loop.** `EventsCompactionConfig` offers both a sliding window of invocations with overlap and a token-threshold trigger that keeps recent events. 1.34.0 added "Prevent compaction of events involved in Human-in-the-Loop interactions". That is a correctness invariant worth copying.
6. **Plugins cover the whole run.** They see user message, run start/end, event, model and tool errors. `on_model_error_callback` can return a substitute response, and 2.9.0 adds `FallbackModel` for failover.
7. **Several ways to compose agents.** `sub_agents` transfer control of the conversation. `AgentTool` is a call-and-return delegation. A2A handles remote peers. The 2.x graph engine is deterministic. Having transfer and call as separate, named primitives is useful.
8. **Evaluation is part of the framework.** Trajectory metrics, rubric judges, user simulation and a GEPA optimizer all live in the same repo and use the same event format.
9. **Environment abstraction.** `BaseEnvironment` with Local, E2B and Daytona implementations is the right shape for a sandbox port.

### 1.4 Deficiencies, with evidence

**A. Loop control and stuck detection**
- **#3940 "Tool Call has been called multiple times by ADK"** (opened 2025-12-17, *open*). An agent told to call a tool exactly once calls it repeatedly. In September 2026 a user reported the same looping after migrating to 2.0: "blocking my current production". There is no per-tool call budget and no idempotency key.
- **#5054** (2026-03-30, *open*). `output_schema=str` together with tools causes an infinite `call_llm → execute_tools` loop that "burns API credits silently". The related #3413 (v1.18, closed) was the same class of bug. The framework adds a `set_model_response` tool automatically and then relies on the model to call it. Nothing in the kernel guards that assumption.
- The only kernel-level guard is `max_llm_calls` (default 500). That is a crude wall that surfaces as an error, not a policy. 2.9.0's changelog entry "add transfer_reason to transfer_to_agent to prevent loops" shows that agents handing work back and forth was a real problem.
- `LoopAgent` ends only on `max_iterations` or a sub-agent's `escalate`, typically through the `exit_loop` tool, which the model must choose to call.

**B. Cancellation and steering**
- **#2425 "Add an API Endpoint to Cancel In-Progress Agent Tasks"** (2025-08-07, *open*). I checked `cli/api_server.py` at v2.9.0: it has no run-cancel route (only `/dev/apps/{app}/builder/cancel`). Closing SSE "only stops the client from receiving further updates; the agent continues to run on the server".
- 2.9.0 fixed "cancel the invocation when a sync run() generator is closed early". Cancellation only reaches in-process consumers.
- There is no way to inject a message into a running invocation. Mastra (signals) and LibreChat (steer/queued turns) both have one.

**C. Hook semantics**
- **#4910** (closed 2026-03-22) documented that "the first plugin returning a non-None value bypasses all subsequent plugins AND agent callbacks", so a governance or audit plugin can be skipped silently. It cited:
  - **#4837**: a `before_agent_callback` short-circuit skipped writing `output_key` (closed 2026-06-18).
  - **#4775**: hallucinated tool names caused unbalanced before/after tool callbacks that corrupted trace stacks (closed 2026-08-31 by "balance callback lifecycle for hallucinated tool calls" in 2.9.0).
- 2.9.0 also changed callback semantics ("end tool callback chains on the first non-None result"), which is a behaviour change inside a minor release.
- **#5503**: `adk eval` bypassed `App.plugins`, so observability plugins did not run during evals (closed 2026-04-27).
- **#6099** "Decision ledger: persist the authority, refusal, and approval behind each tool call" (*open*, 42 comments) shows demand for audit semantics that callbacks do not provide.

**D. Composition and abstraction rigidity**
- **#5872** (2026-05-27, closed 2026-07-31). `SequentialAgent` warns "Please use Workflow instead", but `Workflow` is not a `BaseAgent` and "cannot be used in `Agent.sub_agents`". The suggested workaround is a hand-written bridge class. Discussion **#5581** calls this "an all-or-nothing adoption".
- **#969** (2025-05-27 → 2025-10-28). Gemini built-in tools (search, code execution) could not be combined with function tools on one agent. The workaround was to wrap each one in its own `AgentTool`. The model API's limits leaked straight into the agent abstraction.
- **#147** (2025-04). Control went down into a sub-agent and never came back to the root. The early `flow: 'auto'` had been removed. The transfer model makes "who owns the conversation now" implicit, stored state.
- **#3716** (2025-11-26 → 2026-04-15). Human-in-the-loop inside a Sequential or Loop agent: the next sub-agent "never gets executed unless manually triggered".
- **#3470** (2025-11-10 → 2026-04-13). Nested `Sequential[Parallel[A,B], Reducer]`: reducers did not see branch outputs, because `_is_event_belongs_to_branch` filtered them out. Branch-based visibility is an implicit, fragile rule.
- **Agent Config YAML** (`BaseAgentConfig`) is now deprecated, yet 2.9.0 adds YAML loading for graphs. Declarative config has been reworked twice.

**E. State and persistence**
- **#1733** (2025-07-01 → 2026-03-02, 35 comments). "last_update_time … is earlier than the update_time in the storage_session … stale session". This hit concurrent writes to one session through `DatabaseSessionService`. It took eight months to close.
- **#3343** "Update database schema automatically" (2025-10-30, *open*) and **#4387** "RFC: Alembic Adoption" (2026-02-05, *open*). Versions 1.14 and 1.17 required manual `ALTER TABLE`; one of them did not document it.
- 2.9.0 breaking change: "A node that failed now runs again when the workflow resumes, where before it replayed as though it had completed". This flips resume semantics in a minor version, and the changelog tells users to "make node bodies idempotent".
- Also in 2.9.0: `InMemorySessionService` used to *silently discard* events appended to unknown sessions.

**F. Context and cost**
- **#752** "Add options to limit history content count" (2025-05 → 2025-10). Before compaction existed, every LLM call carried the full session history. Users subclassed `InMemorySessionService` to cut events. Compaction then shipped with early bugs: **#3487** (DB service crash with compaction on), **#4000** (the next query fails right after a compaction event), **#4282** ("Event loop is closed" during summarization). All are closed.
- Compaction is `@experimental`. The token trigger runs as a request processor before each call, and the summarizer is an extra LLM call you configure separately.

**G. Portability and lock-in**
- The evaluation metrics `response_evaluation_score`, `safety_v1`, `multi_turn_task_success_v1`, `multi_turn_trajectory_quality_v1` and `multi_turn_tool_use_quality_v1` all import `vertex_ai_eval_facade` (Vertex Gen AI Eval service).
- Long-term memory implementations are InMemory or Vertex (Memory Bank or RAG). An HN commenter (2026-09-11) wrote: "Vendor neutral memory & context management is a challenge as default long-term memory uses vertext AI (gemini) in ADK."
- Non-Gemini models go through LiteLLM or a native Anthropic adapter, with a long tail of translation bugs: #4249 (user message injected, breaking OpenAI/Azure tool calls), #5358 and #5074 (Anthropic tool_result/tool_use IDs lost on resume, fixed in 1.34), #5712 (Gemini thinking blocks dropped via LiteLLM).
- **Language parity lags.** adk-java has open issues to port plugins that already exist in Python (#1390 ReflectAndRetry, #1411 SaveFilesAsArtifacts, #1431 DebugLogging), and Java has no 2.0 workflow engine.

**H. Operational**
- **#2433**: ADK import overhead of 8–20 s made Cloud Run cold starts "unusable" (2025-08-08, closed 2026-08-18 after a series of lazy-import changes).
- **#2615**: `McpToolset` hangs against a streamable-HTTP MCP server on Cloud Run (2025-08-19, *open*).
- A practitioner post from 2026-04-23 called ADK 2.0 alpha "a proper alpha" with breaking changes from 1.x, and noted that "memory across sessions is still your problem".

**I. Sandboxing defaults**
- `BashToolPolicy.allowed_command_prefixes` defaults to `("*",)`, meaning all commands are allowed. Resource limits are opt-in.
- The sandboxed executors (GKE, Agent Engine sandbox, Cloud Run sandbox) are strong but GCP-specific. The portable `BaseEnvironment` is experimental.

### 1.5 Lessons from ADK

- Copy the **event log + actions + compiled-context** architecture. Avoid three things:
  - making the loop's end depend on `is_final_response()` heuristics
  - a single `max_llm_calls` cap as the only policy
  - short-circuit-by-return callbacks with no tier that always runs
- One node interface must be usable in both directions: agent-in-workflow *and* workflow-in-agent. Do not deprecate a composable primitive before its replacement composes the same way.
- Every tool needs declared replay semantics: idempotent, at-least-once, or requires a compensating action. Resume semantics are part of the contract, not a changelog footnote.
- Persistence schemas need versioned automatic migrations from day one.
- Provider-specific capabilities (built-in search, evaluation services, memory banks) belong in adapters behind neutral interfaces, never in core metrics or memory.

---

## 2. Mastra (TypeScript)

### 2.1 Snapshot

| | |
|---|---|
| Repo | `mastra-ai/mastra` (28k stars, 614 open issues), monorepo with ~160 `@mastra/*` packages (stores, deployers, observability exporters, voice, auth, workspaces, server adapters, etc.) |
| Versions | `@mastra/core` 1.0.0 released 2026-01-20; 1.67.0-alpha.3 on 2026-09-14 |
| Model layer | Vercel AI SDK. Core depends on `@ai-sdk/provider` v5, v6 and v7 at the same time, plus a model router with `provider/model` strings and a gateway |
| Positioning | TypeScript agents, workflows, memory, evals and observability, plus a "harness" layer and Mastra Code / Mastra Factory as reference coding agents |

### 2.2 Architecture and core abstractions

**Agent** (`packages/core/src/agent/agent.ts`, 10,144 lines).

```ts
import { Agent } from '@mastra/core/agent'
import { createTool } from '@mastra/core/tools'
import { Memory } from '@mastra/memory'

const weatherTool = createTool({
  id: 'weather-tool', description: 'Fetches weather',
  inputSchema: z.object({ location: z.string() }),
  outputSchema: z.object({ temperatureCelsius: z.number() }),
  execute: async ({ location }, { abortSignal }) => { /* ... */ },
})

const agent = new Agent({
  id: 'support', instructions: 'Help users.', model: 'openai/gpt-5',
  tools: { weatherTool },
  agents: { researchAgent },            // supervisor/subagent delegation
  memory: new Memory({ options: { lastMessages: 20,
    workingMemory: { enabled: true, scope: 'resource' },
    semanticRecall: true, observationalMemory: true } }),
  inputProcessors: [new PromptInjectionDetector(...)],
  outputProcessors: [new PIIDetector(...)],
  hooks: { beforeToolCall: ({ toolName }) =>
            toolName === 'deleteRecord' ? { proceed: false, output: { blocked: true } } : undefined },
})

await agent.stream('...', {
  maxSteps: 10, stopWhen: stepCountIs(7),
  prepareStep, onIterationComplete, isTaskComplete: { scorers: [...] },
  requireToolApproval: true, toolCallConcurrency: 4, structuredOutput: { schema },
})
```

The options reference for `generate()` lists more than 60 options, including `maxSteps`, `stopWhen`, `onIterationComplete`, `isTaskComplete`, `delegation`, `scorers`, `prepareStep`, `requireToolApproval`, `autoResumeSuspendedTools`, `toolCallConcurrency`, `structuredOutput`, the processor arrays, `savePerStep`, `tracingOptions` and `versions`.

**The loop is itself a workflow.**
- The agent loop runs as the internal workflows `AGENTIC_LOOP` → `AGENTIC_EXECUTION` (`loop/workflows/agentic-loop`, `agentic-execution/*`).
- Its steps: `llm-execution-step.ts` (2,624 lines), tool-call step, `is-task-complete-step`, `goal-step`, `background-task-check-step`.
- Continuation is computed in `llm-execution-step.ts`:

```ts
const TERMINAL_FINISH_REASONS = ['stop', 'error', 'length', 'content-filter'];
...
const hasPendingToolCalls = toolCalls && toolCalls.some(tc => !tc.providerExecuted) &&
  finishReason !== 'error' && finishReason !== 'length' && finishReason !== 'content-filter';
const shouldContinue = shouldRetry ||
  (!tripwireTriggered && (hasPendingToolCalls || !TERMINAL_FINISH_REASONS.includes(finishReason)));
```

**Processors.** The `Processor` interface defines these stages:
- `processInput`: once per request; "resuming from a durable snapshot may skip it"
- `processInputStep`: per model step
- `processLLMRequest`
- `processOutputStream`: per chunk
- `processLLMResponse`
- `processOutputStep`
- `processToolResult`
- `processAPIError`
- `processOutputResult`

Tools add `onInputStart/Delta/Available/onOutput`. Processors can `abort()` (a "tripwire") or request a retry, capped by `maxProcessorRetries`. Built-ins include moderation, PII, prompt-injection detection, token limiter, tool-call filter, tool search, skill search, system-prompt scrubber, response cache, stream-error retry and token cost control. Memory is implemented as processors that are added automatically: history, semantic recall, working memory, observational memory.

**Memory.**
- Threads and resources, with `lastMessages`.
- **Working memory**: a Markdown template or schema the agent updates through a tool, scoped to thread or resource.
- **Semantic recall**: vector search over past messages.
- **Observational Memory (OM)**: background Observer and Reflector agents compress raw history into an observation log that *replaces* old messages.
- Delegation automatically gives each subagent a new `threadId` and a `resourceId` of the form `{parent}-{agentName}`.

**Workflows.**
- `createStep({ inputSchema, outputSchema, execute })` and `createWorkflow().then().parallel().branch().dowhile().foreach().commit()`.
- Supports `suspend()`/`resume()` with schemas, snapshots, time-travel, and nested workflows.
- Execution engines: default, evented, and Inngest.

**Harness layer (mostly beta).**
- `AgentController` (renamed from `Harness`, which is now a deprecated re-export) hosts `Session`s. Each has modes (plan → build), per-mode models, permission policies by tool category (`allow/ask/deny`), approvals, suspensions (`ask_user`, `submit_plan`), subagents (forked or constrained) and channels (Slack).
- **Durable agents** (`createDurableAgent`, `createEventedAgent`, `createInngestAgent`) run the loop inside a workflow with PubSub streaming and reconnect support.
- **Goals**: `goal: { judge, maxRuns }` plus `setObjective()`. An LLM judge scores the agent's output on every iteration.
- **Signals**: `sendMessage` / `queueMessage` / `sendSignal` / `sendStateSignal` into a thread, so input can arrive while the agent is running.
- **Background tasks** and **schedules**.
- **Workspaces and sandboxes**: `LocalSandbox`, remote and container sandboxes, filesystems, LSP, search, computer use.
- `createCodingAgent()` bundles these into a coding agent.

**Evals.** `createScorer({ preprocess, analyze, generateScore, generateReason })`; each step is a function or an LLM "prompt object". Also built-in scorers, datasets, experiments, gates/verdicts, Vitest integration, and multi-turn evals.

**Observability, server and MCP.**
- Tracing with exporters (Langfuse, Braintrust, Datadog, OTel bridge) and Studio.
- A Hono-based server with adapters and deployers (Vercel, Netlify, Cloudflare); Mastra Platform.
- `MCPClient` / `MCPServer`, A2A, ACP.

### 2.3 What Mastra does well (worth stealing)

1. **A detailed, named set of processor stages.** Input, per-step input, LLM request, per-chunk output stream, LLM response, output step, tool result, API error, final result. That is a more precise middleware model than ADK's before/after callbacks. The tripwire abort and retry-request semantics are useful additions.
2. **Tool hooks that are uniform across tool sources.** `beforeToolCall` and `afterToolCall` wrap assigned tools, memory tools, toolsets, client tools and workspace tools alike. `{ proceed: false, output }` short-circuits a call.
3. **`stopWhen` / `onIterationComplete` / `isTaskComplete` / goals.** The loop's termination becomes something users can program, including judge-gated completion with feedback injected into the next iteration. Goals keep the objective in thread state and project it into context as `<current-objective>`.
4. **Signals: steering and queueing as primitives.** `sendMessage` delivers into the running loop, `queueMessage` waits for the next turn, and state or notification signals form separate lanes. This is the right model for interactive long-running agents.
5. **Memory with three tiers and clear scoping.** Working memory, semantic recall and OM, each scoped to thread or resource, with explicit, documented rules for isolating subagent memory.
6. **Honest code comments about loop pathologies.** `llm-execution-step.ts` documents each non-terminating case with issue links (#13012, #15717, #21897). That is a ready-made checklist of edge cases for our kernel's tests.
7. **Test infrastructure.** There is an internal `_llm-recorder` package, and issue reproductions run "fully offline (scripted models, `InMemoryStore`)". Recording and replaying LLM traffic is essential for testing a harness deterministically.
8. **Mode, model and permission separation in `AgentController`.** Plan and build modes share one thread. Permissions are keyed by tool category. Session grants are explicitly *not* durable.

### 2.4 Deficiencies, with evidence

**A. Loop control and runaway costs**
- The continuation rule is "keep going unless the finish reason is in a deny-list, or tool calls are pending". Each new provider behaviour has produced an infinite-loop bug:
  - **#13012**: `structuredOutput` + `generate()` caused runaway token generation (2026-02 → 03).
  - **#15717**: the loop continued after `finishReason='length'` when tool calls were pending (2026-04).
  - **#21897**: a zero-output stream end with `'other'` "re-issues the identical request until maxSteps (1000 by default in controller sessions)" (2026-08-20 → 25).
  - The code comment on `content-filter` says retries against a model refusal "would hang indefinitely".
- **#9387** (2025-10-28 → 12-08): `agent.network` ignored `maxSteps` and `maxRetries` — "infinite looping (stopped by killing server) … super costly".
- **#6827** (2025-08): intermittent identical, *mutating* tool calls repeated until the default `maxSteps` of 5. Nothing detects repetition; I found no stuck or loop detector in `packages/core/src`.
- In `agentic-loop/index.ts`, a throwing `onIterationComplete` is caught with `// Log error but don't fail the iteration`. A policy hook that fails therefore fails *open*.

**B. Context and token blow-ups**
- **#11805** (2026-01-12 → 03-11): "Exponential Token Usage Growth in Multi-Step Agent Workflows". A 10-step workflow used 199K tokens instead of ~35K (5.7×), with an estimated annual overage of $310K.
- **#14115** "Add token-based context window limiter" (2026-03-10, *open*). The default `lastMessages: n` counts messages, not tokens, so a thread can overflow and become permanently unusable.
- **#23231** (2026-09, closed): `useStateSignals` split an assistant turn into several rows, so `lastMessages` evicted the previous turn's tool results. Counting context in messages is a leaky proxy.
- **#23003** (2026-09, closed): Bedrock prompt caching was silently skipped for every Opus 5 model ID, because a hard-coded model table was missing them (a regression of #19672).

**C. Observational Memory: a design worth studying, with sharp operational edges**
- **#15677** (2026-04-23, *open*): `processInputStep` reads *all* thread messages and re-counts tokens on *every* loop step, adding 2–4 s per step even far below its thresholds.
- **#21849** (2026-08-19, *open*): when the synchronous observer fails, the user's turn blocks for ~247 s of retries that cannot be configured (`RETRY_CONFIG` is `@internal`, 8 retries) and then aborts. The async path degrades quietly, so the two paths behave differently on failure.
- **#14110** (closed 2026-03): an infinite reflection loop when observations could not be compressed below the threshold.
- **#21907** (2026-08-20 → 09-11): OM moves observed history into system messages and removes the raw messages. Subagent forwarding only passes model messages, so "the deeper a supervisor conversation gets — i.e. exactly when OM activates — the less context its sub-agents receive, with no signal that anything was lost". OM's continuation hint also leaked to the subagent disguised as a *user* message. Each delegation also paid for a new OM cycle on a throwaway thread.
- **#22062** (closed 2026-08): OM tracing spans were never ended, leaking memory through the Datadog bridge.

**D. Durability, suspend/resume and recovery**
- **#17284** (2026-05-29 → 09-04): workflow snapshot rows grew to 45–91 MB for one conversation with 20+ human-in-the-loop suspensions. The same ~7.7 MB AI-SDK result object was stored 8 times across pipeline stages. Each resume took 3–99 s and spiked Postgres CPU to 100%. The reporter noted that the docs say to keep snapshots small, "but the harness dumps the entire messageList into the snapshot".
- **#22209** (2026-08-24 → 25): `EventedAgent` never deleted a finished run's snapshots, so `recoverActiveRuns()` would *run completed work again*. That is a side-effect hazard.
- **#22636** (2026-08-30, *open*): `EventedAgent.recover()` crashes after a restart. It passed on 1.61.0 and fails on 1.62.0 through 1.63.3 — a durability regression in a minor release.
- **#22532** (2026-08-28, *open*): "cannot abort suspend run". `abortThread` only looks at *active* runs, so a suspended tool call stays in state `'call'` for ever.
- **#15734** (2026-04-24, *open*): a workflow owned by a specialist subagent restarts from step 1 on resume, because the subagent "gets a brand new thread id every time the supervisor re-enters the delegation".
- **#20429** (closed 2026-08): two concurrent `resumeStream` calls leave one stream open for ever. A double-clicked approval is enough to trigger it.
- A documentation footgun: "`suspend()` doesn't throw … Code after `await suspend(...)` still runs before the tool pauses."

**E. Multi-agent churn and instability**
- Multi-agent support went through four stages: legacy `AgentNetwork` → vNext `NewAgentNetwork` → `.network()` → deprecated in favour of supervisor agents. The migration guides `agentnetwork.mdx`, `vnext-to-standard-apis.mdx` and `network-to-supervisor.mdx` all exist.
- **#10092** "Unpredictable behavior from the network agent" (149 comments, closed 2025-11).
- **#9024** "Duplicate Assistant Messages with agent.network() + Memory" (50 comments).
- **#8732** routing-agent step failures.
- **#6955** network failing differently depending on the provider.

**F. API stability, surface area and supply chain**
- 1.0.0 shipped 2026-01-20. By September the version was 1.67. Goals (1.42), durable agents (1.45), signals (1.39) and `AgentController` all carry a "Breaking changes may occur without a major version bump" banner. `Harness` was renamed to `AgentController`.
- Core depends on three major versions of `@ai-sdk/provider` and `provider-utils` at once. The "AI SDK v5 Support mega issue" #5470 had 73 comments. Upstream churn is paid for inside Mastra.
- The central classes are god objects: `agent.ts` (10,144 lines), `mastra/index.ts` (7,179), `workflows/workflow.ts` (5,268), `agent-controller/session.ts` (4,111), `agent/durable/durable-agent.ts` (3,628).
- **Supply chain.** On 2026-06-17, a hijacked dormant contributor account was used to republish **144** `@mastra/*` packages with a typosquatted dependency (`easy-day-js`) whose postinstall step installed a credential stealer (Harness.io write-up). A large package surface means a large attack surface.
- **Portability.** **#14503** (2026-03-19, *open*): from 1.11 onward core pulls in AJV v8, whose `new Function()` is blocked in Cloudflare Workers, which breaks tool input validation on a documented deploy target.

**G. Observability gaps**
- **#20818** (closed 2026-08): `excludeSpanTypes` orphaned descendant spans — "tool calls never reach exporters".
- **#20771 / #21080** (closed 2026-08): trace continuity was lost across workflow suspend/resume.
- **#16261** (closed 2026-05): Langfuse Anthropic generations reported `tokens=0`.
- **#13381** (closed): cache-write tokens reported the last step only.
- **#18481** (closed 2026-06-25): the MCP client ignored `isError` on `CallToolResult`, so failed MCP calls were "recorded and traced as successes".

**H. Sandboxing defaults**
- The docs warn: "`LocalSandbox` runs commands on the application host by default and isn't isolated or secure."
- "A static sandbox is shared across every request and memory thread that uses the agent". Isolation per user or thread requires writing a resolver.

### 2.5 Lessons from Mastra

- **Copy:** the processor stage taxonomy, uniform tool hooks, signals (steer vs queue), programmable stop conditions with judge feedback, and recorded-LLM testing.
- **Avoid:**
  - A loop whose continuation is a boolean expression over finish reasons. Use an explicit state machine with a closed set of transitions, where "unknown" is terminal by default.
  - Hooks that fail open by default.
  - Snapshotting the whole message list at every stage. Keep an event log with content-addressed blobs and have snapshots reference them.
  - Memory processors that block the hot loop with no failure policy.
  - Beta harness features shipped inside a "stable" semver package.
- **Delegation needs a stable child execution identity** that survives resume. Features that restructure context (like OM) must tell every consumer of the context (subagent forwarding, filters, evals) what they changed, or they break those consumers silently.
- **Keep the model-adapter layer thin, owned by us, and on one version.** Do not vendor several majors of an upstream SDK.

---

## 3. LibreChat (agents, MCP, tools and artifacts in a multi-user app)

### 3.1 Snapshot

| | |
|---|---|
| Repos | `danny-avila/LibreChat` (43.4k stars, 726 open issues; most bug reports land in Discussions), `danny-avila/agents` (`@librechat/agents` 3.8.6), `ClickHouse/code-interpreter` (open-sourced 2026-06-11) |
| Version | v0.8.8-rc3 (September 2026) |
| Stack | Express API (`api/`), TypeScript `packages/api`, `data-provider`, `data-schemas` (MongoDB), React client, Redis (resumable streams, multi-replica), MeiliSearch, a separate RAG API, a separate Code API |
| Agent runtime | `@librechat/agents` on LangChain and LangGraph (`StandardGraph`, `MultiAgentGraph`), running inside the API process |

### 3.2 Architecture and core abstractions

**Agents are data, not code.** Users or admins create agents in the Agent Builder UI or the Agent Management API (OIDC machine clients). An agent's definition includes:
- provider, model, instructions, tools, and capabilities (`execute_code`, `file_search`, `web_search`, `artifacts`, `subagents`, `actions`, `context`, `skills`, `memory`, `deferred_tools`, `chain`, and the opt-in `programmatic_tools`, `run_in_background`, `tool_intents`, `stateful_code_sessions`)
- `recursion_limit` ("Max Agent Steps")
- handoff edges, and agent chains ("mixture of agents", up to 10)
- subagents (default 10, hard cap 50)

Sharing uses ACLs with Viewer, Editor and Owner roles.

**Deployment config** is `librechat.yaml`:

```yaml
endpoints:
  agents:
    recursionLimit: 50
    maxRecursionLimit: 100
    maxToolCallArgBytes: 65536        # abort runaway streamed tool args
    maxDeltaEventsPerTurn: 100000     # defense against looping provider streams
    capabilities: ["deferred_tools","execute_code","file_search","web_search","artifacts",
                   "subagents","actions","context","skills","memory","tools","chain"]
    toolApproval:
      enabled: true
      mode: default
      allow: ["mcp:trusted-server:read_*"]
      deny:  ["mcp:*:delete_*"]       # deny always wins
      ask:   ["mcp:*:*"]
    checkpointer: { type: mongo, ttl: 86400 }
mcpServers:
  private-openid:
    type: streamable-http
    url: https://mcp.example.com/mcp
    headers: { Authorization: "Bearer {{LIBRECHAT_OPENID_ACCESS_TOKEN}}" }
memory:
  validKeys: ["preferences","work_info"]
  tokenLimit: 10000
  agent: { enabled: true, provider: openai, model: gpt-4o-mini }
summarization:
  enabled: true
  retainRecent: { turns: 2, tokens: 2000 }
```

**The SDK** (`@librechat/agents`):

```ts
const run = await Run.create({
  runId, graphConfig: { type: 'standard', instructions: '...',
    llmConfig: { provider: Providers.ANTHROPIC, model: 'claude-sonnet-4-6' } },
  returnContent: true,
});
await run.processStream({ messages: [new HumanMessage('Hello')] },
  { runId, streamMode: 'values', version: 'v2', recursionLimit: 50 });
```

- `run.ts` is 3,419 lines and `graphs/Graph.ts` is 6,142.
- The SDK has a `HookRegistry` with these events: `RunStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `PreemptBoundary`, `PermissionDenied`, `SubagentStart`, `SubagentStop`, `Stop`, `StopFinalize`, `StopFailure`, `PreCompact`, `PostCompact`.
- Tool decisions fold as `deny > ask > allow`. Stop decisions return `continue | block`, where "any `block` wins", which runs another turn.

**Host orchestration.**
- `api/server/controllers/agents/client.js` (6,168 lines) runs the main agent and, if memory is enabled, a *separate* memory agent in parallel (`runMemory`, awaited with a 3 s timeout).
- `services/Endpoints/agents/initialize.js` resolves tools, subagents and capabilities for chat.
- `controllers/agents/openai.js` serves the OpenAI-compatible API and the Responses API.

**MCP.**
- `MCPManager`, `UserConnectionManager` and `ConnectionsRepository` manage app-level and per-user connections.
- Supports OAuth, on-behalf-of, OpenID pass-through bearer, `customUserVars`, runtime placeholders from the request body, and `tools/list_changed`.
- MCP servers can be created and shared by users.
- Deferred tools (`tool_search`, BM25) keep large MCP catalogues out of the context.
- "Programmatic tool calling" lets sandbox code call MCP tools.

**Tools.**
- Built-in plugins, **Actions** (OpenAPI with a domain allow-list), MCP, web search (search + scrape + rerank), file search (RAG API), file context, OCR, and the Code Interpreter (the external Code API, now open source).
- There are also experimental "attached code environments", where an outbound `librechat-code` worker on a user's machine exposes SRT, WSL2 or Docker/NsJail sandboxes.

**Artifacts** are produced by prompting: the system prompt asks the model to emit `:::artifact{identifier type title}` blocks (`api/app/clients/prompts/artifacts.js`), which the client renders in Sandpack.

**Context management** (SDK `docs/summarization-behavior.md`):
- **Observation masking** starts at 80% context pressure: tool results the model has already consumed become head+tail stubs.
- A **calibration ratio** corrects local tiktoken counts using provider-reported `input_tokens`, and is persisted across runs.
- A **fading tier** keeps truncation byte-identical within a tier so Anthropic's prefix cache stays valid.
- LLM **summarization** with retained recent turns.
- When all of that fails, **emergency truncation**.
- `docs/context-overflow-signatures.md` catalogues how each provider really reports overflow: OpenAI as a 429, Bedrock inside an HTTP 200, Vertex as a bodiless 400.

**Durability and long-running work.**
- Resumable streams over Redis; a MongoDB LangGraph checkpointer for runs paused on approval or Ask User.
- Subagent threads, background tool calls with completion "wakeups", scheduled runs with admission control, steering and queued turns, and event-bound "actors".
- `CONTEXT.md` defines these terms in a glossary.

### 3.3 What LibreChat does well (worth stealing)

1. **Context management built from real provider behaviour.** Masking consumed observations, calibrating token counts against provider reports, cache-stable truncation tiers, and a probe-verified catalogue of overflow signatures are all better engineered than anything comparable in ADK or Mastra. Each deserves to be a component in our toolkit.
2. **A Claude-Code-style hook event model inside a library.** It includes `Stop` / `StopFinalize` with "any block wins" continuation, `PreCompact` / `PostCompact`, and `PermissionDenied`. This is the most complete lifecycle vocabulary of the three.
3. **A declarative tool-permission language.** Pattern rules (`mcp:server:tool_glob`) for allow, ask and deny, deny-wins precedence, and persisted approvals with a TTL. This is simple, auditable and friendly to operators.
4. **Defence-in-depth stream guards.** `maxToolCallArgBytes` (with per-tool overrides) and `maxDeltaEventsPerTurn` catch runaway malformed generations *before* they become a loop.
5. **Multi-tenant MCP handled properly.** Per-user connections, OAuth and OBO flows, credential placeholders, and deferred tool loading for big catalogues. Most frameworks ignore identity when calling tools; LibreChat has worked through it.
6. **Precise lifecycle vocabulary.** `CONTEXT.md` defines run envelope, execution host, enrollment, fencing, admission and settlement. The glossary is heavy, but it shows the durable-execution invariants a production harness actually needs: fencing tokens, compare-and-swap checkpoint heads, receipts, and reconciliation journals.
7. **Pluggable runtime environments.** "Attached code environment" separates who authorises a workspace (LibreChat), who dispatches work to it (the Code API) and who enforces the sandbox (the worker), with native SRT, WSL2 and Docker/NsJail behind one interface.

### 3.4 Deficiencies, with evidence

**A. The harness only exists inside the app, and parity breaks across entry points**
- **#12476** (2026-03-31 → 04-02): the OpenAI-compatible Agents API ignored `recursionLimit`, "all programmatic calls capped at 25 steps (~8 tool calls)", because only the UI path passed it through.
- **#14249** (2026-07-14, *open*): agents called via the Responses or chat-completions APIs "cannot use their configured subagents". Subagent resolution lives only in the chat initialization path.
- Both follow from the same design: behaviour is assembled in per-entry-point controllers (`client.js`, `openai.js`, `initialize.js`) instead of in one execution plan. `CONTEXT.md` now describes an "Agent turn execution plan" and a "protocol-neutral execution host" as the fix.
- `@librechat/agents` can be installed on its own, but durable features such as checkpoints, scheduled runs, background wakeups and event actors depend on LibreChat's MongoDB and Redis job stores.

**B. Loop control built on LangGraph recursion semantics**
- Steps are counted as LangGraph supersteps (`DEFAULT_RECURSION_LIMIT = 50` in the SDK; the product docs say "default maximum: 25 steps"). One tool round costs more than one superstep, which surprises users ("25 steps (~8 tool calls)" in #12476). `run.ts` must reserve extra supersteps for preemption, or a tool-heavy run hits `GraphRecursionError`, which "wipes … exactly the partial content the seal existed to preserve" (code comment).
- **#14371** (2026-07-21 → 08-01): the eager tool-execution guard ("Tool call changed after eager execution started") looked like a tool failure to the model. The model retried, tripped the guard again, and looped "to the recursion limit … after a long wall-clock time". A safety guard became a loop.
- **#14181**: "SubAgent Error: Recursion limit of 75 reached without hitting a stop condition."
- **#15294** (closed 2026-08): the recursion limit was hit *during summarization* with empty content.
- None of these is repetition-aware.

**C. Silent degradation in context management**
- **Discussion #15218** (2026-08-25): after `Empty context, entering emergency truncation`, "the run does not fail visibly … the agent started issuing completely unrelated searches, including weather queries for Cabo San Lucas". The community answer: truncation is "not aborted on purpose", there is "no yaml switch" to fail hard, and the UI does not show it.
- **#14980** (2026-08-18 → 20): models missing from the token table fell back silently to a `'claude-'` stub. That turned off prompt caching (no `cache_control` sent) and assumed a 100k context window for a 1M model, while the Agent Builder still showed "Use Prompt Caching: on". The reporter's point: the fix added the model, "but not the *class*" of bug.
- **#14951** (closed 2026-08): the token counter charged 4 tokens per character past 200k characters, making large File Context agents fail with `empty_messages`.
- **Discussion #12209** (2026-03-13): every short message cost about 200k "Cache Write (5m)" input tokens. Setting max context to 4096 made the agent unusable. A commenter found the 1M-context Bedrock variant enabled by default.

**D. Cancellation and resource leaks**
- **Discussion #15515** (2026-09-02): Stop marked the job aborted, but the MCP `tools/call` kept running on the server. The maintainer confirmed the MCP layer supports cancellation, but "the signal was simply never handed to it".
- **Discussion #13338**: an agent generation was lost when the user switched chats during the LLM call.
- **Discussion #14104**: an agents chat hung indefinitely "with no response and zero server-side logs".

**E. Multi-agent handoff gaps**
- **#10569** (2025-11-18 → 2026-01-01): after a handoff, file resources were dropped silently and the destination agent lost file search access.
- **#14341** (2026-07-20, *open*): an agent chain or handoff passed raw image content to text-only models and crashed.
- **#9545** (*open*): intermediate outputs cannot be hidden in agent chains.
- **#14795** (2026-08-13, *open*): no deterministic workflow builder. Multi-agent control is "primarily agent-driven", with no branching, variables or typed step I/O.

**F. Memory design**
- **#10809** (2025-12-04, *open*): memory adds a second model call on every message, because a separate memory agent runs in parallel with the main agent. I confirmed that `runMemory` is still called in `client.js` at rc3.
- **#15217** (closed 2026-08): `tokenLimit` double-counted a key being rewritten, "permanently locking users out of updating their largest memory".
- Memory is a key-value store of user facts (`validKeys`). There is no episodic or semantic recall of past sessions beyond RAG over files. **Discussion #12883** asks to reuse context from previous conversations.

**G. Security and permission model**
- **Discussion #14219** (2026-07-10): sharing an agent gives recipients the ability to call MCP tools on servers never shared with them, including GitHub *write* tools. The maintainer answered "expected behavior, not a bug": access via an agent is `consumeOnly`, and admins should keep write tools out of widely shared agents. Delegated authority is transitive by design.
- **#13824** (2026-06-17, *open*): a request for a non-spoofable **agent runtime identity**, so downstream MCP servers can tell "Alice directly" from "Agent X acting for Alice from a schedule", along with policy and audit trails.
- **Discussion #14634** "Tainted Tools": a proposal that using one tool blocks others for the rest of the conversation, to contain prompt injection. It does not exist yet.
- Artifacts are HTML/React that the model generates and the client runs (Sandpack). Isolation depends on the renderer's sandbox.

**H. Lock-in to LangChain and one tracing vendor**
- **Discussion #15740** (2026-09-08): turning on LangSmith with the standard `LANGCHAIN_TRACING_V2=true` makes *every* agent run fail at its first graph step (`onChainEnd: Run ID … not found in run map`). The maintainer: "Langsmith is not a first-class agent tracing solution for LibreChat". Langfuse is the only first-class option.
- Provider support depends on pinned `@langchain/*` packages (for example `@langchain/anthropic` 1.5.2, `@langchain/core` 1.2.8). Provider quirks get fixed in LibreChat's SDK or wait for upstream releases (#13131, "LangGraph Pregel aborts mid-stream on custom endpoint", closed 2026-05-14).

**I. Complexity and operations**
- The configuration surface is huge: `librechat.yaml` covers endpoints, capabilities, schedules, attached environments, file sharing, tool approval, checkpointer, management API, retention, tracing and more.
- The `CONTEXT.md` glossary entries for "Event actor invocation fork" and "Agent queued turn" each run to hundreds of words of distributed-systems invariants. That is a sign that durable semantics were added on top of a request/response chat server rather than designed in.
- `UPGRADING.md` requires manual MongoDB index migrations with every API replica stopped (#15759).

### 3.5 Lessons from LibreChat

- **Copy the context pipeline** (masking consumed observations, calibration, cache-stable tiers, overflow signatures), the **hook vocabulary**, the **pattern-based permission rules**, and the **stream guards**.
- **Resolve capabilities once, into an immutable execution plan** that every entry point shares: UI, OpenAI-compatible API, Responses API, schedules, events.
- **Degradation must be visible and configurable** (fail, warn or continue). Emergency truncation, unknown-model fallbacks and memory timeouts must each emit typed events and support a fail-closed mode.
- **Cancellation must be a single token threaded to every I/O edge**: model streams, MCP requests, sandbox processes, subagents.
- **Delegated authority should not be transitive by default.** Tool calls should carry an agent runtime identity (agent ID, trigger type, acting principal, approval evidence).
- **Keep the harness a library first.** Durable features should sit behind storage and queue ports, so they are not locked to one app's MongoDB and Redis.

---

## 4. Cross-framework comparison

| Dimension | Google ADK (Py 2.9) | Mastra (core 1.67) | LibreChat (0.8.8 + agents 3.8.6) |
|---|---|---|---|
| **Loop control** | `while True` until `is_final_response()`; `max_llm_calls` (default 500, env override); `LoopAgent.max_iterations` + `escalate`/`exit_loop`; 2.x graph routes and retries | `maxSteps` (5 on a plain agent; 1000 in controller sessions), `stopWhen`, `prepareStep`, `onIterationComplete` (can continue/stop and inject feedback), `isTaskComplete` scorers, goals with a judge and `maxRuns`; continuation computed from a finish-reason deny-list | LangGraph `recursionLimit` (SDK 50; docs 25 "steps"); per-agent Max Agent Steps; `Stop` hooks can block stopping; stream guards (`maxToolCallArgBytes`, `maxDeltaEventsPerTurn`); preemption and steering |
| **Stuck / loop detection** | None beyond the cap; `transfer_reason` added against handoff loops; `ReflectAndRetryToolPlugin` handles tool *failures* only | None beyond the cap; judges can stop "done", not "stuck" | None beyond the cap; arg-size and delta guards catch malformed streams only |
| **Hooks** | Agent callbacks + app plugins (≈15 hooks); first non-None short-circuits; no tier that always runs; lifecycle balance fixed in 2.9 | Processor stages (≈9 stages + tool input/output hooks), tripwire abort and retry; `beforeToolCall`/`afterToolCall`; iteration hook errors swallowed | SDK `HookRegistry` with 15 events (Pre/PostToolUse, Stop*, Pre/PostCompact, Subagent*); deny>ask>allow folding; operators reach it via experimental agent plugins |
| **Memory** | Session state with `app:/user:/temp:` scopes; MemoryService (InMemory, Vertex Memory Bank, Vertex RAG); load/preload memory tools | Threads/resources; working memory (Markdown or schema); semantic recall; Observational Memory (observer/reflector); explicit subagent memory scoping | Key-value user memories via a separate memory agent (2 model calls per message); file RAG; no cross-conversation recall |
| **Context management** | Processor chain "compiles" context; compaction by invocation window or token threshold (experimental); context caching config; `include_contents`; branch filtering | `lastMessages` count, TokenLimiter processor, OM replaces old history; token-based history limit still an open request (#14115) | Observation masking at 80%, provider-calibrated counts, cache-stable fading tiers, LLM summarization, emergency truncation (silent); overflow signature catalogue |
| **Sandboxing** | Container, GKE, Agent Engine and Cloud Run sandboxes; experimental `BaseEnvironment` (Local/E2B/Daytona); `BashToolPolicy` allows `*` by default | `Workspace` + `LocalSandbox` (not isolated by default; static sandbox shared across threads) or remote/container sandboxes; filesystem, LSP, computer use | External Code API (open-source code-interpreter); experimental attached workspaces (SRT/WSL2/Docker-NsJail) with ask/allow/deny per category |
| **Autonomy / long-running** | Resumability (experimental, at-least-once); long-running tools pause invocation; no cancel API (#2425); no mid-run injection | Durable/evented/Inngest agents, goals, signals, schedules, background tasks (mostly beta); recovery and abort bugs (#22636, #22532) | Resumable streams (Redis), Mongo checkpointer for approvals, subagent threads, background tools with wakeups, schedules, steering/queued turns, event actors; tightly coupled to app infra |
| **Multi-agent** | `sub_agents` transfer, `AgentTool`, Parallel/Sequential/Loop (deprecated), Workflow graph (not usable as sub-agent, #5872), A2A client and server | Supervisor/subagents (network deprecated after 3 iterations), forked subagents in controller, workflows as tools; resume identity bug (#15734) | Handoff edges, agent chain (MoA ≤10), subagents with isolated context and durable child threads; gaps by entry point (#14249) and handoff resource loss (#10569) |
| **Evals** | Built in: trajectory, response match, rubric judges, hallucination, safety, multi-turn, user simulator, GEPA optimizer; several metrics need Vertex AI | Scorers (4-step pipeline), built-ins, datasets, experiments, gates, Vitest/CI integration, live sampling on agents | None as a framework feature; thumbs feedback plus Langfuse traces |
| **Observability** | OTel tracing, Cloud Trace/Logging exporters, BigQuery analytics plugin; plugin bypass in eval (#5503, fixed) | Tracing with many exporters and Studio; span orphaning, continuity and token accounting bugs (#20818, #21080, #16261) | Langfuse first-class (trace viewer in UI), OTel logs; LangSmith breaks runs (#15740) |
| **Portability** | Python/Go/JS/Java with uneven parity (Java has no 2.0); Gemini/Vertex-optimised; LiteLLM and Anthropic adapters with translation bugs | TypeScript only; AI SDK v5/v6/v7 vendored; Cloudflare Workers broken since 1.11 (#14503); many deployers | TypeScript; LangChain/LangGraph-bound; harness usable in practice only inside the LibreChat app stack (Mongo/Redis/Express) |
| **Churn signal** | 1.x → 2.0 in ~12 months; workflow agents deprecated; resume semantics changed in 2.9 | 67 minors in 8 months after 1.0; beta banners; multi-agent API renamed twice; Harness → AgentController | Fast release-candidate cadence; manual DB index migrations; large config-schema growth |

---

## 5. Design implications for a componentized harness toolkit

The recommendations are grouped by layer. Each one cites the failures above that justify it.

### 5.1 Kernel: a small, explicit loop state machine

1. **Represent the loop as a finite state machine with a closed set of transitions.** States: `PrepareContext → CallModel → HandleResponse → ExecuteTools → Evaluate → (Continue | Stop | Suspend | Fail)`. Every transition carries a typed reason.
   - Unknown or unexpected provider states (a new `finishReason`, a zero-output stream, a refusal) must **stop by default** with `StopReason.UnrecognizedModelState`, never continue.
   - This removes the class of bugs behind Mastra #13012, #15717, #21897 and ADK #5054.
2. **Treat budgets as a kernel resource, not an option.**
   - Enforce these limits on every run, and report consumption in events:
     - steps
     - model calls
     - input, output and cache-write tokens
     - dollar cost
     - wall-clock time
     - per-tool call counts
     - per-tool argument bytes (from LibreChat)
   - Hitting a budget is a *stop reason* with the partial result kept (LibreChat's "preserve partial response"), never a thrown error that discards content.
   - Default budgets should be conservative and explicit, not 500 or 1000.
3. **Stuck detection as policies you can compose.** None of the three ships it. Offer these components:
   - **Repetition**: the same tool, normalised arguments and result hash N times, or A-B-A-B oscillation. Defaults to a ⚠ event and nudge, then a stop.
   - **No progress**: no new state change, artifact, or new-information score across K steps.
   - **Handoff ping-pong**: a transfer graph cycle without intervening user-visible progress, generalising ADK's `transfer_reason`.
   - **Guard-induced loops**: a framework-generated error returned to the model more than N times (LibreChat #14371).
   - **Judge-based "done" and "stuck"**: Mastra's goal judge extended with a "not making progress" verdict.
4. **Termination policy must be composable and fail closed.** Stop hooks return `continue | stop | block` with defined folding (LibreChat's "any block wins" is a reasonable default). A throwing policy hook stops the run with `StopReason.PolicyError` unless the hook is explicitly marked `failOpen`. Mastra's silent swallowing is the anti-pattern.

### 5.2 Hooks and middleware

5. **Ordered middleware with named stages**, using Mastra's taxonomy plus LibreChat's lifecycle events:
   `RunStart, UserInput, PrepareContext, PreModel, ModelChunk, PostModel, PreToolUse, ToolInputDelta, PostToolUse, PostToolFailure, PostToolBatch, PreCompact, PostCompact, SubagentStart/Stop, Suspend, Resume, Stop, StopFinalize, RunEnd, Error`.
6. **Three tiers of hook guarantees** (from ADK #4910):
   - **Transformers**, which may short-circuit.
   - **Policy hooks**, which always run and whose deny overrides everything.
   - **Observers**, which always run, cannot mutate, and are guaranteed a balanced before/after pair even for hallucinated tools, cancellations and errors (ADK #4775, Mastra #20818 orphaned spans).
7. **Hooks run the same way on every execution path**: interactive, API, eval, schedule, resume (ADK #5503; LibreChat #12476/#14249). Resolve them once into the execution plan (§5.5).

### 5.3 Context, compaction and memory

8. **Context is a view compiled from an event log** (ADK). Store an append-only, typed event log. Build each model request with a pipeline of pure projections: select, mask, summarise, cache-align, fit to budget. Test the projections as pure functions over fixtures.
9. **Ship LibreChat's context techniques as separate components:**
   - consumed-observation masking
   - provider-calibrated token accounting
   - cache-stable truncation tiers
   - an overflow-signature classifier per provider
   - Add token-based (not message-count) history budgets (Mastra #14115, #23231).
10. **Compaction invariants enforced by the kernel.** Never split a tool call from its result. Never compact pending human-in-the-loop or approval events (ADK 1.34 fix). Record what was compacted as an event, and give every consumer (subagent forwarding, filters, evals) the same compiled view or an explicit diff (Mastra #21907).
11. **Visible degradation with a policy.** Each degradation path emits a typed event and obeys a configured policy of `fail | warn | continue`:
    - emergency truncation
    - unknown model context window
    - caching disabled
    - memory observer failure
    - summariser failure

    Evidence: LibreChat #15218, #14980; Mastra #21849, #23003.
12. **Memory components declare a cost and failure profile.**
    - The contract: `{ blocking: boolean, maxLatencyMs, onFailure: 'skip'|'abort', retry: {...}, modelCalls: per turn }`.
    - Hot-path memory must be O(1) when under threshold, using cached counts, never "read all messages every step" (Mastra #15677).
    - Offer both in-loop memory tools (single call) and background memory agents (LibreChat #10809).
    - Scopes: `run | thread | resource | app`, following ADK prefixes and Mastra scopes.

### 5.4 Durability, side effects and cancellation

13. **The event log is the durable record; snapshots are small and reference content.**
    - Store large payloads (tool results, model responses) once, content-addressed, and reference them.
    - Never duplicate the message list per stage (Mastra #17284).
    - Mark terminal runs atomically and garbage-collect them (Mastra #22209).
14. **A side-effect ledger with idempotency keys.**
    - Each tool declares `effect: 'none' | 'idempotent' | 'at-least-once' | 'requires-compensation'`.
    - The kernel derives an idempotency key (run ID + call ID + normalised arguments), records a pre-execution intent and a post-execution receipt, and on replay either returns the receipt or calls a compensation handler.
    - This directly addresses ADK #3940 and the 2.9 resume flip, Mastra re-running recovered work, and the demand in ADK #6099 for a decision ledger.
15. **Cancellation is one token threaded everywhere**: model streams, MCP requests (`notifications/cancelled`), sandbox process trees, subagents, background tasks, and *suspended* runs (ADK #2425; LibreChat #15515; Mastra #22532). Expose `cancel(runId)` in the core API, not only in a web server.
16. **Stable execution identity for children.** Subagents and nested workflows get deterministic IDs derived from the parent run and call ID, stable across resume (Mastra #15734). Resume on a durable backend must be tested across library versions: snapshot compatibility tests in CI (Mastra #22636 regressed in a minor release).
17. **Signals as a primitive** (from Mastra): `steer` (deliver into the running loop at the next safe boundary), `queue` (next turn), `notify` (inbox), with defined delivery boundaries (tool-batch, pre-model, terminal) — LibreChat's "warm terminal steer" semantics, formalised.

### 5.5 Composition and execution plans

18. **One `Runnable` interface**: `run(input, ctx) → AsyncIterable<Event>` plus declared input/output schema, effect profile and resume semantics. Agents, workflows, tools, subagents and remote (A2A) agents all implement it, so any of them can contain any other (ADK #5872). Keep "transfer control" and "call and return" as two distinct, explicit combinators.
19. **An immutable execution plan compiled once per turn**, after auth and capability resolution: tools, hooks, budgets, permissions, subagents, context pipeline, model binding. Every entry point (UI, OpenAI-compatible, Responses, schedule, eval, event) consumes the same plan (LibreChat #12476, #14249). Serialise the plan for audit and replay.
20. **Deterministic and agentic orchestration are peers.** Provide a graph/workflow combinator library (ADK 2.0, Mastra workflows) and LLM-driven delegation over the same runtime, so users can mix them (LibreChat #14795 asks for exactly this).

### 5.6 Providers, tools and MCP

21. **Our own thin, provider-neutral message format** (text, images, tool call/result, reasoning with signatures, cache markers), with adapters per provider. Do not bundle several majors of an upstream SDK (Mastra's AI SDK v5/v6/v7) or tie the core to LangChain (LibreChat #15740). Preserve reasoning and thought signatures and tool-use IDs across resume (ADK #3705, #5074).
22. **A model capability registry that fails loudly.** Context window, caching support and tool-mixing constraints come from a registry. Unknown models produce a warning event and safe defaults, plus a UI or API field showing the *effective* capability (LibreChat #14980; Mastra #23003). Built-in provider tools that cannot be mixed with function tools should be adapted automatically (ADK #969).
23. **MCP as a first-class adapter.** Honour `isError` (Mastra #18481), cancellation, `list_changed`, OAuth/OBO per principal, deferred loading and tool search for large catalogues (LibreChat), and timeouts. Remote MCP hangs need watchdogs (ADK #2615).

### 5.7 Security: permissions, identity and sandboxes

24. **Deny by default for dangerous capabilities.** Shell and filesystem tools start with an empty allow-list; ADK's `("*",)` and Mastra's non-isolated `LocalSandbox` are the anti-patterns. Scope sandboxes per session or thread by default, not per agent (Mastra's shared static sandbox).
25. **A permission language** in LibreChat's style (`source:server:tool_glob` allow/ask/deny, deny wins), plus Mastra-style tool categories. Add **taint and information-flow rules**: after a tool with untrusted output runs, restrict tools with side effects (LibreChat discussion #14634).
26. **Non-transitive delegation and runtime identity.** Each tool call carries a signed principal chain (user → agent → trigger → approvals). Sharing an agent does not grant the tool authority behind it unless explicitly configured (LibreChat #14219, #13824).
27. **A sandbox port** (`execute`, `read`, `write`, `list`, `kill process tree`, resource limits) with local, container, microVM and remote adapters, following ADK `BaseEnvironment` and LibreChat attached environments.

### 5.8 Evals, observability, testing and packaging

28. **Evals are provider-neutral and run through the same execution plan and hooks** as production. Include trajectory metrics with argument-insensitive options (ADK `ignore_args`), rubric judges with a pluggable judge model, multi-turn user simulation, and CI gates (Mastra). Measurement-style metrics must not be discarded (ADK #6725).
29. **OpenTelemetry GenAI semantics natively**, with guaranteed span balance and trace continuity across suspend and resume (Mastra #20771/#21080). Token and cost accounting per step and cumulatively, including cache reads and writes (Mastra #13381). Exporters are plug-ins, and a broken exporter must never fail a run (LibreChat #15740).
30. **Record/replay LLM fixtures** (Mastra `_llm-recorder`) and scripted models for deterministic tests of loop, compaction and recovery behaviour. Maintain a regression suite of *loop pathologies* seeded from the issues cited here.
31. **A small, stable kernel with honest semver.** Experimental components live in separately versioned packages. Avoid god files: no module over ~1,500 lines in core, versus Mastra `agent.ts` at 10k and LibreChat `client.js` at 6k. Automatic, versioned storage migrations (ADK #3343). Supply-chain hygiene: trusted OIDC publishing, few published packages, provenance, no install scripts (Mastra 2026-06-17 incident).

---

## 6. Open questions

1. **Graph vs code orchestration.** ADK 2.0 bet on declarative graph edges plus `ctx.run_node()`. Mastra bet on a fluent builder plus agent-driven supervisors. Should our kernel expose a graph IR at all, or only code-level combinators that *compile* to an inspectable plan?
2. **What is the source of truth for durability?** Options are an event-sourced log (ADK-style events), LangGraph-style checkpoints (LibreChat), or workflow snapshots (Mastra). An event log with periodic projections looks best, but how do we handle provider-specific opaque state (reasoning signatures, server-side conversation IDs)?
3. **Default stuck-detection thresholds.** What repetition and no-progress thresholds avoid false positives on legitimately repetitive tasks such as polling or pagination? Should tools declare `repeatable: true`?
4. **Cost of judges.** Goal and completion judges (Mastra) add model calls on every iteration. When is a cheap deterministic check (tests pass, schema satisfied) enough, and how should judge cost count against budgets?
5. **Compaction correctness.** How do we evaluate a compaction strategy objectively (task success retention, re-work rate, cache hit rate) instead of judging by eye? LibreChat's benchmarks (`compaction-range-benchmark.md`, `prompt-cache-benchmark.md`) are a starting point.
6. **Where does steering land?** Mid-stream, at tool-batch boundaries, or only pre-model? What happens to in-flight tool calls with side effects when a steer arrives?
7. **Multi-tenant identity for MCP.** Is there a standard (OAuth token exchange, RFC 8693-style delegation) we can adopt for principal chains, instead of inventing signed metadata?
8. **Sandbox granularity.** Per run, per thread or per resource? What is the right lifecycle for warm reuse vs isolation, and who owns cleanup when a run is cancelled mid-command?
9. **How much of LibreChat's durable-execution vocabulary is essential** (fencing, admission, settlement, reconciliation journals) and how much is forced by retrofitting onto a chat server? A clean-slate design may need only a subset.
10. **Language strategy.** ADK shows that four language SDKs drift in parity. Should our toolkit define a language-neutral protocol (event schema, plan schema, hook RPC) with one reference implementation, instead of parallel SDKs?
11. **Evidence gap.** Detailed practitioner critiques of ADK and Mastra outside GitHub were scarce in 2025–2026 sources. Interviews or hands-on spikes (for example building the same long-running coding task on all three) would confirm whether the issues above are representative.

---

## Appendix: primary sources

**Google ADK**
- Source: https://github.com/google/adk-python (v2.9.0; `flows/llm_flows/base_llm_flow.py`, `agents/run_config.py`, `apps/_configs.py`, `plugins/base_plugin.py`, `tools/bash_tool.py`, `environment/_base_environment.py`, `evaluation/`), CHANGELOG.md
- Blogs: https://developers.googleblog.com/why-we-built-adk-20/ ; https://developers.googleblog.com/architecting-efficient-context-aware-multi-agent-framework-for-production/ ; https://developers.googleblog.com/announcing-adk-go-20/
- Issues: #147, #752, #969, #1733, #2425, #2433, #2615, #3343, #3413, #3470, #3487, #3705, #3716, #3940, #4000, #4249, #4282, #4387, #4775, #4837, #4910, #5054, #5074, #5358, #5503, #5712, #5872, #6099, #6725; discussion #5581 (issue N is at `github.com/google/adk-python/issues/N`)
- adk-java issues #1390, #1411, #1431
- Practitioner: https://dev.to/simranshaikh20_50/i-built-a-multi-step-ai-agent-in-one-day-with-google-adk-heres-what-nobody-tells-you-3m2n ; HN comment search via hn.algolia.com (2026-09-11 comment on Vertex-default memory)

**Mastra**
- Source: https://github.com/mastra-ai/mastra (`packages/core/src/agent/agent.ts`, `loop/workflows/agentic-execution/llm-execution-step.ts`, `loop/workflows/agentic-loop/index.ts`, `harness/index.ts`, `packages/core/package.json`, `packages/core/CHANGELOG.md`)
- Docs (repo `docs/src/content/en`): `docs/harness/*.mdx`, `docs/agents/processors.mdx`, `reference/processors/processor-interface.mdx`, `reference/agents/generate.mdx`, `docs/memory/*.mdx`, `docs/sandbox/overview.mdx`, `docs/agents/networks.mdx`, `reference/migrations/network-to-supervisor.mdx`
- Issues: #5470, #6827, #6955, #8732, #9024, #9387, #10092, #11805, #13012, #13381, #14110, #14115, #14503, #15677, #15717, #15734, #16261, #17284, #18481, #20429, #20771, #20818, #21080, #21849, #21897, #21907, #22062, #22209, #22532, #22636, #23003, #23231 (number N is at `github.com/mastra-ai/mastra/issues/N`)
- Supply-chain incident: https://www.harness.io/blog/poisoning-the-pipeline-how-the-mastra-ai-ecosystem-was-poisoned-at-the-registry-level

**LibreChat**
- Source: https://github.com/danny-avila/LibreChat (v0.8.8-rc3; `librechat.example.yaml`, `CONTEXT.md`, `UPGRADING.md`, `api/server/controllers/agents/client.js`, `packages/api/src/mcp/*`, `api/app/clients/prompts/artifacts.js`); https://github.com/danny-avila/agents (`src/run.ts`, `src/hooks/types.ts`, `docs/summarization-behavior.md`, `docs/context-overflow-signatures.md`, `docs/subagent-context.md`)
- Docs: https://www.librechat.ai/docs/features/agents
- Issues: #9545, #10569, #10809, #12476, #13131, #13824, #14181, #14249, #14341, #14371, #14795, #14951, #14980, #15217, #15294 (number N is at `github.com/danny-avila/LibreChat/issues/N`)
- Discussions: #7484, #12209, #12883, #13338, #14104, #14219, #14634, #15218, #15515, #15740 (number N is at `github.com/danny-avila/LibreChat/discussions/N`)
- Code interpreter: https://github.com/ClickHouse/code-interpreter
