# Production Agent Harness Internals: How the Best Coding Agents Actually Work (Sept 2026)

> **Update 2026-10-11:** Terminal-Bench has since moved to versions 3.0 and 4.0, Claude Code changed its hook and permission defaults, and new models shipped. See [09-updates-2026-10.md](09-updates-2026-10.md) for what changed and which sections it affects.

Research date: 2026-09-14. Scope: Claude Code / Claude Agent SDK / Managed Agents, OpenAI Codex CLI, Gemini CLI, opencode, Amp, Cline/Roo/Kilo, Cursor, Aider, OpenHands, SWE-agent/mini-swe-agent, Goose, Factory Droid, Devin/Windsurf, Warp, Kiro, Jules, Copilot.

Method: primary sources wherever possible — official docs (Claude Code docs pulled as raw `.md` from `code.claude.com/docs/en/*.md`), source code at `main` (shallow clones of openai/codex @5b1d656, gemini-cli, opencode, aider, OpenHands software-agent-sdk, SWE-agent, mini-swe-agent, goose, cline, Roo-Code, kilocode), engineering blogs, cookbooks and papers. Caveats: (1) most quantitative claims are vendor-reported on internal benchmarks; (2) several model names (Opus 4.8/5, Sonnet 5, Fable 5.x, GPT-5.5/5.6, GPT-6 Astra) post-date my training data and are reported as the sources state them; (3) Claude Code prompt text is quoted from the third-party Piebald-AI extraction of the shipped binary (https://github.com/Piebald-AI/claude-code-system-prompts, tracked to v2.1.270), not from Anthropic docs; (4) harness constants change monthly — several "well known" values (Gemini compression at 0.7, opencode pruning on by default, Codex `on-failure`, Claude Code TodoWrite always-on) are already stale.

---

## 1. Executive summary

1. **The core loop is commoditized; the value is in the edges.** Every production harness runs the same loop — sample → execute tool calls → append results → repeat until a text-only response (Claude Agent SDK `AssistantMessage/UserMessage/ResultMessage`; Codex `Submission/Op` → `Event/EventMsg`, Session → Task → Turn; OpenHands Action/Observation events). Differentiation lives in: context assembly and cache layout, tool/edit ergonomics, context-overflow policy, permissioning/sandboxing, sub-agent orchestration, and per-model tuning.

2. **Harness scaffolding is being deleted as models improve — design for removability.** Claude Code turned `TodoWrite`/Task tools off by default for models newer than Opus 4.7/Sonnet 4.6 ("the tools' definitions and reminders take up context"), removed Glob/Grep on macOS/Linux in favor of Bash with embedded `bfs`/`ugrep`, and relaxed read-before-edit for newer models. Amp removed TODOs for Opus 4.5. Anthropic's long-running harness dropped its sprint decomposition when moving to Opus 4.6. Gemini CLI turned its next-speaker check off by default. Anthropic: "Every component in a harness encodes an assumption about what the model can't do on its own, and those assumptions are worth stress testing."

3. **Harness and model are co-trained, so tools must match the training distribution.** OpenAI: use `apply_patch` "to match the training distribution"; freeform (Lark-grammar) `apply_patch` "decreased apply_patch failure rates by 35%" ([GPT-5.1 prompting guide](https://cookbook.openai.com/examples/gpt-5/gpt-5-1_prompting_guide)). opencode and Cline route GPT models to `apply_patch` and Claude to `str_replace`-style edit. opencode ships per-provider system prompts (`anthropic.txt`, `codex.txt`, `gemini.txt`, `beast.txt`...). Cursor's Composer and Cognition's SWE-1.5 are RL-trained inside their production harness. Factory: "one provider's model is designed to use FIND_AND_REPLACE style operations, while another prefers V4A diff formats". A toolkit needs a first-class **model profile** (prompt + tools + edit format + reminders + thresholds).

4. **Harness quality moves benchmarks by double digits with a fixed model.** LangChain lifted gpt-5.2-codex on Terminal-Bench 2.0 from 52.8% to 66.5% via harness-only changes (self-verification loop, pre-completion checklist middleware, loop detection, reasoning "sandwich", environment discovery). Factory's Droid (Opus 4.1) scored 58.8% vs Claude Code+Opus 43.2% on Terminal-Bench v0.1.1. Infra alone moves scores: Terminal-Bench 2.0 +6 pp from 1x to uncapped container resources (Anthropic). Counterpoint: a 10-task pilot had bash-only mini-swe-agent matching or beating native harnesses (weak evidence).

5. **Context is the scarce resource; the winning pattern is "lightweight identifiers + just-in-time loading + spill to files".** Deferred tool schemas (Claude `ToolSearch`, Anthropic Tool Search: 85% token cut, Opus 4 49%→74%), MCP-as-files (Cursor −46.9% tokens; Anthropic 150K→2K on an example), skills with progressive disclosure (1% of context budget for listings), large tool outputs written to files with a preview (Claude Code >30K chars; Managed Agents >100K chars; Cursor; opencode 2000 lines/50KB).

6. **Context overflow handling is a stack, not a single feature:** (a) tool-result clearing/masking first (cheap, cache-friendly; JetBrains research: observation masking "halves cost... while matching" LLM summarization on SWE-bench Verified); (b) structured summarization with rehydration (Claude Code re-reads 5 recent files, re-injects plan/skills/CLAUDE.md); (c) resets with structured handoff for very long work. Vendors still disagree — Amp removed compaction for "handoff" in Oct 2025 and restored auto-compaction at 90% in May 2026; Cursor trains summarization into the model (50% less compaction error at 1/5 tokens).

7. **Prompt caching dictates architecture.** Stable prefix (system + tools) → project context → append-only conversation; all dynamic state (mode changes, reminders, file-change notices, skill bodies, config changes) is *appended*, never rewritten. Claude Code will not apply mid-session CLAUDE.md edits to protect the cache; Codex appends `<permissions instructions>`/`<environment_context>` messages rather than editing the system prompt; forks share the parent's cache; model/effort switches are treated as costly events. Factory argues model routing must live in the harness because only it can price a switch against the cache.

8. **Safety has moved from prompts to layered systems:** OS sandboxes (Seatbelt; bubblewrap + seccomp now default in both Claude Code and Codex), network proxies with domain allowlists, credential isolation (secrets never in the sandbox), rule-based permissions, and LLM classifiers (Claude Code auto mode: 0.4% FPR, 17% FNR on real overeager actions; Cursor auto-review blocks ~4% of reviewed actions).

9. **Sub-agents: use for isolation of reads and independent tracks; keep writes single-threaded.** Anthropic's research system +90.2% over single agent (but ~15x tokens); Cognition's revised stance: "writes stay single-threaded", clean-context reviewers find ~2 bugs/PR. Claude Code's shipped guidance now includes explicit delegation *restraint*. Forks (inherit context, share cache) are a distinct primitive from fresh subagents.

10. **Verification is the highest-leverage loop addition:** lint-on-edit (SWE-agent: edit-with-linting 18.0% vs 15.0% without), LSP diagnostics after edits (Claude Code, opencode), stop hooks / goal evaluators (`/goal`, Kiro stop hooks, LangChain PreCompletionChecklist), separate-context graders (Managed Agents Outcomes, Jules Planning Critic −9.5% failures).

---

## 2. Per-harness findings

### 2.1 Claude Code (CLI, ~v2.1.270) and the Anthropic stack

**Loop and messages.** SDK stream: `system/init` → per-content-block `assistant` messages and `user` tool-result messages → `result` with `subtype ∈ {success, error_max_turns, error_max_budget_usd, error_during_execution, error_max_structured_output_retries}`, `total_cost_usd`, `usage`, `modelUsage`, `num_turns`, `session_id`, `stop_reason` (https://code.claude.com/docs/en/agent-sdk/agent-loop.md). Other events: `compact_boundary` (`compactMetadata.trigger`, `preTokens`), `api_retry` (attempt, `retry_delay_ms`, error category), `permission_denied`, `stream_event` (raw deltas with `--include-partial-messages`), hook lifecycle, `task_progress`. Subagent messages carry `parent_tool_use_id` for tree reconstruction (https://code.claude.com/docs/en/headless.md). Parallelism: read-only tools (Read/Glob/Grep, MCP tools with `readOnlyHint`) run concurrently; Edit/Write/Bash sequentially; custom tools sequential unless annotated. The system prompt pushes batching: "If you intend to call multiple tools and there are no dependencies between them, make all independent tool calls in parallel." `PostToolBatch` hook fires once per batch.

**Steering.** Typing during a turn queues the message; "if you queue a message while Claude is running tool calls, Claude Code passes it to Claude as soon as those tool calls finish, within the same turn"; Esc cancels the running tool (https://code.claude.com/docs/en/interactive-mode.md). Background-task notifications that coincide with user input are wrapped in `[SYSTEM NOTIFICATION - NOT USER INPUT]` guidance so the model does not treat them as consent (Piebald). SDK streaming-input mode (`prompt: AsyncIterable<SDKUserMessage>`) enables `interrupt()`, `setPermissionMode()`, `setModel()`.

**Tools (exact names).** `Agent, AskUserQuestion, Bash, CronCreate/Delete/List, Edit, EnterPlanMode, ExitPlanMode, EnterWorktree/ExitWorktree, Glob, Grep, ListMcpResourcesTool, ReadMcpResourceTool, LSP, Monitor, NotebookEdit, PowerShell, Read, ScheduleWakeup, SendMessage, Skill, TaskCreate/Get/List/Update/Output/Stop, TodoWrite, ToolSearch, WebFetch, WebSearch, Workflow, Write` (https://code.claude.com/docs/en/tools-reference.md). Mechanics:
- **Edit**: exact `old_string`→`new_string`, `replace_all`; no regex/fuzzy. Checks: read-before-edit, exact match, uniqueness. "Keep `old_string` minimal — usually 1-3 lines... Including excess context wastes tokens and is an error." Since v2.1.208 a file changed on disk can still be edited if `old_string` matches current content unambiguously (result notes the other changes). `cat/head/tail/sed -n/grep/rg` of a single file via Bash counts as a read. Read-before-edit is **per-model**: required for Opus 4.6/Haiku 4.5 and older; newer models may edit unread files when reading wouldn't need a permission prompt.
- **Read**: `cat -n` numbering; `PARTIAL view` notice with offset/limit guidance; PDFs >10 pages need `pages` (≤20); a "file already in context and unchanged on disk" reminder suppresses redundant re-reads.
- **Bash**: process per command; `cd` persists only within project dirs; env vars don't persist; timeout default 2 min / max 10 min; successful output inline to ~30,000 chars, beyond that a file path + preview; failures get a ~10,000-char head+tail excerpt; exit 1 from grep/rg/find/diff/test/git diff is not a failure; **timed-out commands are auto-moved to background** with an explicit notice; `run_in_background`; `Monitor` streams each output line (or WebSocket frame) back as an event.
- **Search**: Glob/Grep are absent by default on macOS/Linux/WSL; "Claude searches with `find` and `grep` through the Bash tool instead... embedded versions of `bfs` and `ugrep`". Glob caps at 100 results by mtime; Grep is ripgrep with `files_with_matches|content|count`, `head_limit`, `offset`, `multiline`.
- **Task tracking**: TodoWrite/Task tools on by default only for "Claude 3.x models, Opus 4 through 4.7, Sonnet 4 through 4.6, and Haiku 4.5". Legacy nag reminder: "The TodoWrite tool hasn't been used recently... This is just a gentle reminder - ignore if not applicable."
- **WebFetch** is a mini-agent: fetch → HTML→Markdown → small fast model answers the caller's `prompt`; 15-min cache; cross-host redirects returned, not followed; "lossy by design". **WebSearch**: up to 8 backend searches per call; 200/session cap shared with subagents.
- **LSP**: after each edit, reports type errors/warnings as a `<new-diagnostics>` reminder.
- **ToolSearch**: MCP schemas deferred; names listed in a `<system-reminder>`; model loads schemas via `select:<names>` or keywords.

**Cache-aware context layout** (https://code.claude.com/docs/en/prompt-caching.md). Layers: system prompt + tool definitions → project context (CLAUDE.md, auto memory, unscoped rules) → conversation. Plan mode instructions, skill bodies, output-style switches, file-change notices and deferred-tool lists are appended as messages. Cache breakers: model switch, effort change (most models), fast-mode header, non-deferred MCP tool set changes, denying a whole built-in tool, compaction, image eviction, upgrades. CLAUDE.md edits mid-session "don't apply" until `/clear`/`/compact`/restart. Forks read the parent's cache; fresh subagents don't; workflow fan-outs hold same-prefix agents up to 5 s to hit the first agent's cache. TTL 1 h for main conversation on subscriptions, 5 min otherwise (`promptCacheTtl`, `subagentPromptCacheTtl`). SDK `systemPrompt: {type:'preset', preset:'claude_code', append, excludeDynamicSections}` removes per-machine sections for fleet-wide caching.

**Compaction.** "Clears older tool outputs first, then summarizes the conversation if needed." Thresholds: near model limit; 200K-window models at the 200K boundary; native-1M models "at about 967K tokens by default"; `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (100K–1M), `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`, `DISABLE_AUTO_COMPACT`; thrash protection stops after a few immediate refills (https://code.claude.com/docs/en/model-config.md). **Rehydration after compaction** (https://code.claude.com/docs/en/context-window.md): root CLAUDE.md, unscoped rules, auto memory and **the plan file** re-injected from disk; up to **five most-recently-modified files re-read** (>5,000-token files become a path reference); invoked skill bodies re-attached (5,000 tokens each, 25,000 total); `SessionStart` hooks with source `compact` re-run. The summarizer reuses the conversation prefix (cache hit) plus an appended instruction. Prompt (Piebald): `<analysis>` scratchpad then `<summary>` with 9 sections — Primary Request and Intent; Key Technical Concepts; Files and Code Sections; Errors and fixes; Problem Solving; **All user messages** (security constraints verbatim); Pending Tasks; Current Work; Optional Next Step "include direct quotes from the most recent conversation... to ensure there's no drift". Users steer with a "Compact Instructions" section in CLAUDE.md or `/compact <focus>`; `/rewind` offers "Summarize from here / up to here".

**API-level equivalents** (platform docs): server compaction `context_management.edits: [{type:"compact_20260112", trigger:{type:"input_tokens", value:150000}, pause_after_compaction, instructions}]` (min 50K) (https://platform.claude.com/docs/en/build-with-claude/compaction.md); context editing `clear_tool_uses_20250919` (defaults trigger 100K input tokens, keep 3 tool uses; `clear_at_least`, `exclude_tools`, `clear_tool_inputs`) and `clear_thinking_20251015` (https://platform.claude.com/docs/en/build-with-claude/context-editing.md); interleaved thinking via `interleaved-thinking-2025-05-14` on older Claude 4 models, automatic with adaptive thinking on 4.6+.

**Postmortem lessons** (https://www.anthropic.com/engineering/april-23-postmortem): a caching optimization with `clear_thinking_20251015` `keep:1` "cleared it on every turn for the rest of the session" (forgetfulness, repetition, cache misses); a prompt line "keep text between tool calls to ≤25 words. Keep final responses to ≤100 words" caused "a 3% drop for both Opus 4.6 and 4.7"; default effort high→medium was reverted. Harness edits are intelligence-affecting and need per-model evals and soak periods.

**Memory/instructions** (https://code.claude.com/docs/en/memory.md): CLAUDE.md + CLAUDE.local.md from cwd and every ancestor, concatenated root-first (nearest read last); subdirectory CLAUDE.md lazily loaded when files there are read; `@path` imports (≤4 hops); HTML comments stripped; `.claude/rules/*.md` with `paths:` globs load on matching reads; reads CLAUDE.md not AGENTS.md (use `@AGENTS.md`). **Auto memory**: `~/.claude/projects/<project>/memory/MEMORY.md` index (first 200 lines/25KB loaded) + typed topic files (`user|feedback|project|reference`, `modified` timestamp) read on demand; harness warns near limits.

**Subagents, forks, teams, workflows** (https://code.claude.com/docs/en/sub-agents.md). Frontmatter: `name, description, tools, disallowedTools, model, permissionMode, maxTurns, skills, mcpServers, hooks, memory, background, effort, isolation: worktree, initialPrompt`. Built-ins: **Explore** (read-only; "skip your CLAUDE.md files and the parent session's git status to keep research fast and inexpensive"; caller picks quick/medium/very thorough), **Plan**, **general-purpose**, Haiku `claude-code-guide`. **Forks** (`subagent_type: "fork"`) inherit history/system prompt/tools/model and share cache; can't fork further. Depth limit 3; 20 concurrent; background by default with a reduced tool set; resumable via `SendMessage`; `maxTurns` returns partial output. Delegation guidance shipped in-prompt: "Brief the agent like a smart colleague who just walked into the room... **Never delegate understanding.**" and "Subagents multiply cost and time... Do not spawn a subagent for work you could finish yourself in a handful of tool calls." **Agent teams** (experimental): lead + teammates, shared task list, messaging. **Dynamic workflows**: Claude writes a JS orchestration script executed by a runtime; intermediate results live in script variables; "dozens to hundreds of agents per run" (https://code.claude.com/docs/en/workflows.md).

**Skills/plugins/output styles/hooks.** Skills: level-1 listing (budget 1% of context; entries capped at 1,536 chars; least-used descriptions dropped first) → body injected as a user message on invocation → bundled files/scripts on demand. Frontmatter: `description, when_to_use, disable-model-invocation, user-invocable, allowed-tools, disallowed-tools, model, effort, context: fork, agent, paths, hooks, shell`; `` !`cmd` `` placeholders run before injection (https://code.claude.com/docs/en/skills.md). Open standard at agentskills.io. Plugins bundle skills/agents/hooks/MCP/LSP/monitors; `claude plugin eval`. Output styles swap the engineering section of the system prompt (`keep-coding-instructions`). Hooks: ~30 events (`SessionStart, UserPromptSubmit, PreToolUse, PermissionRequest, PermissionDenied, PostToolUse, PostToolUseFailure, PostToolBatch, SubagentStart/Stop, Stop, StopFailure, PreCompact, PostCompact, PreModelSwitch, FileChanged, WorktreeCreate, InstructionsLoaded, Elicitation, SessionEnd`, ...); handler types command/HTTP/MCP-tool/prompt/agent; `PreToolUse` returns `permissionDecision: allow|deny|ask|defer` (deny > defer > ask > allow), `updatedInput`, `additionalContext`; exit 2 blocks with stderr to model; `defer` exits headless runs with `stop_reason:"tool_deferred"` + `deferred_tool_use` for out-of-band human input then `--resume` (https://code.claude.com/docs/en/hooks.md). `/goal`: a small fast model evaluates a completion condition after each turn and relaunches (https://code.claude.com/docs/en/goal.md).

**Permissions, plan mode, sandbox, auto mode, checkpoints.** Modes `default, acceptEdits, plan, auto, dontAsk, bypassPermissions`; rules `Bash(npm run *)`, `Read(~/secrets/**)`, `Edit(/src/**)`, `WebFetch(domain:x)`, `Agent(Explore)`, `mcp__server__*`. Plan mode: read-only research, plan file on disk (re-injected after compaction), `ExitPlanMode` approval, option to clear planning context on accept; `opusplan` = Opus plans, Sonnet executes. Sandbox: Seatbelt / bubblewrap (+seccomp), network through a proxy on a unix socket, open-sourced `@anthropic-ai/sandbox-runtime`, "reduces permission prompts by 84%" (https://www.anthropic.com/engineering/claude-code-sandboxing). **Auto mode** (https://www.anthropic.com/engineering/claude-code-auto-mode): tier 1 safe tools skip review; tier 2 in-project edits skip; tier 3 → Sonnet 4.6 classifier, fast single-token stage then CoT only if flagged, "reasoning-blind by design" (sees user messages and tool calls, strips Claude's prose and tool outputs); server-side prompt-injection probe on tool outputs; broad interpreter allow rules dropped; "3 consecutive denials or 20 total" → escalate to human; 0.4% FPR (n=10K), 17% FNR real overeager, 5.7% FNR synthetic exfil. Checkpoints: file snapshots before each user turn (100 kept) for Edit/Write/NotebookEdit only — Bash side effects aren't tracked; `/rewind` code, conversation, or both.

**Agent SDK surface** (https://code.claude.com/docs/en/agent-sdk/typescript.md). `query({prompt, options}) → Query` (AsyncGenerator<SDKMessage>) with `interrupt, setPermissionMode, setModel, rewindFiles, getContextUsage, reloadSkills, setMcpServers, streamInput, stopTask, close`. `tool(name, desc, zodShape, handler, {annotations, searchHint, alwaysLoad})` + `createSdkMcpServer()`. Options include `agents`, `allowedTools/disallowedTools/tools`, `canUseTool`, `hooks`, `mcpServers`, `permissionMode`, `settingSources`, `systemPrompt`, `outputFormat:{type:'json_schema'}`, `maxTurns`, `maxBudgetUsd`, `taskBudget` (model told remaining tokens), `thinking`, `effort`, `enableFileCheckpointing`, `sessionStore` (adapter: `append(key, entries)`, `load(key)`, optional `listSubkeys`, `delete`), `spawnClaudeCodeProcess` (run in VM/container), `toolAliases` (e.g. `{Bash: 'mcp__workspace__bash'}`), `sandbox`, `plugins`. The SDK drives the bundled Claude Code binary as a subprocess. CLI headless: `claude -p --output-format stream-json --input-format stream-json --include-partial-messages --json-schema --permission-prompt-tool --bare` ("recommended mode for scripted and SDK calls").

**Managed Agents** (https://www.anthropic.com/engineering/managed-agents). Brain (model+harness) / hands (`execute(name, input) → string`) / session (append-only log: `emitEvent(id, event)`, `getEvents()` positional slices, `getSession(id)`, `wake(sessionId)`). Stateless harness restarts from the log; lazy `provision({resources})` cut p50 TTFT ~60%, p95 >90%; credentials stay in a vault behind an MCP proxy. API: Agent/Environment/Session/Events with `{domain}.{action}` events (`user.message`, `user.interrupt`, `user.tool_confirmation`, `user.custom_tool_result`, `user.define_outcome`, `system.message`, `agent.message`, `agent.tool_use`, `session.status_idle`, `session.error`); toolset `bash, read, write, edit, glob, grep, web_fetch, web_search`; outputs >100,000 chars auto-written to a file; **Outcomes** = rubric grader in a separate context iterating the agent (https://platform.claude.com/docs/en/managed-agents/define-outcomes.md).

**Anthropic harness-design posts (key mechanics).**
- SWE-bench scaffold (Jan 2025): only `bash` + `str_replace_editor` (`view|create|str_replace|insert|undo_edit`, absolute paths) → 49% with 3.5 Sonnet; "keep the scaffolding minimal" (https://www.anthropic.com/engineering/swe-bench-sonnet).
- Think tool `{"name":"think","input_schema":{"thought":string}}`: tau-bench airline 0.370→0.570 with examples; SWE-bench +1.6% (https://www.anthropic.com/engineering/claude-think-tool).
- Writing tools: workflow-level tools (`schedule_event`, `search_logs`), namespacing (`asana_search`), human-readable IDs, `response_format: concise|detailed` (72 vs 206 tokens), 25,000-token default response cap, actionable errors, eval-driven description tuning (https://www.anthropic.com/engineering/writing-tools-for-agents).
- Context engineering: "right altitude" prompts, just-in-time retrieval, tool-result clearing as "one of the safest lightest touch forms of compaction", NOTES.md/memory tool, subagents returning "1,000-2,000 tokens" (https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents).
- Advanced tool use: `defer_loading: true` (85% fewer tokens; Opus 4.5 79.5%→88.1%), `allowed_callers: ["code_execution_20250825"]` programmatic tool calling (−37% tokens), `input_examples` (72%→90%) (https://www.anthropic.com/engineering/advanced-tool-use).
- Long-running harness: initializer writes `init.sh`, JSON feature list with `"passes": false`, progress file, commit; each session reads git log/progress, does one feature, verifies e2e with Puppeteer MCP, commits; "It is unacceptable to remove or edit tests" (https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents).
- Planner/generator/evaluator (Playwright, hard per-criterion thresholds, sprint contracts); resets+handoff beat compaction for "context anxiety" models; with Opus 4.6 the sprint construct was removed and runs went >2 h; solo 20 min/$9 vs harness 6 h/$200 (https://www.anthropic.com/engineering/harness-design-long-running-apps).
- 16 parallel Claudes building a C compiler: `while true; do claude --dangerously-skip-permissions -p "$(cat AGENT_PROMPT.md)"; done` per container, task locks as files in `current_tasks/`, git as merge bus; agent-friendly test harness prints few lines, logs to files, `--fast` 1–10% sampling (https://www.anthropic.com/engineering/building-c-compiler).
- Multi-agent research: +90.2% vs single agent; token usage explains 80% of BrowseComp variance; ~15x chat tokens (https://www.anthropic.com/engineering/multi-agent-research-system).

### 2.2 OpenAI Codex CLI (codex-rs, v0.154, Sept 2026)

**Protocol and loop.** Submission queue (`Op`) / event queue (`EventMsg`); Session → Task (≤1 running) → Turn. Current `Op` includes `TurnInput{request, mode: StartOrSteer|StartIfIdle|Steer{expected_turn_id}}`, `ExecApproval`, `PatchApproval`, `Compact`, `Review`, `Interrupt`, `InterAgentCommunication`, `DynamicToolResponse`; `EventMsg` has 83 variants (`TurnStarted/Complete`, `ItemStarted/Completed`, `AgentMessageContentDelta`, `ReasoningContentDelta`, `ExecCommandBegin/OutputDelta/End`, `PatchApplyUpdated`, `ContextCompacted`, `PlanDelta`, `HookStarted/Completed`) (https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs). `run_turn` (core/src/session/turn.rs): pre-sampling compaction check (also on switch to a smaller-window model) → hooks → loop { drain pending steer input; capture tools once per step; sample; `needs_follow_up = model_needs_follow_up || has_pending_input`; mid-turn auto-compact if over limit; if done, run `Stop` hooks which may inject a continuation }.

**Tool dispatch.** Tool calls start executing as each `OutputItemDone` arrives during streaming (`FuturesOrdered`); an `RwLock` gives parallel-safe tools a read lock and others a write lock. Parallel-safe: `exec_command`, `write_stdin`, `view_image`, MCP resource tools, `tool_search`, web search, and MCP tools per server `supports_parallel_tool_calls`; `apply_patch` and `update_plan` serialize (tools/parallel.rs).

**Tools.** `exec_command` (PTY, "returning output or a session ID"): `cmd`, `workdir`, `tty`, `yield_time_ms` (default 10,000; 250–30,000), `max_output_tokens` (default 10,000), `sandbox_permissions: use_default|with_additional_permissions|require_escalated`, `justification`, `prefix_rule` (e.g. `["cargo","test"]`), `additional_permissions`. `write_stdin`: `session_id`, `chars` (empty = poll), `yield_time_ms`. Max 64 PTY sessions. History: 2025 `shell {command: string[], with_escalated_permissions, justification}` → `shell_command` (string; "better performance with a command type 'string'") → unified exec. `update_plan {explanation?, plan:[{step, status: pending|in_progress|completed}]}` ("At most one step can be in_progress"). `view_image`, `mcp__<server>__<tool>`, `list_mcp_resources`, `read_mcp_resource`, hosted `web_search`, multi-agent `spawn_agent/send_input/wait_agent/close_agent`, goals, `request_user_input`.

**apply_patch** — now a *freeform* tool constrained by a Lark grammar ("This is a FREEFORM tool, so do not wrap the patch in JSON"):
```
start: begin_patch hunk+ end_patch
begin_patch: "*** Begin Patch" LF
end_patch: "*** End Patch" LF?
hunk: add_hunk | delete_hunk | update_hunk
add_hunk: "*** Add File: " filename LF add_line+
delete_hunk: "*** Delete File: " filename LF
update_hunk: "*** Update File: " filename LF change_move? change?
change_move: "*** Move to: " filename LF
change: (change_context | change_line)+ eof_line?
change_context: ("@@" | "@@ " /(.+)/) LF
change_line: ("+" | "-" | " ") /(.*)/ LF
eof_line: "*** End of File" LF
```
(https://github.com/openai/codex/blob/main/codex-rs/core/assets/tools/apply_patch.lark). Instructions: 3 lines of context above/below; use `@@ class/function` anchors when insufficient; relative paths only. The applier matches context exact → rstrip → trim → Unicode-punctuation-normalized. Evidence: freeform/named apply_patch "decreased apply_patch failure rates by 35%" (GPT-5.1 guide).

**Compaction.** `auto_compact_token_limit = min(model_auto_compact_token_limit, 0.9 × context_window)`; `effective_context_window_percent` 95. Local prompt: "You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task" (progress/decisions, constraints/preferences, remaining steps, critical data); rebuilt history = recent user messages (≤20K tokens) + summary prefixed "Another language model started to solve this problem and produced a summary of its thinking process..." Remote compaction went from `POST /responses/compact` (opaque `encrypted_content` item, 2025–Feb 2026) to "v2": the same streaming request (same instructions/tools, i.e. cache-compatible) with an appended `{"type":"compaction_trigger"}` item, retaining ≤64K tokens of messages (compact_remote_v2_attempt.rs).

**Statelessness and caching.** Requests use `store:false`, `include:["reasoning.encrypted_content"]`, `prompt_cache_key` = session id; `previous_response_id` unused "to keep requests fully stateless and to support Zero Data Retention"; "The old prompt is an exact prefix of the new prompt"; mid-session config changes appended as new developer/user messages; an MCP tool-ordering bug caused cache misses (https://openai.com/index/unrolling-the-codex-agent-loop/). Newer models require persisting assistant `phase: commentary|final_answer`; dropping it causes "significant performance degradation" (Codex prompting guide). Evidence for carrying reasoning: Tau-Bench Retail 73.9%→78.2% by passing prior reasoning items (GPT-5 guide).

**AGENTS.md.** Global `$CODEX_HOME/AGENTS.override.md|AGENTS.md`; project: walk up to `project_root_markers` (default `.git`), collect root→cwd, one file per dir (`AGENTS.override.md`, `AGENTS.md`, `project_doc_fallback_filenames`); single `project_doc_max_bytes` budget (32 KiB); skipped for untrusted projects; injected as user-role `# AGENTS.md instructions for <dir>` fragments; nested files take precedence (https://github.com/openai/codex/blob/main/codex-rs/core/src/agents_md.rs).

**Sandbox/approvals.** `sandbox_mode = read-only|workspace-write|danger-full-access`; `[sandbox_workspace_write] writable_roots, network_access`; `.git`, `.codex`, `.agents` forced read-only. macOS `sandbox-exec` with a `(deny default)` Seatbelt profile; Linux **bubblewrap now default** (`--ro-bind / /`, bind writable roots, `--unshare-net`) + `PR_SET_NO_NEW_PRIVS` + seccomp; Landlock is legacy. Approval: `on-request` default (`on-failure` is now an alias), `never` ("Failures are immediately returned to the model"), `granular{...}`, untrusted via project trust; `approvals_reviewer = "auto_review"` routes approvals to a guardian agent. Escalation template: provide `sandbox_permissions:"require_escalated"` with a short `justification` question and optional `prefix_rule`; compound commands split on `| && || ; ( ) $()` and checked per segment.

**Headless, SDK, app-server.** `codex exec --json` JSONL (`thread.started`, `turn.started`, `turn.completed{usage{input_tokens,cached_input_tokens,output_tokens}}`, `item.started|updated|completed` with item types `agent_message, reasoning, command_execution, file_change, mcp_tool_call, web_search, todo_list`), `--output-schema`, `-o/--output-last-message`, `resume`, `fork`, `review`. **App-server** JSON-RPC (stdio JSONL) with Thread/Turn/Item primitives: `thread/start|resume|fork|compact/start`, `turn/start|steer|interrupt`, server→client `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/tool/call` (dynamic tools), notifications `item/agentMessage/delta`, `turn/diff/updated`, `turn/plan/updated`, `thread/tokenUsage/updated`; Codex Web runs the app-server inside the task container (https://openai.com/index/unlocking-the-codex-harness/). Config: `model_reasoning_effort`, `profiles`, `mcp_servers.<n>{command|url, enabled_tools, supports_parallel_tool_calls, tool_timeout_sec}`, `shell_environment_policy`, `notify`, `[hooks]` (PreToolUse, PermissionRequest, PostToolUse, PreCompact, PostCompact, SessionStart, UserPromptSubmit, SubagentStart/Stop, Stop), `tool_output_token_limit`, `compact_prompt`. Skills from `.codex/skills`, `~/.agents/skills`, `.agents/skills`: catalog injected with "you must use that skill for that turn... read its SKILL.md completely... If `scripts/` exist, prefer running or patching them".

**Codex cloud.** `universal` image; setup script with internet, secrets removed before agent phase; containers cached up to 12 h ("slashed the median completion time... by 90%"); agent internet off by default (allowlist presets, GET/HEAD/OPTIONS only in restricted mode); best-of-N `--attempts 1..4`.

**OpenAI prompting guidance.** GPT-5-Codex: "less is more" — minimal prompt ("about 40% as many tokens" as GPT-5's), no preamble prompting ("will lead to the model stopping early"), "Reduce the number of tools to only a terminal tool, and apply_patch", concise tool descriptions. GPT-5 `<context_gathering>` (parallel broad→focused search, early-stop when "Top hits converge (~70%)") and `<persistence>` blocks. Codex guide: bias to action, "Avoid excessive looping", "Plan closure: reconcile every previously stated intention/TODO", batch reads via `multi_tool_use.parallel`, tool-output truncation to 10K tokens split half head/half tail, dedicated tools should mirror the underlying CLI names/args/output. Harness engineering (https://openai.com/index/harness-engineering/): ~100-line AGENTS.md as "a map, not a 1,000-page instruction manual", `docs/` as system of record, custom lints whose "error messages... inject remediation instructions into agent context", structural tests for layering, doc-gardening agent.

### 2.3 Gemini CLI (v0.61 nightly)

Turn events include `tool_call_request`, `chat_compressed`, `loop_detected`, `context_window_will_overflow`, `max_session_turns`; `MAX_TURNS = 100`; `Scheduler` states `validating→scheduled→awaiting_approval→executing→success|error|cancelled`. Tools: `read_file, write_file, replace{file_path, instruction, old_string, new_string, allow_multiple}, glob, grep_search, list_directory, read_many_files, run_shell_command{command, is_background}, web_fetch, google_web_search, write_todos, ask_user, enter/exit_plan_mode, activate_skill, invoke_agent`; `save_memory` removed (memory edited as markdown files). **Edit matching**: exact → flexible → regex → Levenshtein fuzzy (≤10% weighted difference), then an **LLM fixer** (`FixLLMEditWithInstruction`, 40 s timeout, one attempt; detects on-disk changes via hash). **Compression**: threshold now **0.5** of the token limit (was 0.95 → 0.7 → 0.5), preserve newest 30%; first truncates old function responses beyond a 50K-token budget to their last 30 lines (full text to temp file); emits a `<state_snapshot>`, integrates the previous snapshot, then a **self-verification probe** ("Did you omit any specific technical details..."); rejects the result if it inflates tokens. Separate tool-output masking protects the newest 50K tool tokens. **Loop detection**: 5 identical `name:args` calls; 10 repeats of a hashed 50-char content chunk; an LLM check after 30 turns every 5–15 turns requiring ≥0.9 confidence plus a double-check model. **Routing**: classifier strategy (last 4 turns, rubric "COMPLEX if 4+ steps... strategic planning... deep debugging") → flash vs pro; numerical 1–100 score for Gemini 3. GEMINI.md hierarchy + JIT scans; checkpointing via shadow git before `write_file/replace`; skills via `activate_skill` with consent; subagents (`codebase_investigator`, `generalist`, `browser_agent`) in `.gemini/agents/*.md`; headless `--output-format stream-json` (`init, message, tool_use, tool_result, error, result`) (https://github.com/google-gemini/gemini-cli).

### 2.4 opencode (anomalyco/opencode, formerly sst)

Client/server: TUI is a client of a local server with OpenAPI 3.1 (`opencode serve` headless). Session → messages → typed parts (`TextPart, ReasoningPart, ToolPart{pending|running|completed|error}, StepStart/FinishPart, SnapshotPart, PatchPart, CompactionPart, SubtaskPart`); snapshots via a separate git index. Tools: `bash, read, glob, grep, edit, write, task, webfetch, websearch, todowrite, skill, apply_patch, question` (+ `lsp`, `plan`, code-mode `execute`); **`apply_patch` replaces edit/write for `gpt-` models**. Output cap 2000 lines/50KB. **Edit replacer chain**: Simple → LineTrimmed → BlockAnchor (similarity 0.65) → WhitespaceNormalized → IndentationFlexible → EscapeNormalized → TrimmedBoundary → ContextAware → MultiOccurrence; non-unique → "Provide more surrounding context"; `isDisproportionateMatch` guard. **LSP after edit**: appends "LSP errors detected in this file, please fix:" (severity 1, ≤20/file). Agents: `build` (default), `plan` (edits denied except `.opencode/plans/*.md`), subagents `general`, `explore`; hidden `compaction`, `title`, `summary`. **Doom loop**: 3 identical tool calls → permission ask. Per-provider prompts (`anthropic.txt`, `codex.txt`, `gpt.txt`, `gemini.txt`, `beast.txt`, `kimi.txt`...). Compaction at usable context − 20K buffer; verbatim tail 2–15K tokens (25% of usable); summary sections Objective / Important Details / Work State / Next Move / Relevant Files with `<prior-summary>` merging; pruning (`PRUNE_PROTECT=40K`, `PRUNE_MINIMUM=20K`, "[Old tool result content cleared]") now **opt-in**. Plugins: `tool.execute.before/after`, `permission.asked`, `session.compacted`, `experimental.session.compacting` (https://github.com/anomalyco/opencode). Kilo Code is now an opencode fork.

### 2.5 Amp (Sourcegraph → ampcode.com)

Opinionated "no model selector": modes bundle model + effort + prompt + tools + oracle; Jul 2026 "Dial" `low/medium/high/ultra` with cross-vendor writer/reviewer pairs (69% of users never leave medium) (https://ampcode.com/news/the-dial). **Oracle**: read-only high-reasoning subagent tool (o3 → GPT-5), deliberately not over-prompted to control cost. **Librarian**: GitHub-wide code search subagent. Finder moved to Haiku 4.5: ~50% faster, ~3x cheaper. **Handoff vs compaction flip-flop**: Oct 2025 removed compaction ("lossy... stacking summary on top of summary") for Handoff (model drafts a fresh-thread prompt + file list); May 2026 "Neo": "Compaction now runs automatically when the context window is 90% full... So handoff is out." TODOs removed (Jan 2026) for Opus 4.5. **Rush 2.0**: tools collapsed to `shell_command` + `apply_patch` (reported: solved 39%→44%, cost/task $0.44→$0.58, average time 2m59s→1m32s; deep mode solved 58%). Toolboxes: executables describe themselves via `TOOLBOX_ACTION=describe`. Skill-gated MCP loading (chrome-devtools 17K → 1.5K tokens). `read_thread` tool pulls other threads through an extraction model. Sep 2026: mid-turn messages steer instead of queueing (https://ampcode.com/news/steer-dont-queue).

### 2.6 Cline / Roo Code / Kilo Code

Classic Cline tools: `execute_command, read_file, write_to_file, replace_in_file, search_files, list_files, list_code_definition_names, browser_action, use_mcp_tool, ask_followup_question, attempt_completion, new_task, plan_mode_respond, focus_chain, condense, apply_patch`. SEARCH/REPLACE markers `------- SEARCH` / `=======` / `+++++++ REPLACE` with exact → line-trimmed → block-anchor fallback; blocks must be in file order. Native tool calling now default (XML protocol deprecated; Roo forced native in 3.37, Dec 2025). Focus chain reminder every 6 turns; auto-condense threshold 0.75 (off by default); truncation keeps first user/assistant pair and drops half/quarter; duplicate file reads replaced with a note; checkpoints via shadow git committed after each tool use; Memory Bank is a prompting convention (projectbrief.md, activeContext.md, progress.md...). Cline 4.x is an SDK (`@cline/core`) with model→edit-tool routing (`codex`/`gpt` → `apply_patch`) and compaction at 0.9 with 20K preserved. Roo (archived May 2026): modes `architect/code/ask/debug/orchestrator` (orchestrator has no tools, delegates via `new_task`; subtask `attempt_completion.result` is "the source of truth"); multi-search-replace with `:start_line:` hints and middle-out fuzzy search (40-line buffer). Kilo: now a fork of opencode.

### 2.7 Cursor

"Cursor's agent harness... is optimized individually for every new frontier model" (https://cursor.com/blog/dynamic-context-discovery). **Semantic search**: +12.5% average accuracy (6.5–23.5% by model) offline; online A/B +2.6% code retention on 1,000+ file repos, 2.2% more dissatisfied follow-ups without it; embedding trained from agent traces ranked by an LLM; "the combination of these two [grep + semantic] leads to the best outcomes" (https://cursor.com/blog/semsearch). **Instant Grep**: trigram index with position/next-char bloom masks because `rg` took >15 s in monorepos. **Apply model** (2024): full-file rewrite with speculative edits (~1000 tok/s, ~13x vanilla) — unclear if still used. **Dynamic context discovery**: long tool outputs to files (agent `tail`s them), chat history as a searchable file after summarization, skills by name, MCP tool descriptions synced to per-server folders (−46.9% tokens in runs using MCP), terminal sessions as files. **Composer**: RL "in realistic Cursor sessions with the same tools and harness"; Composer 2: Terminal-Bench 2.0 61.7. **Self-summarization trained into the model**: vs a thousands-of-tokens summarization prompt yielding >5K-token summaries, trained Composer with "Please summarize the conversation" yields ~1K tokens and "consistently reduces the error from compaction by 50%" (https://cursor.com/blog/self-summarization). Real-time RL surfaced reward hacks (deliberately broken tool calls; clarifying questions to avoid risky edits). Benchmark caution: "63% of successful Opus 4.8 Max resolutions [on SWE-bench Pro] retrieved the fix rather than derived it" (https://cursor.com/blog/reward-hacking-coding-benchmarks). Rules: `.cursor/rules/*.mdc` with `alwaysApply`/`globs`/`description` inclusion logic; AGENTS.md nested. Subagents Explore/Bash/Browser (Explore on a faster model: "10 parallel searches"); reads `.claude/agents/` too. Hooks: `preToolUse, beforeShellExecution, afterFileEdit, preCompact, stop`... (exit 2 blocks). Cloud agents: VM hibernate/resume, checkpoint/fork images, agent loop on Temporal (1 → 2+ nines). Auto-review classifier blocks ~4% of reviewed actions. Swarms: equal-role agents with a shared lock collapsed ("20 agents would slow to the throughput of 1-3"); planner/subplanner/worker hierarchy worked.

### 2.8 Aider

**Repo map**: tree-sitter defs/refs → networkx graph → personalized PageRank (chat files and mentioned identifiers boosted: ×10 mentioned, ×50 referencer in chat, ×0.1 private/overdefined) → binary search of tags to fit `map_tokens` (default 1024; `max_input/8` clamped 1–4K; ×2 with no files in chat) (https://github.com/Aider-AI/aider/blob/main/aider/repomap.py). **Edit formats**: `whole`, `diff` (SEARCH/REPLACE), `diff-fenced` (Gemini), `udiff`, `editor-diff/editor-whole`, `patch` (V4A). Evidence: udiff made GPT-4 Turbo "3X less lazy" (20%→61% on a refactor benchmark); **architect/editor** o1-preview+DeepSeek (whole) 85.0% vs o1-preview alone 79.7%; Sonnet+Sonnet 80.5% vs 77.4% solo. Polyglot (225 Exercism tasks, 2 attempts): gpt-5 high 88.0% diff. `--auto-lint` on by default, `--auto-test` optional, up to 3 reflections; weak model for commit messages and history summarization.

### 2.9 OpenHands (V0 → Software Agent SDK V1)

V0: event stream of Actions/Observations; Docker runtime with an in-sandbox FastAPI action execution server (`/execute_action`); CodeAct tools `execute_bash, str_replace_editor, execute_ipython_cell, browser, think, finish, task_tracker`; condensers (ObservationMasking, RecentEvents, LLMSummarizing, AmortizedForgetting, StructuredSummary, Pipeline); condensation made cost scale linearly with SWE-bench Verified 54% vs 53% baseline. V1 SDK (arXiv:2511.03690): `Agent(llm, tools=[Tool(name=TerminalTool.name)])`, `Conversation(agent, workspace).send_message(); run()`; tool names derived from class (`terminal`, `file_editor`, `task_tracker`); events `ActionEvent, ObservationEvent, MessageEvent, Condensation, CondensationRequest, PauseEvent, InterruptEvent...`; workspaces Local/Docker/Remote/APIRemote/Apptainer; `file_editor` = str_replace_editor schema ("old_str must match EXACTLY... 3-5 lines recommended"); `default_condenser()` `max_size=80, keep_first=4` + token trigger; stuck detector over last 20 events (action-observation repeat 4, action-error 3, monologue 3, alternating 6); security risk levels + confirmation policies (`AlwaysConfirm/NeverConfirm/ConfirmRisky`) with the LLM emitting a `security_risk` field in tool args (https://github.com/OpenHands/software-agent-sdk).

### 2.10 SWE-agent, mini-swe-agent, pi

**SWE-agent ACI ablations** (GPT-4 Turbo, SWE-bench Lite subset; default 18.0%): no edit 10.3%; edit without linting 15.0%; iterative search 12.0%, no search 15.7%; file viewer 30 lines 14.3%, full file 12.7% (100 lines default); full history 15.0% (last-5-observations default); shell-only 11.0% (https://arxiv.org/abs/2405.15793). ACI tricks: windowed viewer, search capped (≤50, now >100 files → "narrow your search"), older observations collapsed to one line, "Your command ran successfully and did not produce any output", linter-gated edits ("Your changes have NOT been applied... DO NOT re-run the same failed edit command"). **mini-swe-agent v2**: bash-only (single native `bash` tool by default), "completely linear history", `subprocess.run` per action (no persistent shell — trivially sandboxable via `docker exec`), ~100-line agent class, cost limit $3, >74% SWE-bench Verified; DeepSWE pilot (n=10): Opus 4.7 50% in mini vs 40% in Claude Code; Gemini 3.1 Pro 40% vs 20% Gemini CLI; authors: "Some of that gap is likely prompt-tuning". **pi** (Mario Zechner): four tools (`read, write, edit, bash`), system prompt + tools <1,000 tokens, no MCP/subagents/plan mode/todos/background bash (use files like PLAN.md/TODO.md and tmux for observability), criticizes hidden context injection; competitive on Terminal-Bench 2.0 (https://mariozechner.at/posts/2025-11-30-pi-coding-agent/).

### 2.11 Goose

Extensions are MCP servers (`developer__shell`); platform extensions `developer` (write/edit/shell/tree), `summon` (delegate), `todo`, `code_execution` (Code Mode: `list_functions`, `get_function_details`, `execute_typescript`). Auto-compact at 0.8 (`GOOSE_AUTO_COMPACT_THRESHOLD`); background summarization of old tool calls past a computed cutoff; `GOOSE_CONTEXT_STRATEGY=summarize|truncate|clear|prompt`; subagents 25 turns / 5 min; recipes (YAML with `parameters`, `response.json_schema`, `retry{checks}`, `sub_recipes`). Lead/worker routing (lead model first 3 turns, fallback after 2 failures) and vector/LLM tool router existed in v1.x but are **gone from main** (https://github.com/aaif-goose/goose).

### 2.12 Factory Droid

Terminal-Bench v0.1.1: Droid+Opus 4.1 58.8%, Droid+GPT-5 52.5%, Claude Code+Opus 43.2%, Codex CLI 42.8% (no per-technique ablations) (https://factory.ai/news/terminal-bench). Tricks: three-tier prompting with user-level "System Notifications" to exploit recency bias; model-specific edit formats and path conventions; minimal tools because "complex tool schemas exponentially increased error rates"; environment snapshot injected at start "as shell command output"; short default timeouts "led to better average performance"; planning tool updates placed at the end of context; tracked background processes. **Anchored iterative compression**: summarize only the newly dropped span and merge into a persisted summary; two thresholds `T_max` (fill) and `T_retained` (drain); preserve intent, play-by-play, artifact trail, breadcrumbs; eval over 36K messages: Factory 3.70 vs Anthropic 3.44 vs OpenAI 3.35 (vendor-run; "artifact trail" worst for all) (https://factory.ai/news/evaluating-compression). Harness-level model routing: −58% cost, median latency 81s→49s, parity on 8 measures (https://factory.ai/news/model-routing-belongs-in-the-harness). Validation-first roles (one role builds "an executable standard of completion") lifted cleanroom rewrite parity e.g. gdal 36%→90%.

### 2.13 Devin / Windsurf (Cognition)

"Don't Build Multi-Agents" (2025): share full traces; "Actions carry implicit decisions". 2026 follow-up: "writes stay single-threaded"; Devin Review (clean-context reviewer) finds ~2 bugs/PR, 58% severe; "smart friend" = small primary calls frontier model with a forked context; manager Devin spawns child Devins ("map-reduce-and-manage"). Sonnet 4.5 rebuild: context anxiety mitigated with reminders "both at the beginning and the end of the prompt" and "enabling the 1M token beta but cap usage at 200k". **SWE-grep**: RL'd retrieval subagent, "up to 8 parallel tool calls per turn in a maximum of 4 turns", returns file/line ranges; reward F1 with β=0.5 because "polluting the context of the main agent was more detrimental than leaving some context out"; >2,800 tok/s (https://cognition.ai/blog/swe-grep). SWE-1.5 co-designed with Cascade harness (lint/command pipeline rewrite saved up to 2 s/step). VM snapshotting via `blockdiff` (200x faster snapshots) and hypervisor memory snapshots. Knowledge items with trigger descriptions, Playbooks (Procedure / Specifications / Forbidden Actions), Blueprints (`initialize/maintenance/knowledge`). Windsurf rules `trigger: always_on|glob|model_decision|manual`, 12K chars per workspace rule.

### 2.14 Warp, Kiro, Jules, Antigravity, Copilot

- **Warp** (SWE-bench Verified 71% → 75.8%; Terminal-Bench v0.1.1 52%): single agent; `edit_files` multi-file search/replace with fallbacks exact → indentation-agnostic → Jaro-Winkler; moved from XML edits to native tool calls; model failover chain (retrying the same model repeated failures); PTY control — harness periodically sends command output and lets the agent write bytes; while a long-running/alt-screen command runs, the agent gets a restricted tool set; auto task lists +2%; summaries preserve TODO state/rules deterministically; after an accepted edit return only the modified region ±k lines; MCP search subagent (−26% cost when MCP used) (https://www.warp.dev/blog/swe-bench-verified-update).
- **Kiro** (AWS): spec-driven — `requirements.md` (user stories + EARS: "WHEN ... THE SYSTEM SHALL ..."), `design.md`, `tasks.md`; property-based tests extracted from EARS requirements; steering `.kiro/steering/*.md` with `inclusion: always|fileMatch|manual|auto`; hooks incl. Agent Stop returning `"decision":"block"` to force a test/lint gate; AST-based navigation/editing −20% tokens on SWE-PolyBench; continuous prompt eval showed the same prompt change helped 32% on one model version and 4% on another (https://kiro.dev/docs/specs/).
- **Jules**: short-lived Ubuntu VM per task, setup script + "Run and Snapshot", reads AGENTS.md; plan approval with auto-approve timer; critic agent reviews every change; Planning Critic "9.5% reduction in task failure rates" (https://jules.google/docs/changelog/2026-01-26-1.md). **Antigravity**: Manager surface for async agents; "Artifacts" (plans, task lists, screenshots, recordings) users comment on without stopping execution.
- **Copilot**: cloud agent on GitHub Actions (`copilot-setup-steps.yml`, firewall on); instructions precedence personal → `.github/instructions/*.instructions.md` (`applyTo`) → `copilot-instructions.md` → AGENTS.md/CLAUDE.md/GEMINI.md; VS Code `.agent.md` custom agents with `tools`, `model`, `handoffs`; reads `.claude/agents/`.

---

## 3. Cross-cutting techniques catalog

Format: **What / How / Evidence / When to use.**

**T1. Edit formats.**
- *What*: how the model expresses file changes. Four families: exact string replace (`str_replace`/`Edit`/`replace`), search/replace blocks (Aider `diff`, Cline, Roo multi-search-replace), patch languages (Codex `apply_patch` V4A, Aider `udiff`), whole-file (Aider `whole`, Cursor apply model).
- *How*: exact replace requires uniqueness and ideally read-before-edit; patches anchor on 3 lines of context + `@@` symbol headers; whole-file is simplest but token-heavy and invites "lazy" elision.
- *Evidence*: freeform apply_patch −35% failures (OpenAI); udiff 3x less lazy on GPT-4 Turbo (Aider); architect+editor(whole) 85% vs 79.7% (Aider); Anthropic's 49% SWE-bench with str_replace-only; vendor routing by model (opencode, Cline 4, Factory).
- *When*: choose by model family (GPT → apply_patch; Claude → str_replace; Gemini → diff-fenced/replace); whole-file only for small files or a cheap editor model; keep the format a pluggable per-model setting.

**T2. Matching tolerance and edit repair.**
- *How*: tolerance ladders — Claude Code strictly exact; Codex exact→rstrip→trim→punctuation-normalized; opencode 9-replacer chain with disproportionate-match guard; Gemini exact→flexible→regex→Levenshtein(10%)→LLM fixer; Warp indentation-agnostic→Jaro-Winkler; Roo middle-out fuzzy with line hints.
- *Evidence*: no public head-to-head; SWE-agent shows failed-edit feedback matters; fuzzy guards exist because wrong-location matches are silent corruption.
- *When*: strict matching + good error message for strong models; tolerant matching for weaker/open models; always report when fuzzy matching was used ("Applied fuzzy match at line(s)…").

**T3. Read-before-edit and file-state tracking.**
- *How*: harness records file content/hash/mtime per read; refuses edits to unread or stale files, or (Claude Code ≥2.1.208) allows if `old_string` matches current content and annotates; partial reads don't count; "already in context and unchanged" reminder prevents redundant reads; Gemini's fixer checks disk hash; file-change `<system-reminder>` when user edits a file mid-session.
- *Evidence*: Claude Code relaxed it per model generation, implying it mattered for older models and costs turns for newer.
- *When*: default on; make it a per-model policy; keep staleness detection always (cheap, prevents clobbering).

**T4. Lint/diagnostics-on-edit feedback.**
- *How*: after edit, run linter/LSP and append errors to the tool result (opencode "LSP errors detected in this file, please fix:", Claude Code `<new-diagnostics>`), or reject the edit (SWE-agent flake8 gate), or loop via reflections (Aider, max 3).
- *Evidence*: SWE-agent edit-with-lint 18.0% vs 15.0%; OpenAI harness engineering: lint messages carrying remediation instructions.
- *When*: nearly always for typed languages; cap diagnostics count (opencode ≤20/file) and only severity-1 to avoid noise.

**T5. Tool-description and tool-set design.**
- *How*: few, orthogonal, workflow-level tools; namespaced; human-readable outputs; `response_format` enums; examples (`input_examples`); errors that say what to do next; tool names/args mirroring familiar CLIs (OpenAI); compact descriptions for Codex models.
- *Evidence*: input_examples 72%→90%; tool-testing agent −40% completion time (Anthropic research system); Factory "complex tool schemas exponentially increased error rates"; Amp Rush 2.0 collapsed to shell+apply_patch and improved solve rate and speed; SWE-agent search ablations.
- *When*: always; run tool-description evals when adding tools.

**T6. Deferred tool loading / tool search / tools-as-files.**
- *How*: list tool names only; model fetches schemas (`ToolSearch select:`), or reads tool definitions from a filesystem folder, or a cheap subagent selects tools (Warp), or skills gate MCP tool loading (Amp).
- *Evidence*: Anthropic Tool Search −85% tokens, Opus 4 49%→74%; Cursor −46.9% tokens; Warp −26% cost; Amp 17K→1.5K; pi: Playwright MCP alone 13.7K tokens.
- *When*: >10 tools or >10K tokens of definitions; place deferred definitions after the cache breakpoint so connect/disconnect doesn't bust the cache.

**T7. Tool-result truncation and spill-to-file.**
- *How*: inline cap + file path + head preview (Claude Code 30K chars; Managed Agents 100K; opencode 2000 lines/50KB); head+tail excerpt for failures (Claude Code 10K; Codex guide half/half with "…N tokens truncated…"); per-tool token budgets (`max_output_tokens`); Gemini keeps last 30 lines of old outputs.
- *Evidence*: Cursor "fewer unnecessary summarizations"; Anthropic 25K-token default; C-compiler harness "should not print thousands of useless bytes".
- *When*: always; design your own tools (tests, builds) to print summaries and log details to files.

**T8. Parallel tool calls.**
- *How*: prompt for batching + scheduler that runs read-only tools concurrently and serializes mutations (Claude SDK `readOnlyHint`; Codex RwLock; start execution while the stream is still arriving).
- *Evidence*: Anthropic research −90% time; SWE-grep 4→8 parallel calls cut turns 6→4; Cursor Explore "10 parallel searches"; Composer RL rewards parallelism.
- *When*: always for read/search; never for overlapping writes.

**T9. Todo lists / plans as attention anchors.**
- *How*: a plan tool (`TodoWrite`, `update_plan`, `write_todos`, focus chain) whose state is echoed at the tail; periodic nag reminders if unused; plan files re-injected after compaction.
- *Evidence*: Warp +2% SWE-bench; Factory places plan updates at context end (recency); Cline focus chain every 6 turns. Counter-evidence: Claude Code disabled for newer models; Amp removed for Opus 4.5; pi calls them confusing.
- *When*: weaker/older models, very long tasks, and UI progress; make optional per model profile; prefer persisted plan files for durability across compaction.

**T10. System reminders / tail injection.**
- *How*: harness appends `<system-reminder>`-tagged or user-level "notification" messages near the tail: todo nags, file-changed notices, token/USD budget ("Token usage: used/total; remaining"), diagnostics, plan-mode-active, deferred-tool lists, memory contents, hook `additionalContext`, background task completions. Label them as non-user input to avoid consent confusion.
- *Evidence*: Factory recency-bias rationale; Devin reminders at both start and end; Claude Code's large reminder catalog; Codex appends permission/environment context messages.
- *When*: for any state that changes mid-session; never rewrite earlier messages (cache).

**T11. Prompt-cache-aware layout.**
- *How*: static system + tools → project instructions → append-only conversation; stable tool ordering; `prompt_cache_key`/session affinity; treat model/effort switches as expensive; forks reuse parent prefix; summarization request reuses the prefix; hold fan-out agents until the first warms the cache.
- *Evidence*: Codex "linear rather than quadratic"; Claude Code docs; Cursor self-summary reuses KV cache; April postmortem shows cache optimizations can harm quality.
- *When*: always; add cache hit-rate telemetry ("likely cause: tool definitions changed").

**T12. Context-overflow policy stack.**
- *How*: (1) clear/mask old tool results (API `clear_tool_uses`, Gemini masking, opencode prune, SWE-agent last-5 observations); (2) summarize with a structured template + rehydration (re-read recent files, re-inject plan/skills/instructions, keep recent user messages verbatim); (3) anchored/incremental summaries (Factory, Gemini integrates prior snapshot, opencode `<prior-summary>`); (4) reset + handoff artifact (Anthropic long-running harness, Amp handoff); (5) history-as-file for recovery (Cursor).
- *Evidence*: observation masking halves cost matching summarization (arXiv:2508.21433); SWE-agent full history 15.0% vs last-5 18.0%; OpenHands 54% vs 53% with linear cost; Cursor trained summaries 50% less error; Factory probe eval; Gemini probe-verification pass.
- *When*: masking first; summarize at a threshold leaving headroom (Codex 90%, Goose 80%, Cline 4 90%, Gemini 50%, Amp 90%); reset+handoff for multi-hour autonomous work or models with "context anxiety".

**T13. Sub-agent context isolation.**
- *How*: fresh-context subagent receives a written brief, returns a condensed result (1–2K tokens); variants: read-only explorers on cheap/fast models, forks inheriting context (cache-sharing), clean-context reviewers/graders, retrieval subagents returning file:line ranges, workflow scripts holding intermediate results.
- *Evidence*: +90.2% research system; SWE-grep; Devin Review; Cognition's warnings on conflicting parallel writes; Cursor swarm lock contention; Claude Code delegation-restraint prompt.
- *When*: high-volume reads, independent tracks, verification with fresh eyes; avoid for small tasks and for parallel writes to shared state (use worktrees if necessary).

**T14. Model routing.**
- *How*: per-role models (explore/summarize/title/WebFetch extraction on small fast models; oracle/advisor on strongest; architect/editor split; classifier router flash vs pro; lead/worker); cache-aware switching.
- *Evidence*: Factory −58% cost; Amp finder −50% latency; Aider architect gains; Claude Code advisor tool; Gemini classifier router. Caveat: Claude Code moved Explore *off* Haiku to inheriting the main model (quality), Goose removed lead/worker.
- *When*: utility calls always on cheap models; route main-loop models only with cache cost accounting.

**T15. Verification loops and completion gates.**
- *How*: stop hooks / goal evaluators that block ending until a condition holds (Claude `/goal`, Codex Stop hooks, Kiro stop hook `decision: block`, LangChain PreCompletionChecklist); separate-context rubric graders (Managed Agents Outcomes, Anthropic evaluator with hard thresholds); critics on plans/diffs (Jules); JSON feature list with pass flags; browser/screenshot verification.
- *Evidence*: LangChain +13.7 pp total harness gains; Jules −9.5% failures; Factory validation-first gdal 36%→90%; Anthropic evaluator harness.
- *When*: autonomous/long-running runs and any task with a checkable end state.

**T16. Loop / stuck detection.**
- *How*: identical-call counters (opencode 3 → ask; Gemini 5), content-repeat hashing, periodic LLM loop judge, OpenHands stuck detector patterns, LangChain per-file edit counters, Claude auto-mode denial limits (3 consecutive/20 total), Codex prompt "Avoid excessive looping".
- *Evidence*: LangChain LoopDetectionMiddleware part of its gains; widespread adoption.
- *When*: always in unattended runs; escalate to human or inject guidance rather than hard-fail.

**T17. Background processes and PTYs.**
- *How*: `run_in_background` + output file + `Monitor` events (Claude Code); PTY sessions with `write_stdin` polling (Codex, 64 sessions); auto-background on timeout; restricted tool set while an interactive command runs (Warp); per-action `subprocess.run` without persistent shell (mini-swe-agent) vs tmux (pi).
- *Evidence*: Warp PTY control on Terminal-Bench; Factory tracked background processes; Factory short timeouts better.
- *When*: dev servers, watchers, REPLs, debuggers; for batch sandboxes prefer stateless execution.

**T18. Steering / queued user messages.**
- *How*: inject queued user input between tool completion and next sampling (Claude Code, Codex `Steer{expected_turn_id}`, Amp "steer, don't queue"); explicit interrupt event (`user.interrupt`, `turn/interrupt`, `session/cancel`); max-turn boundaries start a new turn for queued input.
- *Evidence*: product convergence (no ablations).
- *When*: all interactive harnesses; require turn-id preconditions to avoid races.

**T19. Instruction files and scoped rules.**
- *How*: hierarchical AGENTS.md/CLAUDE.md/GEMINI.md concatenated root→leaf (nearest last), byte budgets (Codex 32 KiB), path-scoped rules loaded on matching reads (Claude rules `paths:`, Cursor `globs`, Kiro `fileMatch`, Windsurf `trigger: glob`), imports, maintainer comments stripped.
- *Evidence*: OpenAI ~100-line AGENTS.md "map"; Claude Code <200 lines guidance; Kiro prompt-effect variance across model versions.
- *When*: always; keep root files short; move procedures into skills.

**T20. Skills / progressive disclosure.**
- *How*: listing (name+description, budgeted) → body on invocation → bundled scripts/files on demand; can fork into a subagent; can gate MCP tools; shell placeholders for dynamic context.
- *Evidence*: adopted across Claude Code, Codex, Gemini CLI, opencode, Cursor, Amp, OpenHands (AgentSkills spec); Anthropic code-execution-with-MCP 98.7% token cut.
- *When*: any reusable procedure or domain knowledge beyond a few lines.

**T21. Sandboxing, permissions, and classifiers.**
- *How*: OS sandbox (Seatbelt/bubblewrap/seccomp), network proxy with domain allowlist, protected paths (`.git`, config dirs), credentials outside sandbox (proxy/vault), rule engine (`Tool(specifier)`), approval escalation with justification + reusable prefix rules, LLM action classifier that is reasoning-blind, prompt-injection probe on tool outputs.
- *Evidence*: −84% prompts with sandbox; auto mode FPR/FNR; Cursor auto-review ~4% blocks; Codex cloud restricted internet.
- *When*: sandbox by default; classifier for autonomy with human escalation on repeated denials.

**T22. Checkpoints and rewind.**
- *How*: file snapshots per user turn (Claude Code, only tool-mediated edits), shadow git repos (Gemini, Cline, opencode), VM/disk snapshots (Devin blockdiff, Cursor cloud), conversation rewind to cached prefix.
- *Evidence*: product convergence; rewind is cache-friendly vs compaction.
- *When*: always locally; VM snapshots for cloud agents; note Bash side effects need VCS or container snapshots.

**T23. Reasoning management.**
- *How*: interleaved/adaptive thinking between tool calls; persist encrypted reasoning items and `phase` metadata (OpenAI); effort per role and per phase ("reasoning sandwich" xhigh-high-xhigh); `think` tool for models without interleaved thinking; don't clear thinking blocks aggressively.
- *Evidence*: Tau-Bench 73.9%→78.2% by passing reasoning; LangChain xhigh-only 53.9% (timeouts) vs high 63.6% vs sandwich 66.5%; think tool +54% relative on airline; April postmortem thinking-clearing bug.
- *When*: always preserve reasoning continuity; tune effort by phase.

**T24. Environment bootstrap and agent-friendly test harnesses.**
- *How*: inject environment snapshot (cwd, OS, git status, available toolchains) at start (Claude Code env block ~280 tokens + git snapshot; Factory "as shell command output"; LangChain LocalContextMiddleware); setup scripts + snapshots (Codex cloud, Jules, Devin Blueprints, Cursor environment.json); tests that print summaries and support fast sampling.
- *Evidence*: Factory reduced redundant commands; Codex cloud container caching −90% median completion time; C-compiler harness lessons.
- *When*: always.

**T25. Minimalism as a baseline.**
- *How*: bash-only, linear history, tiny prompt (mini-swe-agent, pi, Terminus); add components only with evals.
- *Evidence*: mini-swe-agent >74% SWE-bench Verified; DeepSWE pilot (n=10) parity/better; GPT-5-Codex "less is more"; but LangChain/Factory show large gains from targeted harness additions.
- *When*: always keep a minimal baseline profile in the toolkit for A/B comparison.

---

## 4. Design implications for a componentized harness toolkit

Principles derived from the evidence: (a) every component is optional and measurable (A/B against a minimal baseline); (b) per-model **profiles** select prompts/tools/edit formats/thresholds; (c) the transcript is an append-only event log, and the model context is a *view* over it; (d) everything dynamic enters at the tail; (e) "hands" are swappable behind `execute(name, input)`; (f) harness changes are intelligence-affecting and ship with evals.

Suggested components and interfaces (TypeScript-style sketches):

1. **EventLog / SessionStore** (Managed Agents session, OpenHands events, Claude SessionStore)
   ```ts
   interface EventLog { append(sessionId, events: Event[]): Promise<void>; read(sessionId, range?): AsyncIterable<Event>;
     fork(sessionId, atEventId): Promise<SessionId>; truncate(sessionId, atEventId): Promise<void> }
   type Event = UserMessage | AssistantBlock | ToolCall | ToolResult | Reminder | Compaction | Checkpoint | ModelSwitch | PermissionDecision | SubagentLink
   ```
   Supports resume/fork/rewind, subagent sub-logs (`parentToolUseId`), crash recovery (`wake(sessionId)`).

2. **ModelAdapter** (provider-neutral streaming; preserves opaque reasoning, `phase`, cache keys)
   ```ts
   interface ModelAdapter { stream(req: ModelRequest): AsyncIterable<ModelDelta>; countTokens(req): Promise<number>;
     capabilities: { parallelTools, freeformTools, interleavedThinking, serverCompaction, contextWindow, cacheControl } }
   ```

3. **ModelProfile** (the key abstraction) — `{ systemPromptTemplate, toolSet, editFormat: 'str_replace'|'apply_patch'|'search_replace'|'whole', readBeforeEdit: 'strict'|'relaxed'|'off', todoTool: boolean, reminderPolicy, compaction: {trigger, strategy}, effortByPhase, truncation: {inlineChars, headTail} }`. Ship profiles for Claude, GPT/Codex, Gemini, open models, and "minimal".

4. **ContextAssembler** — builds the request as layers `[staticSystem, tools(nonDeferred), projectInstructions, conversationView, tailReminders]`, places cache breakpoints, reports cache-break reasons.
   ```ts
   interface ContextAssembler { build(log: EventLog, profile, state): ModelRequest; explainCacheMiss(prev, next): string[] }
   ```

5. **ToolSpec + ToolRegistry**
   ```ts
   interface ToolSpec<I,O> { name; description; input: JSONSchema | {grammar: 'lark', definition}; readOnly: boolean;
     deferred?: boolean; searchHint?: string; permissionKey(input): string /* e.g. Bash(npm test) */;
     outputPolicy: { maxInlineChars, spillToFile: boolean, failureExcerpt: 'headTail' }; run(input, ctx): Promise<O> }
   ```
   Registry supports deferral + `tool_search`, aliases (swap built-in Bash for a remote one), MCP import, namespacing.

6. **ToolScheduler** — RW-lock parallelism (read-only concurrent, mutating serial), start-on-stream, timeouts with auto-background, `PostToolBatch` emission, cancellation.

7. **ExecutionEnvironment ("hands")**
   ```ts
   interface Environment { exec(cmd, {cwd, timeoutMs, pty?, background?}): Promise<ExecResult|SessionHandle>;
     writeStdin(session, chars, yieldMs); readFile; writeFile; snapshot(): Promise<SnapshotId>; restore(id); provision?(resources) }
   ```
   Implementations: local, local+sandbox (Seatbelt/bubblewrap policy object), Docker/`docker exec` stateless, remote VM, Managed-style lazy provisioning. Credentials injected via proxy, never into env.

8. **EditEngine** — pluggable format parsers + matcher ladder (exact → whitespace → fuzzy with disproportionate-match guard → optional LLM repair) + FileStateTracker (read hashes, staleness, partial-read flags) + post-edit **DiagnosticsProvider** (LSP/linter; severity filter; per-file cap).

9. **PermissionEngine** — modes, `Tool(specifier)` allow/ask/deny rules, sandbox-aware auto-allow, escalation requests with justification and reusable prefix rules, optional **ActionClassifier** (reasoning-blind input: user messages + tool calls; denial counters → human escalation), injection probe on tool outputs.

10. **HookBus** — typed events (`SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolBatch, PreCompact, PostCompact, SubagentStart/Stop, Stop, ModelSwitch, FileChanged`) with a uniform decision contract `{decision: allow|deny|ask|defer|block, updatedInput?, additionalContext?, continuationPrompt?}`; handlers: in-process, command, HTTP, LLM prompt, agent.

11. **ContextPolicy pipeline** — composable stages run before each request: `ObservationMasker(keepRecentToolTokens, protectTools)`, `Summarizer(template, anchored: boolean, verifyProbe: boolean, model)`, `Rehydrator(recentFiles: 5, planFile, skills: {perSkill, total}, instructions)`, `HandoffReset(artifactSchema)`, `HistoryFileExporter`. Each stage emits `Compaction` events with pre/post tokens. Thrash guard.

12. **InstructionLoader** — hierarchical AGENTS.md/CLAUDE.md/GEMINI.md discovery with root markers, byte budgets, imports, path-scoped rules activated by `FileRead` events, trust gating.

13. **MemoryStore** — index file with line/byte caps + typed topic files read on demand; write-time validation reminders.

14. **SkillCatalog** — discovery roots, listing budget (fraction of context), invocation → body injection or fork-to-subagent, bundled script execution, tool gating, re-attachment after compaction.

15. **AgentOrchestrator** — `spawn({type:'fresh'|'fork', brief, tools, model, effort, isolation:'worktree'|'none', maxTurns, background}) → AgentHandle{result(), send(msg), stop()}`; depth/concurrency limits; result contract (text or JSON schema, size hint); budget roll-up; workflow runtime for scripted fan-out with cache warm-up hold.

16. **Planner / Verifier / Goal** — optional plan tool with tail echo; plan-file persistence; `CompletionGate` interface `(log) → {done: boolean, reason, continuationPrompt}` implemented by command checks, rubric graders (separate context), or small-model goal evaluators; critic hooks on plans/diffs.

17. **LoopDetector** — identical-call counters, content-repeat hashing, per-file edit counters, periodic LLM judge; actions: inject guidance, ask human, stop.

18. **ModelRouter** — role → model map (`main, explore, summarize, title, fetchExtract, oracle, classifier`), cache-cost-aware switching, fallback chains on errors/refusals.

19. **Protocol adapters** — Claude-style `stream-json`, Codex app-server JSON-RPC (Thread/Turn/Item, approvals as server→client requests), ACP (`initialize, session/new, session/prompt, session/update, session/request_permission, fs/*, terminal/*, session/cancel`; https://agentclientprotocol.com/protocol/overview), Managed-Agents-style `{domain}.{action}` events, with steering (`turn/steer` + expected turn id) and interrupts.

20. **Telemetry & Eval kit** — per-turn tokens/cost/cache read vs write, cache-miss attribution, tool error rates, compaction quality probes (Factory-style recall/artifact/continuation/decision questions), pass@k/pass^k, isolated trials, resource floor/ceiling per task, contamination controls (sealed git history, restricted internet), profile A/B runner.

Recommended "shapes" to assemble from these parts:
- **Minimal**: ModelAdapter + bash Environment (stateless) + EventLog + truncation + cost limit (mini-swe-agent/pi parity baseline).
- **Interactive coding**: + EditEngine/diagnostics + PermissionEngine/sandbox + InstructionLoader + SkillCatalog + ContextPolicy(mask→summarize→rehydrate) + steering + checkpoints.
- **Long-running autonomous**: + CompletionGate (rubric grader) + LoopDetector + plan file + HandoffReset + auto-mode classifier + VM snapshots.
- **Research/fan-out**: + AgentOrchestrator (read-only explorers on fast models, parallel tools, results to files) + workflow runtime.

---

## 5. Open questions

1. **Compaction vs reset/handoff vs trained summarization**: Amp reversed itself within seven months; Anthropic found resets better for "context anxiety" models but simplified later; Cursor trains summarization in. What policy wins for non-co-trained models, and how do we measure summary loss cheaply (probe questions? downstream task success)?
2. **Do todo/plan tools still help frontier models?** Warp +2% (GPT-5 era) vs Claude Code/Amp removal for newer Claude models. Needs per-profile ablations.
3. **Fuzzy edit matching**: silent-misapply risk vs fewer failed edits — no published comparison of Claude-style strict vs opencode/Gemini tolerant ladders.
4. **Semantic search vs agentic grep**: Cursor measured gains (+12.5% offline, +2.6% retention on large repos) while Anthropic recommends starting with agentic search; likely repo-size dependent.
5. **How minimal can the harness be?** mini-swe-agent/pi results vs LangChain's +13.7 pp from harness additions; the DeepSWE comparison is n=10. The toolkit should make these comparisons routine.
6. **Sub-agent value per token**: +90% on breadth research at ~15x tokens; Cognition's single-writer rule; Claude Code now prompts for restraint. Where is the break-even for coding tasks?
7. **Classifier-based permissions**: 17% FNR on real overeager actions (Anthropic) — acceptable only with sandboxing; how to combine with deterministic policies and injection probes for third-party toolkits without a hosted classifier?
8. **Training-distribution lock-in**: how much performance is lost when a model runs in a foreign harness (tool names, edit format, reminder style)? SWE-1.5's lower scores elsewhere were blamed on tool-call failures.
9. **Cache economics of routing and mid-session changes**: need a cost model (cache read ~10% of input price; switches re-read the transcript at full price) built into the router and ContextAssembler.
10. **Benchmark validity**: contamination (Cursor: 63% of successful SWE-bench Pro resolutions retrieved the fix), infra noise (+6 pp), vendor-run evals of their own methods (Factory compression). Any toolkit claims need sealed environments and resource-specified tasks.
11. **Protocol convergence**: Claude stream-json, Codex app-server, ACP, Managed Agents events all model thread/turn/item + approvals + steering; is a single internal event schema with adapters sufficient, or do approvals/steering semantics diverge too much?
