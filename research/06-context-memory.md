# 06 — Context Engineering & Memory for Agent Harnesses

> **Update 2026-10-11:** Cache-read pricing is no longer a fixed 0.1× of input on every model, and Haiku 5.5 adds a 100K-token price step. See [09-updates-2026-10.md](09-updates-2026-10.md) for what changed and which sections it affects.

*Research date: 2026-09-14. Scope: evidence and mechanisms for managing an agent's context window and long-term memory, turned into component interfaces for a harness toolkit. Sources are mostly primary: vendor docs, engineering blogs, papers, and open-source code. Where a number comes from a secondary source (for example, community analysis of Claude Code internals), the text says so.*

---

## 0. Executive summary

1. **Long context degrades before the advertised limit, and "effective context" depends on the task.** On simple needle retrieval, frontier models look nearly perfect. When the question and the needle share no words, when there are distractors, or when the task needs multi-hop reasoning or aggregation, accuracy falls much earlier:
   - RULER: only about half of the models that claim 32K+ hold up at 32K.
   - NoLiMa: 11 of 13 models fall below 50% of their short-context baseline at 32K.
   - Chroma's "Context Rot" study of 18 models found degradation even on trivial tasks.
   
   Practitioners set a "pre-rot" budget well below the hard limit. Manus uses about 128K–200K; Phil Schmid suggests under 256K for most models. The budget should be a per-model setting, not a constant.
2. **In agent loops, the KV-cache hit rate is the main cost and latency lever.** Manus reports roughly 100:1 input:output tokens. Anthropic bills cache reads at 0.1x base input, 5-minute cache writes at 1.25x, and 1-hour writes at 2x. The resulting layout rules:
   - keep the prefix stable
   - make the context append-only with deterministic serialization
   - order content from least to most volatile
   - add state changes as appended deltas rather than rewriting earlier content
   - never put timestamps in the system prompt
   - defer tools instead of removing them
3. **Compaction options range from reversible to lossy, and you should use them in that order.**
   1. Truncate or offload large tool outputs to files.
   2. Mask or clear old observations.
   3. Clear old thinking blocks.
   4. Summarize with an LLM into a fixed schema.
   5. Reset the context with a handoff file.
   
   Manus: "compact first, summarize later". JetBrains ("The Complexity Trap", NeurIPS DL4Code 2025) found that observation masking alone halves cost and matches LLM summarization on SWE-bench Verified. Summarization also made trajectories 13–15% longer and cost 2.9–7.2% extra in summary calls.
4. **Every major vendor now ships compaction as a primitive.**
   - Anthropic: server-side `compact_20260112` (default trigger 150K, minimum 50K), plus context editing (`clear_tool_uses_20250919`, `clear_thinking_20251015`) and the `memory_20250818` tool.
   - OpenAI: `context_management.compact_threshold` and `/responses/compact`, which return an opaque encrypted item.
   - Codex CLI (open source): a four-bullet handoff prompt that keeps up to 20K tokens of recent user messages verbatim.
   - Claude Code: a 9-section summary, then re-reads up to 5 recent files and re-injects invoked skills (5K tokens each, 25K total).
   
   The harness should be able to use provider-native compaction when it exists and fall back to its own implementation otherwise.
5. **Summary quality depends on a fixed schema, and the file/artifact trail is the weakest part.** Factory's probe-based evaluation of 36,611 production messages scored all three methods (Factory, Anthropic, OpenAI) only 2.19–2.45 out of 5 on artifact tracking. Structured, incremental ("anchored") summaries scored best overall (3.70 vs 3.44 vs 3.35).
6. **Retrieval should be just-in-time and agent-driven, loading detail only when needed.**
   - Start with grep/glob/read agentic search, as Anthropic's Agent SDK guidance recommends. Add semantic search as a complement; Cursor measured +12.5% average QA accuracy when combining it with grep.
   - Load skills in three levels: metadata, then body, then linked files.
   - Put tool definitions behind tool search: about 85% fewer tool-definition tokens, and Opus 4 tool-selection accuracy rose from 49% to 74%.
   - Present tools as code APIs: 150K → 2K tokens in Anthropic's MCP code-execution example.
7. **Sub-agents are a way to compress context.** A worker burns tokens in its own window and returns a 1–2K-token result. Anthropic's multi-agent research system scored 90.2% better than a single agent, but used about 15x the tokens of a chat. Cognition warns that parallel sub-agents make conflicting implicit decisions. Isolate reads and research; keep write decisions in a single thread.
8. **Memory is a harness responsibility, not a plugin** (Letta, Apr 2026). The field is converging on:
   - (a) file-based, human-editable instruction memory: CLAUDE.md / AGENTS.md, path-scoped rules, and a `MEMORY.md` index loaded up to 200 lines / 25KB
   - (b) agent-written episodic and semantic notes, with type labels and modification timestamps
   - (c) optional structured stores: Mem0's ADD/UPDATE/DELETE/NOOP pipeline, or Zep/Graphiti's bi-temporal graph with edge invalidation
   - (d) procedural memory as skills and evolving playbooks (Voyager, ACE)
9. **Memory benchmarks are noisy.** On LoCoMo, a full-context baseline (about 73%) beats Mem0's best (68.4%), and Letta's plain filesystem agent reaches 74%. LongMemEval (500 questions, about 115K-token histories) is the better target. Current results: Zep 71.2% vs 60.2% full-context on gpt-4o; Mastra Observational Memory reports 84.2% (gpt-4o) and 94.9% (gpt-5-mini).
10. **Toolkit implication:** model context as an append-only event log plus a derived, cache-segmented view. Make the strategies small composable parts (`Offloader`, `Masker`, `Summarizer`, `Resetter`, `Isolator`) governed by a `TokenBudget`. Assemble prompts from segments tagged by volatility, with a breakpoint planner. Put memory behind a `MemoryStore` with explicit write policies, provenance, and validity intervals.

---

## 1. Context degradation evidence

### 1.1 Classic position and length effects

- **Lost in the Middle** (Liu et al., 2023, [arXiv:2307.03172](https://arxiv.org/abs/2307.03172)). Multi-document QA with 20 documents produces a U-shaped curve: accuracy is best when the relevant document is at the start or end and worst in the middle. Even "explicitly long-context models" fail to use information spread through the input. Frontier models since then have flattened the U on simple retrieval, but position effects come back on harder tasks (see Chroma below). Anthropic's current prompting guidance still says to put long documents at the top and the query at the end. They report that "queries at the end can improve response quality by up to 30 percent in tests, especially with complex, multidocument inputs" ([Claude prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)).
- **RULER** (NVIDIA, [arXiv:2404.06654](https://arxiv.org/abs/2404.06654)). The benchmark covers 17 models and 13 tasks: needle-in-a-haystack (NIAH) variants, multi-hop tracing, and aggregation. It defines **effective context length** as the longest length at which a model still beats Llama-2-7B's 4K score (85.6%). Despite near-perfect vanilla NIAH scores, "only half of them can maintain satisfactory performance at the length of 32K."
- **NoLiMa** (Adobe, ICML 2025, [arXiv:2502.05167](https://arxiv.org/abs/2502.05167)). NIAH with minimal lexical overlap between question and needle. Of 13 models that claim ≥128K context, 11 fall below 50% of their short-context baseline at 32K. GPT-4o drops from 99.3% to 69.7%. The authors' explanation: attention struggles to retrieve at length when there is no literal match to latch onto. This is the right mental model for agents, where the relevant earlier observation rarely shares wording with the current subgoal.

### 1.2 Chroma "Context Rot" (July 2025)

[Chroma Research](https://www.trychroma.com/research/context-rot) tested **18 models** (Claude Opus 4 / Sonnet 4 / 3.7 / 3.5 / Haiku 3.5, o3, GPT-4.1 family, GPT-4o, Gemini 2.5 Pro/Flash, 2.0 Flash, Qwen3 8B/32B/235B). Five experiments:

| Experiment | Finding |
|---|---|
| Needle–question similarity | The lower the semantic similarity, the faster performance falls as input grows |
| Distractors | Even one distractor lowers accuracy; four compound the loss; some distractors hurt consistently more than others |
| Haystack structure | **Shuffled** haystacks did better than coherent text across models, so coherent structure itself interferes with retrieval |
| LongMemEval, focused (~300 tokens) vs full (~113K tokens) | Large gaps for all families; Claude had the largest gap, driven by abstaining ("no answer can be found") |
| Repeated-words copy task (up to 10K words) | Output degrades with length; models under-generate or insert words that were not in the input |

Failure styles differ by family. Claude tends to abstain. GPT models give confident wrong answers when distractors are present. Gemini starts emitting random words at 500–750 words on the copy task. Qwen output collapses past about 5K words. **Implication for harnesses:** a model's failure style should shape the policy. An abstaining model needs retrieval or recitation. A hallucinating model needs verification.

Chroma's follow-up, **Context-1** (March 2026, [trychroma.com/research/context-1](https://www.trychroma.com/research/context-1)), trained a 20B "self-editing" search agent (from gpt-oss-20B, trained with RL) that **prunes its own retrieved context**. It reaches 94.1% accuracy at identifying irrelevant chunks, and a 4x ensemble scores 0.96 on BrowseComp-Plus vs 0.91 for Opus 4.6. The training choices double as harness design patterns:
- continuous token-usage feedback ("14,203/32,768")
- soft thresholds that suggest pruning, then hard cutoffs that restrict actions
- reward credit for relevant documents seen, even if later pruned

### 1.3 Fiction.liveBench and other comprehension benchmarks

Fiction.liveBench tests deep comprehension of long serialized fiction at 0 to about 192K tokens. Through 2025, most models degraded sharply somewhere between 16K and 64K, while a few frontier reasoning models stayed high at 120K+. *The leaderboard page could not be fetched for this report, so no specific numbers are given; treat this as directional.* The broad lesson matches RULER and NoLiMa: comprehension and synthesis degrade far earlier than retrieval.

### 1.4 Agent-specific failure evidence

- **Context failure modes** ([Drew Breunig, 2025](https://www.dbreunig.com/2025/06/22/how-contexts-fail-and-how-to-fix-them.html)):
  - *poisoning*: hallucinated game state persists in Gemini's Pokémon run
  - *distraction*: Gemini 2.5 Pro began repeating past actions once context grew "significantly beyond 100k tokens"; a Databricks study saw Llama 3.1 405B correctness fall around 32K
  - *confusion*: Llama 3.1 8B failed a benchmark with 46 tools but succeeded with 19
  - *clash*: a Microsoft/Salesforce study found that sharding a prompt across turns caused an average 39% drop, with o3 going from 98.1 to 64.1
- **Tool overload.** Anthropic's docs say selection accuracy "degrades once you exceed 30–50 available tools" ([tool search tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool)). **RAG-MCP** ([arXiv:2505.03275](https://arxiv.org/abs/2505.03275)) raised tool-selection accuracy from 13.62% to 43.13% by retrieving tool descriptions, and cut prompt tokens by more than 50%.
- **Memory across sessions.** On **LongMemEval**, commercial assistants and long-context LLMs lose about 30% accuracy when information must be remembered across sustained interactions ([arXiv:2410.10813](https://arxiv.org/abs/2410.10813)).
- **"Context anxiety."** Anthropic observed that models "wrap up work prematurely as they approach what they believe is their context limit." Sonnet 4.5 showed this strongly enough that "context resets became essential." Opus 4.5 "largely removed" the behavior ([harness design for long-running apps](https://www.anthropic.com/engineering/harness-design-long-running-apps)). Anthropic's prompting guide includes a prompt that tells the model its context will be compacted automatically, so it should not stop early and should save state to memory ([best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)).

### 1.5 Effective vs advertised length: operating thresholds in the wild

| Source | Threshold / policy |
|---|---|
| Manus (Peak Ji, LangChain webinar Oct 2025, via [ZenML summary](https://www.zenml.io/llmops-database/context-engineering-for-production-ai-agents-at-scale)) | "Pre-rot threshold" of about **128K–200K** tokens, even when the model's hard limit is 1M; compaction starts as usage approaches it |
| Phil Schmid ([Context Engineering Part 2](https://www.philschmid.de/context-engineering-part-2)) | Effective window **<256K** for most models; summarization trigger around 128K |
| Anthropic API context editing | `clear_tool_uses` default trigger **100K** input tokens ([docs](https://platform.claude.com/docs/en/build-with-claude/context-editing)) |
| Anthropic server compaction | Default trigger **150K**, minimum 50K ([docs](https://platform.claude.com/docs/en/build-with-claude/compaction)) |
| Claude Code | Native-1M models (Sonnet 5, Fable, Opus 4.7+ on Anthropic API) auto-compact at about **967K**; 200K-window models compact at the 200K boundary; user-configurable 100K–1M via `/autocompact` ([model-config](https://code.claude.com/docs/en/model-config)) |
| LangChain deepagents | Summarize at **85%** of the model's max input, keeping 10%; without a model profile, 170K tokens keeping 6 messages ([source](https://github.com/langchain-ai/deepagents/blob/main/libs/deepagents/deepagents/middleware/summarization.py)) |
| JetBrains hybrid | Masking until about **30K** tokens accumulate, then LLM summarization ([arXiv:2508.21433](https://arxiv.org/html/2508.21433)) |
| MemGPT | Warning at **70%** of context, flush at 100%, evict about 50% with a recursive summary ([arXiv:2310.08560](https://arxiv.org/html/2310.08560)) |

The spread is wide: 30K for cost-optimized open models, around 967K for Claude Code on 1M-window Claude models. That argues for a **per-model `TokenBudget` profile** with separate `softLimit` (pre-rot), `compactTrigger`, and `hardLimit` values, tuned by evaluation rather than hard-coded.

### 1.6 1M-context tradeoffs

- **Price.** On current Claude models with 1M windows (Opus 4.6+, Sonnet 4.6/5, Fable, Mythos), 1M is the default and "long-context requests are billed at standard pricing" ([context windows](https://platform.claude.com/docs/en/build-with-claude/context-windows)). Output is up to 128K tokens per request.
- **Cost still grows quadratically over a session.** Each turn re-sends the whole history. OpenHands measured "baseline context management without condensation scales quadratically over time, while our condensed approach scales linearly," with up to 2x lower per-turn cost ([OpenHands blog](https://www.openhands.dev/blog/openhands-context-condensensation-for-more-efficient-ai-agents)). Caching reduces the price but not latency or attention dilution.
- **Context awareness.** Sonnet 5 / 4.6 / 4.5 and Haiku 4.5 receive `<budget:token_budget>N</budget:token_budget>` in the system prompt, and `<system_warning>Token usage: 35000/200000; 165000 remaining</system_warning>` after each tool call. Opus 4.7+ and Fable/Mythos do not; use **task budgets** instead (`task-budgets-2026-03-13`, minimum 20K, advisory, server-side countdown). Changing `remaining` on each request invalidates the cache ([task budgets](https://platform.claude.com/docs/en/build-with-claude/task-budgets)).
- **Overflow behavior.** On Claude 4.5+, if input plus `max_tokens` exceeds the window, generation stops with `stop_reason: "model_context_window_exceeded"` instead of the request failing validation.

---

## 2. Cache-aware prompt layout

### 2.1 Economics

- **Manus.** About 100:1 input-to-output tokens; with Claude Sonnet, cached input at $0.30/MTok vs $3/MTok uncached ([Manus blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus)). "If I had to choose just one metric, I'd argue that the KV-cache hit rate is the most important metric for a production-stage AI agent."
- **Anthropic** ([prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)):
  - cache write 1.25x (5-minute TTL) or 2x (1-hour TTL); cache read 0.1x (0.025x on Fable 5.1 / Mythos 5.1)
  - multipliers stack with Batch discounts
  - cache hits don't count against rate limits
- **OpenAI** ([prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)):
  - automatic for prefixes ≥1,024 tokens
  - on GPT-5.6+, cached reads cost 0.1x and writes 1.25x
  - in-memory retention "typically 5 to 10 minutes of inactivity, up to one hour"; extended retention up to 24h
  - `prompt_cache_key` affects routing (and accounting on 5.6+)
  - use **`allowed_tools`** to restrict tools without changing schemas
- **Google Gemini** ([caching](https://ai.google.dev/gemini-api/docs/caching)):
  - implicit caching is on by default for Gemini 2.5+
  - minimum 2,048 tokens (2.5 Flash/Pro) or 4,096 (3.x)
  - explicit `cachedContents` objects with a TTL require `generateContent`; the Interactions API supports implicit caching only
  - guidance: "put large and common contents at the beginning of your prompt"
  - *Explicit-cache storage pricing and TTL defaults were not verified for this report.*

### 2.2 Anthropic caching mechanics a harness must model

From the [prompt caching docs](https://platform.claude.com/docs/en/build-with-claude/prompt-caching):

- **Prefix order:** `tools` → `system` → `messages`. A change at any level invalidates that level and everything after it.
- **Up to 4 explicit breakpoints** per request. Automatic caching (top-level `cache_control`) uses one of the four and moves the breakpoint to the last cacheable block each turn.
- **Writes happen only at breakpoints.** The system hashes the prefix at a breakpoint and walks back at most **20 blocks** looking for a *prior write*. Consecutive `tool_use` blocks count as one position, as do consecutive `tool_result` blocks. So in a long agent turn with more than 20 blocks between writes, you need intermediate breakpoints.
- **Minimum cacheable prefix:** 512 tokens (Opus 5, Fable/Mythos 5.x); 1,024 (Sonnet 5 / 4.6 / 4.5, Opus 4.8); 2,048 (Opus 4.7); 4,096 (Haiku 4.5). Shorter prompts silently don't cache.
- **TTL** is measured from request *start*, so a 4-minute generation leaves about 1 minute of a 5-minute TTL. When mixing TTLs, 1-hour entries must come before 5-minute entries.
- **Cache entries exist only after the first response begins.** Fan out parallel sub-requests only after one request has warmed the cache. Pre-warming with `max_tokens: 0` works, but not with streaming, thinking, or forced `tool_choice`.
- **Invalidation table (abridged):**
  - changing tool definitions invalidates everything
  - toggling web search or citations invalidates system and messages
  - changing `tool_choice`, or adding or removing images, invalidates messages
  - thinking parameters and effort are model-specific
- **Usage accounting:** `total_input = cache_read_input_tokens + cache_creation_input_tokens + input_tokens`. Log all three per turn to compute the hit rate. A beta **cache diagnostics** feature compares consecutive requests to find where prefixes diverge.

### 2.3 Claude Code's layering, a reference implementation

[Claude Code prompt caching docs](https://code.claude.com/docs/en/prompt-caching) describe three layers:

| Layer | Content | Changes when |
|---|---|---|
| System prompt | Core instructions, tool definitions | The set of loaded tool definitions changes |
| Project context | CLAUDE.md, auto memory, unscoped rules | Session start, `/clear`, `/compact` |
| Conversation | Messages, tool results | Every turn |

Behaviors worth copying:

- **Mid-session state changes become appended messages, not prefix edits.** Plan-mode instructions and skill bodies are "append[ed] as conversation messages." Editing a file Claude already read does not rewrite the old read; Claude Code "appends a `<system-reminder>` noting the file changed." Editing CLAUDE.md mid-session **does not apply** until `/clear`, `/compact`, or restart, which protects the cache.
- **MCP tools are deferred by default** through tool search, so a server connecting or disconnecting "only appends new content." Tools loaded into the prefix invalidate the cache on any change. A bare-name deny rule (for example `Bash`) removes the tool definition and invalidates the cache; scoped deny rules (`Bash(rm *)`) are checked at call time and leave the prefix intact.
- **Model switches and effort changes** each get their own cache, so they cost a fully uncached turn. `/model` asks for confirmation only while the cache is warm.
- **Compaction** "by design invalidates the conversation layer" but reuses the system layer. `/rewind` truncates back to a prefix that is already cached, which is cheaper than compacting.
- **TTL policy:** the main conversation gets the 1-hour TTL on subscriptions (5 minutes on API keys unless `promptCacheTtl=1h`); sub-agents, compaction, and titles get 5 minutes. Git status sits "at the very end of the system prompt."
- **Representative startup costs** ([context window explorer](https://code.claude.com/docs/en/context-window)): system prompt about 4,200 tokens; auto memory about 680; environment about 280; deferred MCP tool names about 120; skill descriptions about 450; user CLAUDE.md about 320; project CLAUDE.md about 1,800. CLAUDE.md is delivered "as a user message after the system prompt, not as part of the system prompt itself" ([memory docs](https://code.claude.com/docs/en/memory)).

### 2.4 Codex CLI: world-state diffs as append-only fragments

The open-source Codex CLI ([`codex-rs/core/src/context/world_state`](https://github.com/openai/codex/tree/main/codex-rs/core/src/context/world_state)) models the dynamic parts of the prompt as `WorldStateSection`s: AGENTS.md, environment, permissions, tools, collaboration mode, and context-window guidance.
- Each section snapshots its state and implements `render_diff(previous)`.
- When a section changes, Codex appends a contextual fragment such as *"This context-window guidance replaces all previously provided context-window guidance."* It does not rewrite the earlier instruction.
- After compaction, the full world state is re-rendered and inserted before the last real user message, so the compaction item stays last (`insert_initial_context_before_last_real_user_or_summary` in [`compact.rs`](https://github.com/openai/codex/blob/main/codex-rs/core/src/compact.rs)).

This is a clean, general design for the "dynamic sections" problem.

### 2.5 Manus's cache rules

From [the Manus blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus):

1. **Keep the prefix stable.** "A common mistake is including a timestamp—especially one precise down to the second—at the beginning of the system prompt."
2. **Append-only, deterministic serialization.** Don't modify earlier actions or observations. Make JSON key order deterministic.
3. **Mark breakpoints explicitly** where the provider requires it, and make sure the prefix includes at least the end of the system prompt.
4. **Self-hosted (vLLM/SGLang):** enable prefix caching and use session IDs "to route requests consistently across distributed workers."
5. **Mask, don't remove.** Dynamic tool add/remove breaks the cache (tool definitions sit near the front). It also confuses the model when earlier actions refer to tools that no longer exist. Manus uses a context-aware state machine plus logit masking via response prefill in three modes:
   - **Auto:** `<|im_start|>assistant`
   - **Required:** `<|im_start|>assistant<tool_call>`
   - **Specified:** `<|im_start|>assistant<tool_call>{"name": "browser_`
   
   Tool-name prefixes (`browser_`, `shell_`) let one prefill constrain a whole tool group.

**Portability caveat (2026).** Anthropic no longer supports last-turn assistant prefill starting with Claude 4.6 models (requests return 400; see [best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)). On Anthropic, changing `tool_choice` invalidates the messages cache level. The portable options:
- OpenAI `allowed_tools`, which is designed to preserve the cache
- constrained decoding on self-hosted models
- appending tool definitions through tool search (`tool_reference` blocks)
- harness-side validation that rejects out-of-state tool calls with an explanatory error, which stays in context as a teaching signal

### 2.6 Prompt structure guidance

- **Right altitude and sections.** System prompts should be "specific enough to guide behavior effectively, yet flexible enough to provide strong heuristics." Organize with XML tags or Markdown headers (`<background_information>`, `<instructions>`, `## Tool guidance`, `## Output description`) ([Anthropic, Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)).
- **Long inputs:** documents at the top, each wrapped in `<document><source/><document_content/></document>`; query last; ask for relevant quotes before answering ([best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)).
- **Instruction files:** target under 200 lines per CLAUDE.md; use path-scoped rules and skills for everything else; strip HTML comments before injection ([Claude Code memory](https://code.claude.com/docs/en/memory)).
- **Tool descriptions and results** ([Writing tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)):
  - expose a `response_format` enum; a Slack example used 206 tokens "detailed" vs 72 "concise"
  - paginate, filter, and truncate with sensible defaults; Claude Code caps tool responses at 25,000 tokens by default
  - return semantic identifiers rather than UUIDs
  - write error messages that steer toward efficient behavior
  - consolidate multi-step tools (for example `schedule_event` instead of list_users + list_events + create_event)
  - use `input_examples` (72% → 90% accuracy on complex parameters, [advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use))
- **Reminders and recitation.** Manus agents keep and rewrite a `todo.md` so "the global plan [is pushed] into the model's recent attention span" (about 50 tool calls per task on average). Note the later finding: roughly one-third of actions went to updating the todo list, so Manus moved planning to a dedicated planner agent that injects structured Plan objects ([Lance Martin on Manus](https://rlancemartin.github.io/2025/10/15/manus/)). Claude Code uses `<system-reminder>` blocks in user turns for state changes. Anthropic recommends putting former "prefill reminders" into the user turn, or hydrating context through tools or compaction.
- **Keep errors in context.** "Leave the wrong turns in the context… [it] implicitly updates its internal beliefs" (Manus). JetBrains found summaries can *hide* failure signals and lengthen trajectories (see §3.2).
- **Avoid few-shot ruts.** Uniform action/observation histories make the agent drift into a rhythm (Manus's 20-resume example). Add "small amounts of structured variation" in serialization templates, phrasing, and ordering. This conflicts somewhat with byte-stable caching, so apply the variation only to *new* appended items, never to the prefix.

### 2.7 Canonical segment layout

```
┌─ SEGMENT 0: TOOLS (stable; changes = full invalidation) ─────────────┐
│  core atomic tools (<~20), tool_search tool, deferred stubs          │
├─ SEGMENT 1: SYSTEM (stable per harness version) ─────────── [BP#1] ──┤
│  identity, policies, tool guidance, output contract, skill index     │
├─ SEGMENT 2: SESSION CONTEXT (stable per session) ────────── [BP#2] ──┤
│  CLAUDE.md/AGENTS.md, memory index (MEMORY.md), env facts (no clock) │
├─ SEGMENT 3: HISTORY (append-only; compaction replaces wholesale) ────┤
│  [compaction summary block] [BP#3 on summary]                        │
│  turns… tool_use/tool_result… appended world-state diffs/reminders   │
├─ SEGMENT 4: VOLATILE TAIL (never cached) ─────────── [auto BP#4] ────┤
│  latest user msg, current todo recitation, token-budget warning      │
└──────────────────────────────────────────────────────────────────────┘
```

Rules:
- Timestamps, git status, and budgets go in the tail or in appended reminders.
- Tool-set changes happen through deferral and search, or through masking, never by editing Segment 0.
- Memory writes during a session go to disk and are reflected in the prompt only as appended reminders until the next compaction or reset re-renders Segment 2.

---

## 3. Compaction strategies catalog

**Taxonomy.** Choose a strategy along three axes:
1. **Reversible** (the content still exists outside the window) vs **lossy** (only a summary survives).
2. **In-place** (same agent continues) vs **reset** (fresh agent plus handoff).
3. **Client-side** vs **provider-native**.

The consensus ladder is: offload/truncate → mask/clear → clear thinking → summarize → reset/handoff. Sub-agent isolation is a preventive strategy that cuts across the ladder.

### 3.1 Tool-output truncation with spill-to-file (reversible, per-observation)

Reference implementations:
- **Claude Code Bash** ([tools reference](https://code.claude.com/docs/en/tools-reference)):
  - *valid* results are inline up to about 30,000 characters; beyond that, the model gets "the path of a file saved to the session directory… plus a short preview from the start"
  - *failures* get a 10,000-character **head-and-tail excerpt with no file path**
  - an exit code of 1 counts as benign for `grep`, `rg`, `find`, `diff`, `test`, and similar commands
- **Claude Code MCP output:** 25,000-token default cap, warning at 10,000 (`MAX_MCP_OUTPUT_TOKENS`, [env vars](https://code.claude.com/docs/en/env-vars)).
- **LangChain deepagents:** `tool_token_limit_before_evict=20000`; human messages over 50,000 tokens are also evicted to the filesystem ([filesystem middleware](https://github.com/langchain-ai/deepagents/blob/main/libs/deepagents/deepagents/middleware/filesystem.py)).
- **Anthropic memory tool:** `view` truncates files longer than 16,000 characters, and the model pages with `view_range` ([memory tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)).
- **Manus:** compression must be **restorable**. "The content of a web page can be dropped from the context as long as the URL is preserved."

```python
def admit_observation(tool, result, budget, store):
    toks = count_tokens(result.text)
    limit = budget.inline_limit(tool)            # e.g. 30k chars / 20k tokens
    if toks <= limit:
        return result.text
    if result.is_error:                          # errors: keep signal, no spill
        return head_tail(result.text, limit_chars=10_000)
    ref = store.put(result.text, kind="tool_output", tool=tool.name)
    return (f"[output {toks} tokens truncated; full content saved to {ref.path}]\n"
            f"{head(result.text, preview_chars=2_000)}\n"
            f"[use read/grep on {ref.path} for more]")
```

### 3.2 Observation masking and tool-result clearing (reversible if backed by offload)

**Evidence.** JetBrains "The Complexity Trap" ([arXiv:2508.21433](https://arxiv.org/html/2508.21433), [blog](https://blog.jetbrains.com/research/2025/12/efficient-context-management/)) ran SWE-agent on SWE-bench Verified (500 instances, up to 250 turns).
- Observations are about **84%** of agent context tokens.
- Masking replaces observations older than a window of M=10 turns with a placeholder. It keeps all reasoning and actions.

| Model | Raw (solve / $) | Masking | LLM-Summary |
|---|---|---|---|
| Qwen3-32B | 17.0% / $1.12 | 15.0% / $0.55 | 16.0% / $0.50 |
| Qwen3-Coder 480B | 53.4% / $1.29 | **54.8% / $0.61** | 53.8% / $0.64 |
| Gemini 2.5 Flash | 32.8% / $0.41 | 35.6% / $0.18 | 36.0% / $0.24 |

- Summarization lengthened trajectories by **13–15%** because summaries smooth over failure signals.
- Summary calls were **2.86–7.20%** of instance cost, with poor cache reuse.
- **Hybrid:** masking (W=10) until about 30K tokens, then summarization (N=43, M=10). It was 7% cheaper than masking alone and 11% cheaper than summarization alone.
- OpenHands needed a larger masking window because it keeps failed retry turns.

**Provider and harness implementations:**
- **Anthropic `clear_tool_uses_20250919`** ([context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing)), beta header `context-management-2025-06-27`. Parameters and defaults:
  - `trigger`: 100K input tokens (or a tool-use count)
  - `keep`: 3 tool uses
  - `clear_at_least`: none; use it so a clear is big enough to justify breaking the cache
  - `exclude_tools`: none
  - `clear_tool_inputs`: false
  
  Responses report `applied_edits[].cleared_input_tokens`. With the memory tool enabled, Claude "receives warnings before clearing" so it can save important content first. `count_tokens` accepts `context_management` to preview savings.
- **Claude Code "microcompact"** (*internal constants from community analyses of a leaked early-2026 build, not official docs* — [markdown.engineering](https://www.markdown.engineering/learn-claude-code/15-context-compaction/), [Substack](https://mutasem101.substack.com/p/the-9-compaction-strategies-in-claude)):
  - compactable tools: Read, Bash, Grep, Glob, WebSearch, WebFetch, Edit, Write
  - `keepRecent=5`; placeholder `"[Old tool result content cleared]"`
  - *cached* microcompact uses a `cache_edits` directive to delete blocks without invalidating the cache
  - *time-based* microcompact runs when more than 60 minutes have passed since the last reply, since the cache has expired anyway
- **OpenCode** ([badlogic comparison gist](https://gist.github.com/badlogic/cd2ef65b0697c4dbe2d13fbecb0a0a5f)): scans backward, protects the most recent 40K tokens of tool output (`PRUNE_PROTECT`), and prunes only if at least 20K tokens are eligible (`PRUNE_MINIMUM`). That is a batching hysteresis that limits cache breaks.
- **OpenHands** legacy `ObservationMaskingCondenser(attention_window=100)` and `BrowserOutputCondenser(attention_window=1)` ([config](https://github.com/All-Hands-AI/OpenHands/blob/0.59.0/openhands/core/config/condenser_config.py)).
- **Manus:** "compact the oldest 50% of tool calls while keeping newer ones in full detail," so recent full-format calls still act as few-shot examples of the format.

```python
def mask_observations(history, budget, *, keep_recent=5, min_clear_tokens=20_000,
                      exclude=frozenset({"memory", "todo"})):
    if budget.used(history) < budget.mask_trigger:
        return history
    candidates = [e for e in history.tool_results()[:-keep_recent]
                  if e.tool not in exclude and not e.masked]
    reclaim = sum(e.tokens for e in candidates)
    if reclaim < min_clear_tokens:               # hysteresis: don't break cache for crumbs
        return history
    for e in candidates:
        ref = e.offload_ref or store.put(e.text)   # guarantee restorability
        e.replace_with(f"[result of {e.tool}({e.args_digest}) cleared; see {ref.path}]")
    return history                               # one cache break, then stable again
```

**Thinking-block clearing** (`clear_thinking_20251015`): keep `"all"` to preserve cache hits, or `{type: "thinking_turns", value: N}`. It must come first in `edits` when combined with tool clearing. Defaults are model-dependent: Opus 4.5+ and Sonnet 4.6+ keep all thinking by default.

### 3.3 Sliding windows (lossy, cheap)

- **OpenHands:** `RecentEventsCondenser(keep_first=1, max_events=100)`, `ConversationWindowCondenser`, and `AmortizedForgettingCondenser(max_size=100, keep_first=1)`.
- **Codex:** if compaction itself overflows the context, it drops the oldest history item and retries ("Trim from the beginning to preserve cache… and keep recent messages intact").

Pin the first N events (task statement, key user constraints). Never split a tool_use from its tool_result or a thinking block from its tool call; the Anthropic API rejects modified or unpaired thinking blocks.

### 3.4 LLM summarization (lossy, whole-history replacement)

#### 3.4.1 Provider-native

**Anthropic server-side compaction** ([docs](https://platform.claude.com/docs/en/build-with-claude/compaction)). Beta `compact-2026-01-12`; edit `{"type":"compact_20260112"}`.
- Parameters:
  - `trigger`: `input_tokens`, default 150,000, minimum 50,000
  - `pause_after_compaction`: returns `stop_reason:"compaction"` so you can inject messages
  - `instructions`: fully replaces the default prompt
- Response: a `compaction` content block. Append it back as-is; the API drops all blocks before it on later requests.
- Caching: put `cache_control` on the compaction block, and cache the system prompt separately so it survives compactions.
- Billing: sum `usage.iterations[]`, because top-level usage excludes the compaction pass.
- `count_tokens` applies existing compaction blocks but doesn't trigger new ones.
- The docs include a budget-enforcement example: after `n_compactions * trigger >= TOTAL_BUDGET`, inject "Please wrap up…".
- Default prompt:
  > "You have written a partial transcript for the initial task above. Please write a summary of the transcript. The purpose of this summary is to provide continuity so you can continue to make progress towards solving the task in a future context, where the raw history above may not be accessible and will be replaced with this summary. Write down anything that would be helpful, including the state, next steps, learnings etc. You must wrap your summary in a <summary></summary> block."

The older **SDK client-side compaction** (TypeScript/Ruby `toolRunner` `compactionControl`, default threshold 100K, optional cheaper summary model) is deprecated in favor of server-side compaction. Its prompt required 5 sections: **Task Overview, Current State, Important Discoveries, Next Steps, Context to Preserve**.

**OpenAI** ([compaction guide](https://developers.openai.com/api/docs/guides/compaction)):
- `context_management` with `compact_threshold` on `/responses` compacts mid-stream and emits an encrypted compaction item.
- Standalone `/responses/compact` returns a new window with an opaque `encrypted_content` item plus retained items. "Do not manually prune… pass it into your next /responses call as-is."
- Works with `store=false` / ZDR.
- Factory measured 99.3% compression, the most aggressive of the three.
- Reverse engineering suggests the server-side prompts match the open-source Codex prompts ([simzhou](https://simzhou.com/en/posts/2026/how-codex-compacts-context/)).

#### 3.4.2 Harness implementations (with prompts)

**Codex CLI** (open source, verified in `main`):
- [`prompts/templates/compact/prompt.md`](https://github.com/openai/codex/blob/main/codex-rs/prompts/templates/compact/prompt.md):
  ```
  You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.
  Include:
  - Current progress and key decisions made
  - Important context, constraints, or user preferences
  - What remains to be done (clear next steps)
  - Any critical data, examples, or references needed to continue
  Be concise, structured, and focused on helping the next LLM seamlessly continue the work.
  ```
- Summary prefix injected on resume: *"Another language model started to solve this problem and produced a summary of its thinking process. You also have access to the state of the tools that were used by that language model. Use this to build on the work that has already been done and avoid duplicating work…"*
- New history = world state + **the most recent user messages, up to `COMPACT_USER_MESSAGE_MAX_TOKENS = 20_000`**, filled newest-first with the last one truncated to fit + the summary. **User messages are the ground truth for intent, so keep them verbatim rather than summarized.**
- Also: pre- and post-compaction hooks, and a "token-budget" compaction mode that "skips model/server summarization and installs a fresh context window instead," which is effectively a reset.

**Claude Code:**
- Official behavior ([what survives compaction](https://code.claude.com/docs/en/context-window)):
  - the system prompt stays; project-root CLAUDE.md, unscoped rules, auto memory, and the plan-mode plan are re-injected from disk
  - up to **5** most-recently-modified read/edited files are re-read; a file over 5,000 tokens comes back only as a path reference
  - invoked skill bodies are re-injected, capped at **5,000 tokens each and 25,000 total**, oldest dropped first
  - the skill *listing* is not re-injected
  - `SessionStart` hooks with source `compact` run
  - since v2.1.198, the summary request inherits the session's thinking setting
  - users can steer with `/compact focus on X` or summarize a range from `/rewind`
- The summary keeps "your requests and intent, key technical concepts, files examined or modified with important code snippets, errors and how they were fixed, pending tasks, and current work."
- *Community source analysis* adds:
  - a 9-section structure: Primary Request and Intent · Key Technical Concepts · Files and Code Sections · Errors and Fixes · Problem Solving · All User Messages · Pending Tasks · Current Work · Optional Next Step
  - an `<analysis>` scratchpad stripped before insertion
  - a preamble "CRITICAL: Respond with TEXT ONLY. Do NOT call any tools"
  - `AUTOCOMPACT_BUFFER_TOKENS=13,000`, `MAX_OUTPUT_TOKENS_FOR_SUMMARY=20,000`
  - a circuit breaker after 3 consecutive auto-compact failures
  - a "session memory compaction" variant keeping 10K–40K tokens verbatim

**LangChain v1 `SummarizationMiddleware`** ([source](https://github.com/langchain-ai/langchain/blob/master/libs/langchain_v1/langchain/agents/middleware/summarization.py)). Its checklist prompt requires each section to be filled or marked "None":
- `## SESSION INTENT`
- `## SUMMARY` (including rejected options and why)
- `## ARTIFACTS` (file paths and changes; "prevents silent loss of artifact information")
- `## NEXT STEPS`

**deepagents** additionally offloads the evicted messages to `/conversation_history/{session_id}.md`, which makes summarization *restorable*. It also truncates large tool-call *arguments* in old messages (for example `write_file` bodies) at a separate threshold.

**OpenHands SDK `LLMSummarizingCondenser`** ([source](https://github.com/OpenHands/software-agent-sdk/blob/main/openhands-sdk/openhands/sdk/context/condenser/llm_summarizing_condenser.py)):
- `max_size=240` events, `keep_first=2`, optional `max_tokens`
- triggers on events, tokens, or an agent-issued condensation request
- on an event-count trigger it keeps `max_size//2`; on a token trigger it reduces to `max_tokens//2`; on a request it halves the view
- `hard_context_reset` retries up to 5 times with a 0.8x scaling factor
- the prompt ([`summarizing_system.j2`](https://github.com/OpenHands/software-agent-sdk/blob/main/openhands-sdk/openhands/sdk/context/condenser/prompts/summarizing_system.j2), named `summarizing_prompt.j2` until 2026-09-26,) tracks `USER_CONTEXT`, `TASK_TRACKING` (preserve task IDs), `COMPLETED`, `PENDING`, `CURRENT_STATE`, and for code `CODE_STATE`, `TESTS`, `CHANGES`, `DEPS`, `VERSION_CONTROL_STATUS`
- the blog reports 54% vs 53% SWE-bench Verified resolution and up to 2x lower per-turn cost

### 3.5 Anchored or iterative and hierarchical summaries

- **Factory anchored iterative summarization** ([compressing context](https://factory.ai/news/compressing-context), [evaluation](https://factory.ai/news/evaluating-compression)).
  - Two thresholds, **T_max** (fill line) and **T_retained** (drain line). When usage crosses T_max, summarize only the newly dropped span and merge it into a persistent summary anchored to a message, rather than regenerating it.
  - Required content: session intent, a high-level play-by-play, the artifact trail, and breadcrumbs (paths, function names).
  - A narrow gap means frequent small merges; a wide gap means rare, aggressive cuts. The goal is "minimize tokens per task, not per request."
  - Evaluation over 36,611 messages with recall, artifact, continuation, and decision probes, scored 0–5:

    | Method | Overall | Accuracy | Context awareness | Artifact trail | Completeness | Continuity | Instruction following |
    |---|---|---|---|---|---|---|---|
    | Factory | 3.70 | 4.04 | 4.01 | 2.45 | 4.44 | 3.80 | 4.99 |
    | Anthropic | 3.44 | 3.74 | 3.56 | 2.33 | 4.37 | 3.67 | 4.95 |
    | OpenAI | 3.35 | 3.43 | 3.64 | 2.19 | 4.37 | 3.77 | 4.92 |

    Compression ratios: 98.6%, 98.7%, and 99.3% respectively. Anthropic's SDK summaries were 7–12K characters.
- **MemGPT recursive summary:** at eviction, a new summary is built from (old summary + evicted messages).
- **Mastra Observational Memory** ([blog](https://mastra.ai/blog/observational-memory)).
  - An *Observer* compresses raw messages into dated, priority-tagged observations once messages reach 30K tokens.
  - A *Reflector* garbage-collects observations once they reach 40K.
  - The observation block is append-only, so each turn is a full cache hit until a reflection, which invalidates the cache but runs rarely.
  - Reports LongMemEval 84.23% (gpt-4o) and 94.87% (gpt-5-mini).
- **ACE's warning about iterative rewriting** ([arXiv:2510.04618](https://arxiv.org/html/2510.04618)). "Context collapse": a monolithic LLM rewrite shrank an AppWorld context from 18,282 tokens to 122 in one step, and accuracy fell from 66.7% to 57.1%, below the 63.7% no-adaptation baseline. Fix: itemized bullets with IDs, and **delta updates merged by non-LLM logic**. The same logic applies to long-running summaries: merge sections, don't regenerate them.

### 3.6 A consolidated summary schema

The schema below merges Codex, Claude Code, LangChain, OpenHands, Factory, and Anthropic's SDK prompt. Emit it as structured output so each field can be validated and merged incrementally.

```yaml
summary_v1:
  session_intent:        # verbatim-ish restatement of goal + success criteria
  user_constraints:      # preferences, prohibitions, clarifications (quote user)
  user_messages_digest:  # or keep last K user messages verbatim (Codex: 20k tok)
  plan: [{id, title, status: done|in_progress|pending|blocked}]   # preserve IDs
  decisions: [{decision, rationale, rejected_alternatives}]
  artifacts:             # weakest area in evals -> make it mechanical
    - {path, action: created|modified|deleted|read, summary, offload_ref}
  environment_state:     # branch, commit, running processes, env vars, versions
  errors_and_fixes: [{symptom, cause, fix, status}]   # keep failure signals
  discoveries:           # constraints learned, APIs, gotchas
  open_questions:
  next_step:             # single concrete next action tied to latest intent
  references:            # URLs, file paths, memory files, offload paths
```

Harness-side: fill `artifacts` and `environment_state` **deterministically** from the tool log (file edits, git) rather than trusting the LLM. That is the cheapest fix for the artifact-trail weakness.

### 3.7 Handoff notes and context resets

- **Anthropic long-running harnesses** ([effective harnesses](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)).
  - Compaction alone fails in two ways: agents are *over-ambitious* and run out mid-feature without notes, or later instances *declare victory prematurely*.
  - Fix: an initializer session writes `init.sh`, a progress file, and a **JSON feature list of 200+ features, each with `passes: false`** ("JSON… reduces inappropriate model edits compared to Markdown"), plus an initial git commit.
  - Every later session runs `pwd`, reads git log and progress, picks the top incomplete feature, verifies end to end, commits, and updates progress.
- **Prompting guide: "Starting fresh versus compacting."** "Claude's latest models are extremely effective at discovering state from the local filesystem… consider starting with a brand new context window rather than using compaction." Suggested boot instructions: "Review progress.txt, tests.json, and the git logs." Use JSON for structured state, freeform text for progress notes, and git for checkpoints ([best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)).
- **Harness-design article.** Resets were essential for Sonnet 4.5 because of context anxiety; Opus 4.5/4.6 could run continuously with compaction. Artifacts passed between planner, generator, and evaluator as files, including "sprint contracts." A full harness cost $200 over 6h vs a solo run at $9 over 20 minutes, for much higher quality.
- **Amp Handoff** ([ampcode.com/news/handoff](https://ampcode.com/news/handoff)) *replaced* compaction. The user states a goal for the next thread; a model extracts relevant context and files into an editable draft prompt. Rationale: "Whether that summary contains exactly what you think it should is up to the agent," and compaction "encourages" long, unfocused, multi-summary threads.
- **Codex token-budget mode:** a fresh context window plus re-rendered world state (see §3.4.2).

```python
def reset_with_handoff(agent, goal):
    note = agent.run_structured(HANDOFF_PROMPT, schema=summary_v1)   # or deterministic
    note.artifacts = artifact_log.export()                           # ground truth
    fs.write(".agent/handoff.json", note); git.commit("checkpoint")
    fresh = spawn_agent(system=agent.system, session_ctx=reload_from_disk())
    fresh.send(f"Resume task. Read .agent/handoff.json, progress.md, git log -20. "
               f"Verify current state with a smoke test before new work. Goal: {goal}")
    return fresh
```

### 3.8 Sub-agent context isolation as compression

- **Anthropic.** Sub-agents return "condensed summaries of 1,000–2,000 tokens" ([effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)).
  - The multi-agent research system (Opus 4 lead, Sonnet 4 workers) beat single-agent Opus 4 by **90.2%**; token usage explained 80% of performance variance; agents use about 4x chat tokens and multi-agent systems about 15x.
  - The lead saves its plan to memory because context "exceeds 200,000 tokens [and] will be truncated."
  - Workers write outputs to the filesystem to avoid a "game of telephone" ([multi-agent research](https://www.anthropic.com/engineering/multi-agent-research-system)).
- **Claude Code.** A research sub-agent loads its own CLAUDE.md, tools, and skills. None of its reads touch the parent context, and "only the subagent's final summary comes back" (about 420 tokens in the docs example). Forks inherit the parent context ([context window](https://code.claude.com/docs/en/context-window)).
- **Manus.** Two modes: *by communicating* (instructions only, for short tasks) or *by sharing memory* (full trajectory with the sub-agent's own tools and system prompt, for complex tasks). Sub-agent output is constrained to a schema with constrained decoding ("agent-as-tool").
- **Cognition** ([Don't build multi-agents](https://cognition.com/blog/dont-build-multi-agents)): "Share context, and share full agent traces"; "actions carry implicit decisions, and conflicting decisions carry bad results" (the Flappy Bird example).

**Design rule:** isolate *reads* (search, research, log triage, test runs) freely. Keep *writes* in one decision thread, or give workers the full trace plus a shared decision log.

### 3.9 Strategy comparison

| Strategy | Reversible | Cache impact | Extra LLM cost | Evidence | Use when |
|---|---|---|---|---|---|
| Truncate + spill-to-file | Yes | None (applied at admission) | 0 | Claude Code, deepagents, Manus | Always on |
| Observation masking / clear tool results | Yes if offloaded | One break per batch | 0 | JetBrains: ≈ summary quality, ~50% cost | First response to growth |
| Thinking clearing | No, but low value later | Break at clear point | 0 | Anthropic API | Long thinking-heavy loops |
| Sliding window | No | Break | 0 | OpenHands | Chatty, low-state tasks |
| LLM summary (full replace) | No (unless history offloaded) | Conversation layer rebuilt | 1 call (3–7% of cost) | OpenHands, Codex, Claude Code; +13–15% trajectory length | Masking has run out of room; >100 turns |
| Anchored / incremental summary | No | Smaller breaks | Smaller calls | Factory top scores | Very long sessions |
| Reset + handoff file | State in files/git | Fresh cache | 1 call or deterministic | Anthropic long-running harness, Amp | Task boundaries, context anxiety, multi-day work |
| Sub-agent isolation | Worker transcript kept | Separate caches | Up to 15x tokens | Anthropic +90.2% on research | Parallelizable reads |
| Provider-native compaction | Opaque (OpenAI) or text (Anthropic) | Handled by provider | Billed iteration | Vendor docs | Default when available |

### 3.10 Composite escalation pipeline

```python
class ContextPipeline:
    """Runs before every model call. Mirrors Claude Code's layering and
    Manus 'compact before summarize' and JetBrains hybrid."""
    def prepare(self, log, budget, now):
        view = log.view()                                  # derived, not mutated log
        used = budget.count(view)

        if cache_expired(now, log.last_response_at, ttl=budget.cache_ttl):
            view = self.masker.apply(view, aggressive=True)  # free: cache is cold anyway

        if used > budget.mask_trigger:                     # e.g. 60% of pre-rot limit
            view = self.masker.apply(view, keep_recent=5, min_reclaim=20_000)
            used = budget.count(view)

        if used > budget.compact_trigger:                  # e.g. pre-rot limit
            if self.provider.supports_native_compaction:
                return self.provider.request_with_compaction(view, budget.compact_trigger)
            if budget.at_task_boundary(log) and self.policy.prefer_reset:
                return self.resetter.reset(log)            # handoff + fresh window
            summary = self.summarizer.merge(log.summary, view.span_to_drop(),
                                            schema=summary_v1)      # anchored
            log.offload(view.span_to_drop())               # keep restorable
            view = view.replace_span_with(summary, keep_last_user_tokens=20_000)
            view = self.rehydrator.apply(view, recent_files=5, per_file=5_000,
                                         skills_total=25_000)
            log.record_compaction(summary)

        if used > budget.hard_limit:                       # emergency
            view = self.window.drop_oldest_until_fit(view, pin_first=2)
        return view
```

**Operational lessons:**
- Compact at natural breaks between tasks (Claude Code guidance).
- Add a circuit breaker for repeated compaction failures.
- Tell the model compaction exists, so it doesn't wrap up early.
- Warn the model before clearing, so it can save to memory first (Anthropic memory tool plus context editing).
- Expect quality to fall with repeated compactions ("Long conversations and multiple compactions can cause the model to be less accurate," per the Codex CLI warning).

---

## 4. Retrieval and progressive disclosure

### 4.1 Just-in-time context

Anthropic describes the pattern: "maintain lightweight identifiers (file paths, stored queries, web links)" and load them at runtime. Claude Code is the hybrid case: CLAUDE.md is loaded upfront, while `glob`/`grep` provide just-in-time retrieval, "bypassing stale indexing and complex syntax trees" ([effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)). The folder structure itself acts as metadata. The Agent SDK blog calls the agent's file and folder layout "a form of context engineering" ([Claude Agent SDK blog](https://claude.com/blog/building-agents-with-the-claude-agent-sdk)).

### 4.2 Agentic search vs vector RAG for code

- **Anthropic Agent SDK:** semantic search is "usually faster than agentic search, but less accurate, more difficult to maintain, and less transparent… we suggest starting with agentic search, and only adding semantic search if you need faster results or more variations."
- **Cursor** ([semsearch](https://cursor.com/blog/semsearch)): adding semantic search gave **+12.5%** average QA accuracy (6.5–23.5% by model), +0.3% code retention (+2.6% on codebases of 1,000+ files), and 2.2% fewer dissatisfied follow-ups. Their embedding model is trained on agent traces: which code *should* have been retrieved earlier. Conclusion: "the combination of these two leads to the best outcomes."
- **Letta:** a filesystem agent using `grep`, `search_files`, `open`, and `close` scored **74.0% on LoCoMo** (gpt-4o-mini) vs Mem0g's 68.5%. "Simpler tools are more likely to be in the training data" ([Letta benchmark](https://www.letta.com/blog/benchmarking-ai-agent-memory)).
- **Chroma Context-1:** retrieval as a multi-turn sub-agent that prunes its own context and returns ranked documents to a downstream reasoner.

**Toolkit stance:** a `Retriever` interface with `grep`/`glob`/`read` as the baseline. Add a pluggable semantic index (kept fresh through file watchers) as an extra tool, not as an automatic pre-fill. Automatic RAG pre-fill creates the distractor problem Chroma measured.

### 4.3 Progressive disclosure: skills, rules, and memory indexes

- **Agent Skills** ([Anthropic engineering](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)):
  - L1: `name` + `description` in the system prompt
  - L2: the full `SKILL.md` when relevant
  - L3+: bundled files read on demand
  - scripts *execute* without being loaded into context
  
  In Claude Code, the skill index costs about 450 tokens. Skills marked `disable-model-invocation: true` cost zero until a user invokes them. Invoked bodies survive compaction up to 5K/25K tokens, and truncation keeps the head, so "put the most important instructions near the top of SKILL.md" ([context window](https://code.claude.com/docs/en/context-window)).
- **Path-scoped rules** (`.claude/rules/*.md` with `paths:` globs) load when a matching file is read. Nested CLAUDE.md files load when their directory is touched. Both live in *message history*, so compaction summarizes them away; they reload only when their trigger fires again ([memory docs](https://code.claude.com/docs/en/memory)).
- **Memory index pattern:** `MEMORY.md` holds one line per memory and loads up to 200 lines / 25KB; topic files are read on demand. After each write, Claude Code checks the index against these limits and tells Claude to rewrite it if needed.

### 4.4 Large toolsets: deferral and tool search

- **The problem, measured** ([advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use)): five MCP servers with 58 tools cost about 55K tokens (GitHub: 35 tools, ~26K). Anthropic has seen about 134K tokens of tool definitions before optimization.
- **Tool search** ([docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool)):
  - variants: `tool_search_tool_regex_20251119` (Python regex, ≤200 characters) or `_bm25_` (natural language, ≤500 characters)
  - mark tools `defer_loading: true`, up to 10,000 deferred; every definition is still sent each request
  - a search returns `tool_reference` blocks (5 by default), which the API expands inline **after** the prefix, "so prompt caching is preserved"
  - keep the 3–5 most-used tools non-deferred; namespace tools by prefix (`github_`, `slack_`)
  - custom embedding search can return `tool_reference` from your own tool
  - results: ~85% fewer tokens; Opus 4: 49% → 74%; Opus 4.5: 79.5% → 88.1%
  - recommended when there are ≥10 tools or definitions exceed 10K tokens
- **Claude Code** defers MCP schemas by default. `ENABLE_TOOL_SEARCH=auto` loads schemas upfront only if they fit within 10% of the window.
- **Manus's counterpoint:** avoid "dynamic RAG-based tool definition fetching (breaks KV cache)". The append-only `tool_reference` design removes the cache objection, but not the risk that the model confuses tools it loaded earlier and that were later hidden. Manus instead keeps **fewer than 20 atomic functions** and exposes everything else through the sandbox (CLI utilities, including MCP-over-CLI, and Python packages). Many harnesses would do well to copy this "layered action space."
- **RAG-MCP:** retrieval before exposure, 3x the selection accuracy.

### 4.5 Tools as code: MCP code execution and programmatic tool calling

- **Code execution with MCP** ([Anthropic](https://www.anthropic.com/engineering/code-execution-with-mcp)): present MCP servers as a file tree of TypeScript wrappers (`servers/google-drive/getDocument.ts`). The agent lists and reads only what it needs, filters data in code, and only final results enter context: **150,000 → 2,000 tokens (98.7%)**. Also enables:
  - a `search_tools` utility with detail levels (name / description / full schema)
  - PII tokenization before data reaches the model
  - agents saving reusable functions as skills (`./skills/*.ts` + `SKILL.md`)
- **Programmatic tool calling** (`allowed_callers: ["code_execution_20250825"]`): average tokens 43,588 → 27,297 (−37%); internal knowledge retrieval 25.6% → 28.5%; GIA 46.5% → 51.2% ([advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use)).
- **Anthropic's order of adoption** ([manage tool context](https://platform.claude.com/docs/en/agents-and-tools/tool-use/manage-tool-context)):
  1. cache tool definitions from day one; a 25% write markup pays back on the second hit
  2. add tool search past about 20 tools
  3. add context editing once conversations run long
  4. add programmatic calling for repetitive chains of calls

---

## 5. Memory architectures catalog

### 5.1 Taxonomies

- **CoALA** ([arXiv:2309.02427](https://arxiv.org/abs/2309.02427)): working memory (the context window) plus long-term **episodic** (experiences), **semantic** (facts), and **procedural** (skills, code, prompts). Internal actions are retrieval, reasoning, and learning; external actions ground the agent in its environment.
- **LangMem** ([conceptual guide](https://langchain-ai.github.io/langmem/concepts/conceptual_guide/)):
  - semantic memory as *collections* (many documents, requiring reconciliation) or *profiles* (a single schema'd document, updated by replacement)
  - episodic memory as stored successful interactions (situation, reasoning, outcome)
  - procedural memory as optimized system prompts
  - formation either **in the hot path** (immediate, adds latency) or **in the background** ("subconscious", higher recall)
  - namespaces such as org → user → context
- **Mapping to harness scopes:**

| Memory type | Harness artifact | Loaded | Writer |
|---|---|---|---|
| Working | Context window view | Always | Harness |
| Procedural (instructions) | CLAUDE.md / AGENTS.md, rules | Session start / path trigger | Human (+ agent with approval) |
| Procedural (skills) | `skills/*/SKILL.md`, code libraries | Progressive | Human or agent |
| Semantic (user/project facts) | Memory files, profiles, KG | Index at start, bodies on demand | Agent (hot path or background) |
| Episodic | Transcripts, run logs, reflections | Search on demand | Harness (automatic) + reflector |

### 5.2 File-based memory

- **Claude Code** ([memory docs](https://code.claude.com/docs/en/memory)):
  - CLAUDE.md load order: managed policy → user (`~/.claude/CLAUDE.md`) → project (`./CLAUDE.md` or `.claude/CLAUDE.md`) → local (`CLAUDE.local.md`). Files are concatenated root-to-cwd, so "instructions closer to where you launched Claude are read last."
  - `@imports` go up to 4 levels deep. Claude Code reads CLAUDE.md, not AGENTS.md; interoperate with `@AGENTS.md` or a symlink.
  - **Auto memory** lives in `~/.claude/projects/<project>/memory/` with a `MEMORY.md` index and topic files. The frontmatter `type` is one of `user`, `feedback`, `project`, or `reference`. Claude "skips anything it can derive from the codebase" and anything already in CLAUDE.md.
  - A `modified` ISO-8601 timestamp is stamped into frontmatter on each write, which handles staleness. Memory is machine-local, shared across worktrees, and exempt from transcript cleanup.
  - Sub-agents don't get the parent's auto memory but can have their own.
- **Anthropic memory tool** (`memory_20250818`, [docs](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)):
  - runs client-side under `/memories` with commands `view` (directories to 2 levels; files with 6-width line numbers; >16K characters truncated), `create`, `str_replace` (must be unique), `insert`, `delete`, `rename` (no overwrite)
  - the API auto-injects: *"IMPORTANT: ALWAYS VIEW YOUR MEMORY DIRECTORY BEFORE DOING ANYTHING ELSE. MEMORY PROTOCOL: 1. Use the `view` command… ASSUME INTERRUPTION: Your context window might be reset at any moment…"*
  - security: canonicalize paths and reject `../` and `%2e%2e%2f`; cap file sizes; expire unused files; strip sensitive data
  - pairs with context editing (warnings before clearing) and compaction ("memory preserves the information that must survive summarization")
- **AGENTS.md** is the cross-vendor instruction file (Codex injects it as a world-state section).

### 5.3 MemGPT / Letta

- **MemGPT** ([arXiv:2310.08560](https://arxiv.org/html/2310.08560)):
  - main context = read-only system instructions + a fixed-size read/write *working context* + a FIFO message queue
  - external stores: **recall** (the full message DB) and **archival** (arbitrary text, searchable)
  - memory-pressure warning at 70%; at 100%, evict about 50% and fold it into a recursive summary
  - `request_heartbeat=true` chains function calls; retrieval results are paginated
- **Letta** (current): *core memory blocks* (label, value, character limit, description) pinned in the system prompt and edited by the agent; archival and recall search; hybrid vector/full-text search over messages.
  - **Letta Code** (Dec 2025, [blog](https://www.letta.com/blog/letta-code/)): the agent "rewrite[s] its system prompt (through memory blocks)"; `/init` researches the codebase to form memories; `/remember` triggers reflection; learned skills are markdown files managed in git.
  - **MemFS:** a git-tracked filesystem projection of all agent context (prompts, skills, memory) that background memory sub-agents modify concurrently ([Why memory isn't a plugin, Apr 2026](https://www.letta.com/blog/why-memory-isnt-a-plugin/)). The core argument: the harness decides what loads, what survives compaction, and how memory metadata is formatted, so "managing context, and therefore memory, is a core capability and responsibility of the agent harness."
  - **Mods** (Jun 2026) let agents change the harness itself: tools, commands, and how context is fed.
- **Sleep-time compute** ([arXiv:2504.13171](https://arxiv.org/abs/2504.13171)): pre-process context offline before queries arrive. About **5x** less test-time compute at equal accuracy on Stateful GSM-Symbolic and AIME, up to +13% / +18% accuracy when scaled, and 2.5x lower cost per query when amortized over related queries. Gains depend on how predictable the queries are. Harness analogue: idle-time memory consolidation, index building, and "dreaming" sub-agents.

### 5.4 Mem0

From [arXiv:2504.19413](https://arxiv.org/html/2504.19413):
- **Extraction** runs over (conversation summary S, last m=10 messages, new message pair) and produces candidate facts.
- **Update:** for each fact, retrieve the top s=10 similar memories; an LLM picks **ADD / UPDATE / DELETE / NOOP** through a tool call.
- **Mem0g** adds an entity/relation graph whose conflict detector *marks relationships invalid* rather than deleting them.
- LoCoMo LLM-judge scores: Mem0 66.88%, Mem0g 68.44%, full-context **72.90%**.
- p95 latency: 1.44s vs 17.12s for full context. Memory footprint: about 7K tokens (Mem0) and 14K (Mem0g) per conversation.
- Claims 26% relative improvement over OpenAI memory.
- **Caveat** ([Zep critique](https://blog.getzep.com/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/)): LoCoMo conversations (16–26K tokens by Zep's count; the original paper reports about 9K tokens and 300 turns over up to 35 sessions, [arXiv:2402.17753](https://arxiv.org/abs/2402.17753)) fit in context. Category 5 lacks ground truth. The benchmark doesn't test knowledge updates. Zep re-ran and reported 75.14%.

### 5.5 Zep / Graphiti temporal knowledge graph

From [arXiv:2501.13956](https://arxiv.org/html/2501.13956):
- **Three subgraphs:** *episodes* (raw messages or JSON, lossless), *semantic entities and edges* (extracted, deduplicated), and *communities* (clusters with summaries).
- **Bi-temporal edges:** `t_valid` / `t_invalid` on the event timeline, and `t'_created` / `t'_expired` on the ingestion timeline.
- **Contradictions:** an LLM compares new edges to related existing edges. On overlap, the old edge gets `t_invalid = new.t_valid`. History is kept, not deleted.
- **Retrieval:** cosine + BM25 + BFS, then reranking (RRF, MMR, episode mentions, node distance, cross-encoder). The context constructor renders facts with validity ranges.
- **Results:** DMR 94.8% vs MemGPT 93.4%. LongMemEval (gpt-4o) 71.2% vs 60.2% full-context (+18.5%), with context cut from 115K to 1.6K tokens and latency from 28.9s to 2.58s. Big gains on single-session preference (20.0 → 56.7) and temporal reasoning (45.1 → 62.4), but a **−17.7%** regression on single-session-assistant questions. Graph extraction loses what the *assistant* said.

### 5.6 A-MEM

([arXiv:2502.12110](https://arxiv.org/abs/2502.12110), NeurIPS 2025.) Zettelkasten-style notes with content, keywords, tags, contextual description, embedding, and links. New notes trigger link generation *and* "memory evolution": updating the context and tags of existing notes. Use it as a model for agent-curated semantic memory with backlinks.

### 5.7 Procedural and learned memory

- **Reflexion** ([arXiv:2303.11366](https://arxiv.org/abs/2303.11366)): verbal self-reflections kept in an episodic buffer across trials. HumanEval pass@1 91% vs GPT-4's 80%; AlfWorld +22%; HotPotQA +20%.
- **Voyager** ([arXiv:2305.16291](https://arxiv.org/abs/2305.16291)): a skill library of executable code indexed by description embeddings. 3.3x more unique items, 2.3x travel distance, tech-tree milestones up to 15.3x faster.
- **ACE (Agentic Context Engineering)** ([arXiv:2510.04618](https://arxiv.org/html/2510.04618), ICLR 2026). An evolving "playbook":
  - three roles: Generator → Reflector (≤5 refinement rounds) → Curator, which emits **delta bullets** (ID, helpful/harmful counters, content)
  - deltas are merged deterministically, then "grow-and-refine" dedups with embeddings, proactively or lazily
  - results: +10.6% on agents (AppWorld, matching the top production agent with a smaller open model), +8.6% on finance; latency −86.9%; KV-cache hit rate 91.8%
  - it avoids *brevity bias* and *context collapse*
- **Anthropic and Letta skills written by agents** (code execution with MCP; Letta Code skill learning) and Claude Code's `feedback` memory type are production forms of procedural memory.

### 5.8 Product memory behaviors

- **Claude app** ([claude.com/blog/memory](https://claude.com/blog/memory)): project-scoped memories, so client work and planning stay separate; a viewable and editable memory summary; incognito chats; import/export; search over past chats. Launched for Team/Enterprise on 2025-09-11 and Pro/Max on 2025-10-23.
- **ChatGPT** has two layers: explicit *saved memories* and implicit *reference chat history* (introduced 2025), with user controls to view and delete and a temporary-chat mode. *OpenAI's help page returned 403 during this research; details on capacity management and prioritization were not re-verified.*
- **Pattern:** product memory is scoped (per project), inspectable, editable by the user, and has an off switch. Adopt the same for harness memory.

### 5.9 Write policies, staleness, and conflicts

| Concern | Policy options (with source patterns) |
|---|---|
| *What* to write | Only non-derivable info: user prefs, corrections, decisions, external references (Claude Code auto memory types); skip what code or git already records |
| *When* to write | Hot path for explicit "remember X" and pre-clear warnings; background reflection after sessions or idle time (LangMem, Letta sleep-time); end-of-session progress updates (Anthropic multi-session pattern) |
| *How* to write | Deltas, not rewrites (ACE); ADD/UPDATE/DELETE/NOOP against the top-k similar entries (Mem0); `str_replace` edits over `create` overwrites (memory tool) |
| Organization | Index + topic files with hard size caps (200 lines / 25KB); one fact per bullet with IDs; namespaces (user / project / org) |
| Staleness | `modified` timestamps (Claude Code); access-time expiry (memory tool guidance); helpful/harmful counters for pruning (ACE); validity intervals (Graphiti) |
| Conflicts | Invalidate rather than delete (Graphiti, Mem0g); newest wins with provenance; show conflicts to the model with dates; periodic human review (`/memory`) |
| Safety | Path jails; PII stripping; approval for writes to shared instruction files; treat memory read back as data, not commands (prompt-injection persistence risk) |
| Compaction interplay | Re-inject the memory index after compaction; warn the model to save before clearing; record memory writes in the summary's `references` |

### 5.10 Memory benchmarks

- **LongMemEval** ([arXiv:2410.10813](https://arxiv.org/abs/2410.10813), ICLR 2025): 500 questions across five abilities: information extraction, multi-session reasoning, temporal reasoning, knowledge updates, abstention. The `_S` split has about 115K-token histories; `_M` is much larger (~500 sessions). The authors' retrieval optimizations are session decomposition, fact-augmented keys, and time-aware query expansion. Reported results: Zep 71.2% (gpt-4o), Mastra OM 84.23% (gpt-4o) / 94.87% (gpt-5-mini).
- **LoCoMo:** useful but saturated and flawed (see §5.4); a full-context baseline is competitive.
- **DMR** (from MemGPT) is near ceiling (≥93%).
- **Harness-relevant evaluations** that matter more for coding agents: probe-based compaction evaluation (Factory), SWE-bench cost/solve under context strategies (JetBrains), and multi-session feature-completion harnesses (Anthropic).

---

## 6. Design implications for a componentized harness toolkit

### 6.1 Principles

1. **Keep the log and the view separate.** Store an immutable, append-only event log (every message, tool call, full result, compaction, memory write). The model sees a *derived view*. Offloading and summarization never destroy data; OpenHands' `View`/`Condensation` events and deepagents' offloaded history work this way.
2. **Tag every item by volatility.** The prompt assembler orders segments by change frequency and places cache breakpoints for you.
3. **Change state with appended deltas.** Dynamic instructions (mode, permissions, budget, file changes) are appended fragments that supersede earlier ones (Codex world state, Claude Code `<system-reminder>`), not prefix edits.
4. **Prefer reversible strategies before lossy ones.** Offload, then mask, then summarize, then reset. Every lossy step records restore handles.
5. **Budgets are per model and set by evaluation.** Pre-rot, compaction trigger, and hard limits are profile data.
6. **Use provider-native features when available.** Implement a portable fallback for each, behind one interface.
7. **Memory is part of the harness,** with explicit write policies, provenance, scoping, and user inspectability.
8. **Treat cache hit rate, tokens per task, and trajectory length as first-class metrics.**

### 6.2 Core data model

```ts
type Volatility = "static" | "session" | "append" | "volatile";
type ItemKind = "system" | "tool_def" | "instruction" | "memory_index" | "user"
  | "assistant" | "thinking" | "tool_call" | "tool_result" | "reminder"
  | "summary" | "handoff" | "world_state_delta";

interface ContextItem {
  id: string; kind: ItemKind; role: "system" | "user" | "assistant" | "tool";
  content: ContentBlock[];            // provider-neutral blocks
  tokens?: number;                    // cached count per tokenizer
  volatility: Volatility;
  pinned?: boolean;                   // never masked/evicted (task statement, user constraints)
  pairedWith?: string;                // tool_call <-> tool_result, thinking <-> tool_call
  provenance: { turn: number; source?: string; tool?: string; createdAt: string };
  restore?: RestoreHandle;            // path/URL/log offset to rehydrate full content
  masked?: { placeholder: string; reason: "mask" | "truncate" | "clear" };
  supersedes?: string;                // world-state delta replacing an earlier item
}

interface EventLog {                   // append-only source of truth
  append(e: ContextItem | LogEvent): void;
  slice(from: number, to?: number): ContextItem[];
  offload(itemIds: string[]): RestoreHandle[];
  record(event: CompactionEvent | MemoryWriteEvent | CacheStatsEvent): void;
}

interface ContextView {                // what the model will see this turn
  items: ContextItem[]; segments: Segment[]; tokenCount: number;
}
```

### 6.3 Token budgeting

```ts
interface TokenCounter {               // provider tokenizer or count_tokens API; heuristic fallback (4 chars/tok)
  count(items: ContextItem[], opts?: { tools?: ToolDef[]; model: string }): Promise<number>;
}

interface ModelContextProfile {
  model: string;
  hardLimit: number;                   // advertised window (e.g., 1_000_000)
  preRotLimit: number;                 // eval-derived (e.g., 150_000–200_000)
  maskTrigger: number;                 // e.g., 0.6 * preRotLimit
  compactTrigger: number;              // e.g., preRotLimit (Anthropic default 150k)
  outputReserve: number;               // max_tokens + summary headroom (CC: 20k)
  minCacheablePrefix: number;          // 512 / 1024 / 2048 / 4096
  cacheTtls: ("5m" | "1h")[];
  nativeFeatures: {
    compaction?: "anthropic_compact_20260112" | "openai_responses_compact";
    toolClearing?: boolean; thinkingClearing?: boolean; toolSearch?: boolean;
    contextAwarenessTags?: boolean; taskBudgets?: boolean; prefill?: boolean;
  };
}

interface TokenBudget {
  profile: ModelContextProfile;
  used(view: ContextView): number;
  remaining(view: ContextView): number;
  pressure(view: ContextView): "ok" | "mask" | "compact" | "emergency";
  taskBudget?: { total: number; spent: number };  // agentic-loop budget across compactions
}
```

### 6.4 Prompt assembly and caching

```ts
interface Segment {
  name: "tools" | "system" | "session" | "history" | "tail";
  volatility: Volatility;
  items: ContextItem[];
  breakpoint?: { ttl: "5m" | "1h" };   // planner-assigned
}

interface PromptAssembler {
  assemble(input: {
    tools: ToolRegistryView; system: SystemPromptParts; session: SessionContext;
    history: ContextView; tail: ContextItem[]; profile: ModelContextProfile;
  }): ProviderRequest;                 // deterministic serialization (sorted keys, stable ids)
  lintStability(prev: ProviderRequest, next: ProviderRequest): StabilityReport; // diff prefixes
}

interface CacheBreakpointPlanner {    // ≤4 breakpoints; 20-block lookback; min prefix size
  plan(segments: Segment[], profile: ModelContextProfile): Segment[];
}

interface SystemPromptParts {         // static sections, rendered with XML/Markdown headers
  identity: string; policies: string; toolGuidance: string; outputContract: string;
  skillIndex: string;                  // L1 progressive-disclosure metadata
  contextNotice: string;               // "your context will be compacted; don't stop early"
}

interface WorldStateSection<S> {       // Codex-style dynamic state
  id: string;
  snapshot(): S;
  renderFull(): ContextItem;           // used after compaction/reset
  renderDiff(prev: S | undefined): ContextItem | null;  // appended "replaces previous" fragment
}

interface ReminderInjector {           // todo recitation, file-changed notices, budget warnings
  collect(state: HarnessState): ContextItem[];   // volatility: "volatile" or "append"
}
```

**Stability linting** is cheap and catches the most common cost regressions:
- warn if any byte in the `tools`, `system`, or `session` segment changed between consecutive turns without an explicit `invalidate` reason
- log `cache_read / total_input` per turn
- alert when the rolling hit rate drops below a threshold (for example 80%)

### 6.5 Context strategies

```ts
interface ContextStrategy {            // composable pipeline stage
  name: string;
  appliesAt: "admission" | "pre_request" | "post_response" | "idle";
  apply(ctx: StrategyContext): Promise<StrategyResult>;
}
interface StrategyContext {
  log: EventLog; view: ContextView; budget: TokenBudget; provider: ProviderAdapter;
  memory: MemoryStore; artifacts: ArtifactStore; clock: Clock; cacheState: CacheState;
}
interface StrategyResult {
  view: ContextView; invalidatesFrom?: Segment["name"]; events: LogEvent[];
  handoff?: HandoffNote;               // when the strategy ends this context window
}

interface ContextPipeline { stages: ContextStrategy[]; run(ctx: StrategyContext): Promise<StrategyResult>; }
```

Built-in strategies map to the catalog:

| Component | Implements | Key config (defaults informed by sources) |
|---|---|---|
| `OutputTruncator` / `Offloader` | §3.1 | `inlineChars=30_000`, `errorHeadTailChars=10_000`, `previewChars=2_000`, `evictTokens=20_000` |
| `ObservationMasker` | §3.2 | `keepRecent=5` (CC) / `window=10 turns` (JetBrains), `minReclaimTokens=20_000`, `excludeTools`, `onCacheExpired="aggressive"` |
| `ThinkingClearer` | §3.2 | `keepTurns` or `"all"` |
| `SlidingWindow` | §3.3 | `pinFirst=2`, `maxEvents` |
| `Summarizer` (full or anchored) | §3.4–3.6 | `schema=summary_v1`, `keepLastUserTokens=20_000`, `model` (can be cheaper), `mergeMode="anchored"`, `offloadDropped=true` |
| `Rehydrator` | §3.4.2 | `recentFiles=5`, `perFileTokens=5_000`, `skillsPerTokens=5_000`, `skillsTotal=25_000`, re-render world state and memory index |
| `ContextResetter` | §3.7 | `trigger="task_boundary" \| "anxiety" \| "budget"`, `handoffSchema`, boot checklist |
| `SubagentIsolator` | §3.8 | `mode="communicate" \| "share_memory"`, `returnSchema`, `maxReturnTokens=2_000` |
| `NativeCompaction` | §3.4.1 | Anthropic `compact_20260112` (trigger ≥50K, `pause_after_compaction`), OpenAI `compact_threshold` |
| `NativeContextEditing` | §3.2 | `clear_tool_uses_20250919` with `clear_at_least` |

```ts
interface Compactor {
  kind: "reversible" | "lossy";
  estimate(view: ContextView, budget: TokenBudget): { reclaimTokens: number; cacheBreakAt?: number; llmCost?: number };
  compact(ctx: StrategyContext, opts?: { focus?: string }): Promise<StrategyResult>;
}

interface SummarySchema<T> { jsonSchema: object; render(t: T): string; merge(prev: T | null, delta: T): T; }

interface HandoffNote { summary: unknown; artifacts: ArtifactRecord[]; progressFile?: string;
  bootInstructions: string[]; verification?: string[] }
```

The `estimate()` method lets the pipeline pick the cheapest compactor that reaches the target, following Anthropic's `clear_at_least` logic: don't break the cache unless the reclaim is worth it.

### 6.6 Tools, retrieval, and disclosure

```ts
interface ToolRegistry {
  core(): ToolDef[];                                 // <~20 atomic, never removed mid-session
  deferred(): ToolDef[];                             // defer_loading / client-side stubs
  search(query: string, k?: number): ToolReference[]; // regex | bm25 | embeddings
  mask(state: HarnessState): ToolMask;               // allowed subset per state machine
}
interface ToolMask {                                  // enforcement per provider capability
  enforce: "allowed_tools" | "constrained_decoding" | "prefill_prefix" | "reject_and_explain";
  allowed: string[] | { prefix: string };
}
interface Retriever {                                // agentic first, semantic optional
  grep(p: string, o?: object): Promise<Hit[]>; glob(p: string): Promise<string[]>;
  read(path: string, range?: [number, number]): Promise<string>;
  semantic?(q: string, k: number): Promise<Hit[]>;
}
interface SkillCatalog {                             // progressive disclosure L1/L2/L3
  index(): { name: string; description: string }[];  // goes into system segment
  load(name: string): ContextItem;                   // appended as message, head-truncatable
}
interface InstructionLoader {                        // CLAUDE.md/AGENTS.md hierarchy + path rules
  atSessionStart(cwd: string): ContextItem[];
  onFileAccess(path: string): ContextItem[];         // nested/path-scoped rules, appended
}
```

### 6.7 Memory

```ts
type MemoryType = "semantic" | "episodic" | "procedural" | "user" | "feedback" | "project" | "reference";

interface MemoryRecord {
  id: string; type: MemoryType; scope: { org?: string; user?: string; project?: string; agent?: string };
  content: string; keywords?: string[]; links?: string[];     // A-MEM style
  provenance: { sessionId: string; turn?: number; author: "agent" | "human" | "reflector"; evidence?: string[] };
  createdAt: string; modifiedAt: string; lastAccessedAt?: string;
  validFrom?: string; validTo?: string;                        // Graphiti-style validity
  supersededBy?: string; counters?: { helpful: number; harmful: number };  // ACE
}

interface MemoryStore {
  index(scope: Scope, limits: { lines?: number; bytes?: number }): string;  // MEMORY.md-like
  get(id: string): Promise<MemoryRecord | null>;
  search(q: string, o: { scope: Scope; types?: MemoryType[]; k?: number; asOf?: string }): Promise<MemoryRecord[]>;
  apply(ops: MemoryOp[]): Promise<void>;                        // ADD/UPDATE/INVALIDATE/DELETE/NOOP
}
type MemoryOp = { op: "ADD"; rec: MemoryRecord } | { op: "UPDATE"; id: string; patch: Partial<MemoryRecord> }
  | { op: "INVALIDATE"; id: string; at: string; by?: string } | { op: "DELETE"; id: string } | { op: "NOOP" };

interface MemoryPolicy {
  shouldWrite(candidate: CandidateFact, ctx: { derivableFromRepo: boolean; inInstructions: boolean }): boolean;
  reconcile(candidate: CandidateFact, similar: MemoryRecord[]): MemoryOp[];   // LLM or rules
  hotPathTriggers: ("explicit_remember" | "pre_clear_warning" | "user_correction")[];
  background: { onSessionEnd: boolean; onIdleMinutes?: number };            // sleep-time
  retention: { expireUnaccessedDays?: number; maxBytesPerFile?: number };
  safety: { pathJail: string; piiFilter: boolean; requireApprovalFor: MemoryType[] };
}

interface Reflector {                  // Reflexion/ACE: trajectories -> procedural deltas
  reflect(trajectory: ContextItem[], outcome: Outcome): Promise<PlaybookDelta[]>;
}
interface Playbook { bullets: { id: string; text: string; helpful: number; harmful: number }[];
  merge(deltas: PlaybookDelta[]): void; refine(dedupThreshold: number): void; }
```

Backends: filesystem (Claude Code style, git-versionable), the Anthropic `memory_20250818` handler adapter, a vector store, or a temporal graph (Graphiti-like). The memory index goes in the `session` segment. Retrieved records go into appended messages. Writes during a session go to disk plus an appended reminder, so the cache is preserved.

### 6.8 Provider adapter capability matrix

| Capability | Anthropic | OpenAI Responses | Gemini | Self-hosted (vLLM/SGLang) | Fallback |
|---|---|---|---|---|---|
| Prefix caching | Explicit/auto breakpoints, 5m/1h | Automatic ≥1,024, `prompt_cache_key` | Implicit (2.5+), explicit `cachedContents` | Prefix caching + session routing | — |
| Native compaction | `compact_20260112` | `compact_threshold`, `/responses/compact` (opaque) | — | — | `Summarizer` |
| Tool result clearing | `clear_tool_uses_20250919` | — | — | — | `ObservationMasker` |
| Tool deferral | `defer_loading` + tool search | — (use `allowed_tools`) | — | — | Client-side search tool + append definitions |
| Tool masking | `tool_choice` (breaks msg cache); no last-turn prefill on 4.6+ | `allowed_tools` | function-calling config | Logit masking / prefill | Reject-and-explain |
| Budget signal | Context awareness tags (Sonnet/Haiku), task budgets (Opus 4.7+) | — | — | — | `ReminderInjector` budget warning |
| Memory tool | `memory_20250818` (client-executed) | — | — | — | `MemoryStore` tools |

### 6.9 Hooks, telemetry, and evaluation

- **Lifecycle hooks:** `PreCompact` / `PostCompact` (Codex, Claude Code), `SessionStart{source: startup|resume|compact}` for re-injection, `InstructionsLoaded`, `PreClear` (warn the model to save to memory), `OnMemoryWrite`.
- **Metrics per turn:** `cache_read`, `cache_write`, uncached input, hit rate, context tokens by segment, compaction events (before/after tokens, summary tokens, cost including `usage.iterations`), masked tokens reclaimed, tool-result sizes, re-fetches of offloaded artifacts (a sign of over-compression), trajectory length.
- **Built-in evaluations:**
  1. *Compaction probes* (Factory): after compaction, ask recall, artifact, continuation, and decision questions graded against the pre-compaction transcript.
  2. *Needle-in-trajectory*: plant a fact early in a long session and test after N compactions.
  3. *Strategy A/B* on your task suite: solve rate, $ per task, turns (JetBrains method).
  4. *Model-strength sweep*: "If performance doesn't improve with stronger models, your harness may be hobbling the agent" (Manus via Lance Martin).

### 6.10 Default recipe (starting point)

1. Anthropic-style layout with ≤20 core tools, deferred everything else, and a static system prompt with a context-compaction notice and a skill index.
2. Session segment: instruction hierarchy + memory index (≤200 lines/25KB); no clock, no git status.
3. Admission: truncate or spill tool outputs over 30K characters (errors as head+tail).
4. Pre-request: if the cache has expired, mask aggressively; at 60% of pre-rot, mask observations keeping the 5 most recent, only when ≥20K tokens are reclaimable.
5. At the pre-rot limit: use native compaction if available; else anchored `summary_v1` + last 20K tokens of user messages + rehydrate (5 files × 5K, skills 25K) + offload dropped spans.
6. At a task boundary or on repeated compactions (≥2–3): reset with a handoff file plus progress/tests JSON plus a git checkpoint.
7. Sub-agents for searches and reads, returning ≤2K-token structured results; writes stay single-threaded.
8. Memory: hot-path writes on explicit request and pre-clear warnings; background reflection at session end with deltas, invalidation instead of deletion, and `modified` timestamps.

### 6.11 Anti-patterns checklist

- Timestamps, request IDs, or random ordering in system or session segments.
- Adding or removing tool definitions mid-session, or mutating tool descriptions per turn.
- Rewriting earlier tool results in place (e.g., "updated file view") instead of appending a change notice.
- Summarizing before offloading, which makes loss irreversible.
- Letting the LLM reconstruct the artifact list instead of deriving it from the tool log.
- Dropping error observations, which hides failure signals and lengthens trajectories.
- Automatic RAG pre-fill of top-k chunks into every turn (distractors).
- Parallel writer sub-agents without a shared decision log.
- Monolithic memory or playbook rewrites (context collapse).
- Decrementing budget counters inside the cached prefix.
- Parallel fan-out before the shared prefix has been cached.

---

## 7. Open questions

1. **Per-model pre-rot calibration.** No standard benchmark measures *agentic* effective context: accuracy on a decision that depends on a turn-k observation after N tokens of tool noise. A harness toolkit could ship one (needle-in-trajectory with lexical-overlap control, in the spirit of NoLiMa).
2. **Do 1M-native models make aggressive compaction obsolete?** Claude Code compacts Sonnet 5 / Opus 4.7+ at about 967K by default, while Manus and others hold 128–200K. The quality-vs-cost frontier at 200K–900K for current models is not publicly measured. Chroma-style degradation and latency still apply.
3. **Masking vs summarization at frontier scale.** JetBrains' results use Qwen3 and Gemini 2.5 Flash on SWE-bench. Replications on Opus/GPT-5-class models and on non-coding long-horizon tasks (research, ops) are missing.
4. **Opaque vs legible compaction.** OpenAI's encrypted compaction scores slightly lower on Factory's probes but may carry reasoning state. Anthropic's is readable text. How do you audit, merge, or migrate opaque state across providers or models?
5. **How to measure summary fidelity online.** Probe evaluations are offline. Can a harness detect harmful loss in production, for example from re-fetch rates of offloaded artifacts, repeated failed actions, or contradictions with earlier decisions?
6. **Tool masking on models without prefill.** With Claude 4.6+ rejecting last-turn prefill and `tool_choice` changes breaking message-level caching, what is the best cache-neutral way to constrain the action space on Anthropic: tool search plus reject-and-explain, or state-machine sub-agents?
7. **Few-shot diversity vs cache stability.** Manus recommends structured variation, while caching requires byte stability. The practical boundary (vary only new appended items?) is untested.
8. **Memory write policy quality.** Few benchmarks test *knowledge updates, contradictions, and staleness* under agentic use (LongMemEval partially does). Invalidation-based stores (Graphiti) regress on assistant-authored facts. What schema captures both user facts and agent commitments?
9. **Prompt-injection persistence.** Agent-written memory and skills turn one-time injections into persistent ones. Provenance, approval gates, and quarantine policies for self-modifying procedural memory (ACE playbooks, Letta Mods, auto-saved skills) are immature.
10. **Sleep-time and background consolidation economics.** When does idle-time processing (memory consolidation, index building, pre-computing likely queries) pay off for coding agents, given sleep-time compute's dependence on query predictability?
11. **Sub-agent return formats.** What schema for 1–2K-token worker results best keeps the implicit decisions Cognition worries about, without flooding the orchestrator?
12. **Context anxiety as a moving target.** Behavior changed between Sonnet 4.5 and Opus 4.5. Harness defaults (reset vs compact, whether to show budgets) likely need per-model policy switches and regression tests, not global rules.

---

### Key sources (quick index)

- Anthropic: [Effective context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) · [Context editing](https://platform.claude.com/docs/en/build-with-claude/context-editing) · [Compaction](https://platform.claude.com/docs/en/build-with-claude/compaction) · [Memory tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool) · [Prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) · [Context windows](https://platform.claude.com/docs/en/build-with-claude/context-windows) · [Task budgets](https://platform.claude.com/docs/en/build-with-claude/task-budgets) · [Tool search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool) · [Advanced tool use](https://www.anthropic.com/engineering/advanced-tool-use) · [Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp) · [Effective harnesses](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) · [Harness design](https://www.anthropic.com/engineering/harness-design-long-running-apps) · [Multi-agent research](https://www.anthropic.com/engineering/multi-agent-research-system) · [Writing tools](https://www.anthropic.com/engineering/writing-tools-for-agents) · [Skills](https://www.anthropic.com/engineering/equipping-agents-for-the-real-world-with-agent-skills)
- Claude Code docs: [memory](https://code.claude.com/docs/en/memory) · [context window](https://code.claude.com/docs/en/context-window) · [prompt caching](https://code.claude.com/docs/en/prompt-caching) · [model config](https://code.claude.com/docs/en/model-config) · [tools reference](https://code.claude.com/docs/en/tools-reference)
- OpenAI: [Compaction](https://developers.openai.com/api/docs/guides/compaction) · [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching) · [Codex source](https://github.com/openai/codex)
- Google: [Gemini caching](https://ai.google.dev/gemini-api/docs/caching)
- Manus: [Context engineering blog](https://manus.im/blog/Context-Engineering-for-AI-Agents-Lessons-from-Building-Manus) · [Lance Martin notes](https://rlancemartin.github.io/2025/10/15/manus/) · [ZenML webinar summary](https://www.zenml.io/llmops-database/context-engineering-for-production-ai-agents-at-scale)
- Research: [Context Rot](https://www.trychroma.com/research/context-rot) · [Context-1](https://www.trychroma.com/research/context-1) · [NoLiMa](https://arxiv.org/abs/2502.05167) · [RULER](https://arxiv.org/abs/2404.06654) · [Lost in the Middle](https://arxiv.org/abs/2307.03172) · [Complexity Trap](https://arxiv.org/html/2508.21433) · [ACE](https://arxiv.org/html/2510.04618) · [MemGPT](https://arxiv.org/html/2310.08560) · [Sleep-time compute](https://arxiv.org/abs/2504.13171) · [Mem0](https://arxiv.org/html/2504.19413) · [Zep](https://arxiv.org/html/2501.13956) · [A-MEM](https://arxiv.org/abs/2502.12110) · [LongMemEval](https://arxiv.org/abs/2410.10813) · [LoCoMo](https://arxiv.org/abs/2402.17753) · [RAG-MCP](https://arxiv.org/abs/2505.03275) · [CoALA](https://arxiv.org/abs/2309.02427) · [Reflexion](https://arxiv.org/abs/2303.11366) · [Voyager](https://arxiv.org/abs/2305.16291)
- Industry: [Factory evaluation](https://factory.ai/news/evaluating-compression) · [Factory compressing context](https://factory.ai/news/compressing-context) · [OpenHands condensation](https://www.openhands.dev/blog/openhands-context-condensensation-for-more-efficient-ai-agents) · [OpenHands SDK condenser](https://github.com/OpenHands/software-agent-sdk/tree/main/openhands-sdk/openhands/sdk/context/condenser) · [LangChain summarization middleware](https://github.com/langchain-ai/langchain/blob/master/libs/langchain_v1/langchain/agents/middleware/summarization.py) · [deepagents](https://github.com/langchain-ai/deepagents) · [Cursor semsearch](https://cursor.com/blog/semsearch) · [Cognition](https://cognition.com/blog/dont-build-multi-agents) · [Amp handoff](https://ampcode.com/news/handoff) · [Letta memory benchmark](https://www.letta.com/blog/benchmarking-ai-agent-memory) · [Letta: memory isn't a plugin](https://www.letta.com/blog/why-memory-isnt-a-plugin/) · [Mastra observational memory](https://mastra.ai/blog/observational-memory) · [Zep on Mem0/LoCoMo](https://blog.getzep.com/lies-damn-lies-statistics-is-mem0-really-sota-in-agent-memory/) · [Breunig: how contexts fail](https://www.dbreunig.com/2025/06/22/how-contexts-fail-and-how-to-fix-them.html) · [Compaction comparison gist](https://gist.github.com/badlogic/cd2ef65b0697c4dbe2d13fbecb0a0a5f)
