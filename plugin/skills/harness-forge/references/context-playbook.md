# Context playbook

## Facts that shape every choice
- **Effective context is much smaller than advertised.**
  - RULER: only half of models hold up at 32K.
  - NoLiMa: 11 of 13 models fall below 50% of baseline at 32K.
  - Chroma "context rot": all 18 models degrade as input grows.

  Production "pre-rot" budgets range from 128–200K (Manus) up to ~967K (Claude Code on 1M models).
- **Cache hit rate is the main cost lever.**
  - Agents run about 100:1 input:output tokens (Manus).
  - Cached reads cost about 0.1× (0.025× on Claude Fable 5.1).
  - Anything that edits the prefix rebuilds the cache.
- **Current Claude models bind thinking blocks to the exact conversation prefix.** Editing or deleting earlier turns invalidates them (hard 400 errors on newer accounts). Harnesses must be append-only.
- **Observation masking ≈ LLM summarization in solve rate at ~half the cost** (JetBrains, SWE-bench Verified). Summaries lengthened trajectories 13–15%.
- **Summaries lose the artifact trail.** All vendors scored 2.2–2.5/5 on it in Factory's probes, so the harness should record files and commands deterministically.

## harness-forge model: epochs
The transcript is append-only within an epoch. A context strategy may return **seed messages** for a new epoch:
- the original task, verbatim
- later user messages, verbatim
- a summary or handoff note
- the harness-recorded artifacts, todo and goal state
- optionally, rehydrated recent files

Thinking blocks are stripped from carried-over turns, and read-before-edit state is cleared, so the agent re-reads files before editing them.

## Strategies
| Strategy | Reversible | Cost | Use when |
|---|---|---|---|
| (admission) truncate + spill tool output to `.harness/spill/` | yes | 0 | always on (default 60K chars; profiles lower to 20–30K) |
| `mask` | yes (offloaded to `.harness/offload/`) | 0 LLM calls, one cache rebuild | first response to growth; tool-heavy work |
| `summarize` | no | 1 call (reuses cached prefix) | masking isn't enough; long reasoning-heavy sessions |
| `handoff` | via files | agent writes the note at ~85% of trigger | long autonomous runs; models with context anxiety; natural task boundaries |
| `escalating` (default) | mixed | mask → summarize → handoff after N compactions → sliding window | most long sessions |
| `sliding` | no | 0 | emergency only |
| `anthropic-native` | provider-side | billed iteration | Anthropic models when you prefer server-side compaction (`compact_20260112`, trigger ≥ 50K) / tool-result clearing |

## Default thresholds (`src/context/profiles.ts`, override with `context.with.profile`)
| Model | window | pre-rot budget | mask at | compact at |
|---|---|---|---|---|
| claude-fable-5 / mythos-5 | 1M | 400K | 60% | 100% |
| claude-opus-5 / opus-5-5 | 1M | 300K | 60% | 100% |
| claude-opus-4-6+ / sonnet-4-6+ | 1M | 200K | 60% | 100% |
| older claude-opus-4 / sonnet-4 | 200K | 120K | 60% | 100% |
| claude-haiku-5-5 | 1M | 200K | 60% | 100% |
| claude-haiku-4-5 | 200K | 120K | 60% | 100% |
| gpt-5 family | 400K | 200K | 60% | 100% |
| unknown | 200K | min(60% window, 160K) | 60% | 100% |

Masking waits until ≥20K tokens are reclaimable, so the cache isn't rebuilt for small gains, and it keeps the 5 most recent results. Summaries keep the last 20K tokens of user messages verbatim and rehydrate up to 3 recently modified files (≤5K tokens each).

## Cache-friendly prompt rules (enforced by the core)
- The system prompt and tool list are frozen per epoch, and tools are sorted by name. Plugin system sections have a deterministic order.
- Never put timestamps, run ids or other volatile values in the system prompt. Append them as reminders instead.
- Reminders, verifier feedback and steering are **appended** after tool results in the same user message, never spliced into earlier turns.
- Don't switch models mid-epoch unless recovering (a switch invalidates the cache). Use subagents for cheaper models.
- Side calls (summaries, judges) that reuse `session.buildRequest()` plus an appended instruction hit the parent's cache.
- Parallel fan-out over a shared prefix: let the first request warm the cache before firing the rest.
- Watch `cache hit rate` in the run report. A sudden drop means something is rewriting the prefix.

## Retrieval & disclosure
- Prefer agentic search (grep/glob/read with paging) for code. It is exact, always fresh, and needs no index. Add semantic search only when grep can't find things.
- Use progressive disclosure: skills list names and descriptions, load bodies on demand, and bundled files as needed.
- Large toolsets (>10 tools or >10K tokens of definitions): tool search/deferral (Anthropic: −85% tokens), MCP tool filtering, or tools exposed as code.
- Subagents as compression: workers read broadly and return ≤2K-token summaries, with full text spilled to files. Writes stay in one thread.

## Memory across sessions
- Use file-based memory (`MEMORY.md` index + typed topic files). Write when the user explicitly asks, when a user correction reveals a lasting preference, or before a context reset. Don't store what the repo already records.
- Use plan, progress and decision files for task state. Handoff notes are for the next epoch or episode, not long-term memory.
- Avoid monolithic memory rewrites ("context collapse", ACE). Update individual items and invalidate stale ones instead of regenerating everything.
