# harness-forge architecture

harness-forge is a toolkit for assembling **the agent harness a task needs**, from small, swappable, measurable components. A harness = a tiny agent loop + a chosen set of components. The research behind every design decision lives in `research/` (8 reports, 2026-09).

```
┌──────────────────────────── Surfaces ───────────────────────────────────────┐
│ hforge CLI · harness specs (JSON/TS) · blueprints · Claude Code / Codex      │
│ overlays (hooks, agents, skills generated from the same components)          │
└──────────────────────────────────▲──────────────────────────────────────────┘
                         AgentEvent stream (journal, telemetry, UIs)
┌──────────────────────────────────┴──────────────────────────────────────────┐
│  Session (core loop)  ── HookBus (policy / transform / observer tiers)       │
│     ├─ ModelProvider + ModelMiddleware (retry, fallback, router, recorder)  │
│     ├─ Tools (fs, edit/apply_patch, shell, search, todo, goal, ask, …)      │
│     ├─ ContextStrategy (epochs: mask → summarize → handoff reset)           │
│     └─ PermissionResolver (rules → model approver → deny-and-continue)      │
│  Autonomy: stop gates · verifiers · goal tracker · stuck detector · budget  │
│            nudges · integrity guards · checkpoints · journal · outer loop   │
│  Orchestration: subagents · topologies (fan-out, best-of-N, eval-optimize…) │
└──────────────────────────────────┬──────────────────────────────────────────┘
                              Environment port
┌──────────────────────────────────┴──────────────────────────────────────────┐
│ memory (tests) · local · seatbelt (macOS) · bwrap (Linux) · worktree ·      │
│ docker · remote adapters                                                     │
└──────────────────────────────────────────────────────────────────────────────┘
```

## Design invariants

1. **Append-only transcript within an epoch.** Nothing already sent to the model is edited. Reminders, steering, verifier feedback and hook context are *appended* (as text parts after tool results, or as trailing user messages). This keeps prompt caches warm (Manus: cache hit rate is the #1 cost lever; ~100:1 input:output) and satisfies the "preserved thinking" check on current Claude models, where editing earlier turns invalidates thinking blocks.
2. **Epochs, not history surgery.** Context reduction (observation masking, summarization, handoff resets) happens only at an *epoch boundary*: the context strategy returns seed messages for a fresh, again append-only transcript. The full history across epochs stays in `Session.history` and the journal (the log is the source of truth; the model sees a view).
3. **Frozen prefix per epoch.** System prompt sections and tool specs are frozen when an epoch starts, tool specs sorted by name. Dynamic state never goes into the prefix.
4. **Harness owns truth; the agent owns claims.** Completion, blocked and impossible are *claims* validated by harness code (verifiers, repeat checks). Evidence comes from harness-run commands, not agent prose. Budgets and statuses are harness state.
5. **Unknown states stop, never loop.** Empty or unrecognized model responses are bounded (`maxEmptyResponses`). Unrecognized stop reasons go through stop hooks and never auto-continue (Mastra #21897, ADK #5054).
6. **Hooks have explicit guarantees.** `policy` hooks always run and fail closed; `transform` hooks may mutate and short-circuit; `observer` hooks always run and can only add context. A deny can never be downgraded by a later hook (ADK #4910 let first-returns-wins skip governance hooks).
7. **Degradation is visible.** Truncation, unknown model capabilities, summarizer failures and similar events emit `degraded` hook events. They are never silent (LibreChat #15218).
8. **Every component is optional and measurable.** Harness scaffolding encodes assumptions about what the model can't do, and those expire as models improve (Anthropic, Claude Code turning off TodoWrite for newer models). Each component can be removed, and the eval kit supports ablations against a minimal baseline.
9. **Zero runtime dependencies in core.** Provider SDKs are optional peer dependencies loaded lazily. The TypeScript runs directly on Node ≥23.6 (type stripping) with no build step. This avoids the supply-chain and version-churn problems of frameworks (Mastra shipping three AI SDK majors; the 2026-06 npm hijack).

## Core contracts (`src/core/types.ts`)

| Contract | Purpose | Key members |
|---|---|---|
| `Message` / `ContentPart` | provider-neutral transcript | text, image, thinking (signature round-trips), tool_call, tool_result, opaque (provider blocks replayed verbatim) |
| `ModelProvider` | one model API | `generate(req, {onEvent})`, `countTokens?`, `capabilities?(model)` |
| `ModelMiddleware` | wraps model calls | retry, fallback, rateLimit, recorder, responseCache, callTimeout, router |
| `Tool` | an action | `name, description, inputSchema, annotations{readOnly, destructive, openWorld, untrustedOutput, exfiltration, parallelSafe, effect, repeatable}, execute(input, ctx)` |
| `Environment` | where tools act | `exec, readFile, writeFile, deleteFile?, exists, stat, listDir, resolve, snapshot?, restore?, fork?, dispose, describe?` |
| `HookRegistration` | lifecycle policy | `event, handler, tier, priority, matcher, timeoutMs, failMode` |
| `HarnessPlugin` | component bundle | `hooks, tools, middleware, systemSections, setup` |
| `ContextStrategy` | epoch transitions | `maybeTransition(state, session) → EpochTransition | null` |
| `PermissionResolver` | resolves `ask` | `(call, reason, session) → allow/deny` |
| `SessionHandle` | what tools/hooks see | state, usage, turn, messages(), emit, steer, requestStop(reason, status), requestContextReset, setModel, subscribe, contextUsage |
| `RunResult` | outcome | status ∈ completed, stopped, max_turns, budget_exceeded, aborted, refused, unverified, stuck, blocked, impossible, deferred, error |

### Lifecycle events (HookBus)

`session.start → prompt.submit → [turn.start → model.request → model.response → (tool.call → permission.request? → tool.result | tool.error)* → turn.end]* → stop → session.end`, plus `compact.before/after`, `subagent.start/end`, `budget.warning/exceeded`, `stuck`, `checkpoint`, `notify`, `degraded`, `model.error`, `error`.

| Event | Honored outcomes |
|---|---|
| `tool.call` | `allow` (explicit approval), `deny` (`block` means the same), `ask` (→ `permission.request` hooks → `PermissionResolver` → headless default: deny), `updatedInput` |
| `permission.request` | `allow`, `deny` |
| `tool.result` | `updatedResult`, `block` (mark as error, append reason) |
| `stop` | `block` (refuse to stop; reason becomes feedback) |
| `prompt.submit` | `block` |
| `model.request` / `model.response` | `updatedRequest` / `updatedResponse` |
| `session.start`, `turn.start`, `turn.end`, `model.request`, `model.response` | no decisions; a fail-closed (policy) hook that throws or times out stops the run with status `error` |
| any | `addContext` (appended at next boundary), `stopSession {reason, status}` |

### The loop (`src/core/session.ts`)

Per turn:
1. Flush pending context (steers, hook context).
2. Let the context strategy start a new epoch if needed.
3. Build the request from the frozen prefix and the epoch transcript.
4. Run the `model.request` hooks.
5. Call the provider through the middleware chain.
6. Account usage and cost.
7. Run the `model.response` hooks.
8. Append the assistant message.
9. If there are tool calls:
   - validate input (schema, size guard)
   - run `tool.call` policy, then permission resolution
   - execute parallel-safe runs concurrently, others serially, with timeouts and abort
   - truncate at insertion, spilling to `.harness/spill/`
   - run `tool.result` hooks
   - append one user message: all results plus pending context
10. If there are no tool calls:
    - max-tokens continuation
    - pending steers win
    - structured-output check
    - run `stop` hooks, where `block` feeds back and continues

## Component layers

| Layer | Directory | Highlights |
|---|---|---|
| Providers | `src/providers/` | Anthropic (official SDK, streaming, caching layout, opaque block replay), OpenAI-compatible (covers OpenRouter/vLLM/Ollama/Gemini-compat), Scripted (deterministic tests/replay), middleware |
| Tools | `src/tools/` | read/write/edit/multi_edit (read-before-edit and staleness), apply_patch (V4A for GPT-family), bash + background processes, glob/grep (rg or portable fallback), todo + planning plugin |
| Environments | `src/env/` | memory, local; sandboxes and worktrees (see catalog) |
| Autonomy | `src/autonomy/` | verifiers (command, file, todo, LLM judge), stop gate, goal tracker (complete/blocked/impossible), stuck detector + recovery ladder, LLM loop judge, budget governor + shared pools, auto-continue nudges, integrity guards (protected paths, kill switch, steer file, test ratchet, diff integrity), human proxies (ask_human, model approver, deny-and-continue), git checkpoints, JSONL journal + resume, outer loop (task sources, episodes, rollback, parking, circuit breaker), notifications |
| Prompts | `src/prompts/` | versioned, attributed snippets: autonomous framing, continuation, completion audit, blocked audit, impossible exit, anti-reward-hacking, evaluator skepticism, loop judge, handoff and summary templates |
| Context | `src/context/` | epoch strategies, model context profiles, artifact tracking |
| Guardrails | `src/guardrails/` | permission rules, shell analysis, secrets, rule-of-two / taint, quarantine, MCP pinning, Claude-format command hooks |
| Orchestration | `src/orchestration/` | subagents, topologies, worktree pools, topology selector |
| Telemetry / Evals | `src/telemetry/`, `src/evals/` | traces, OTel GenAI export, reports, eval suites, graders, pass@k/pass^k, paired comparisons, ablations |
| Integrations | `src/integrations/` | MCP client, skills loader, instruction files (AGENTS.md/CLAUDE.md), memory store, web fetch |
| Overlays / Engines | `src/overlays/`, `src/engines/` | generate Claude Code / Codex configurations (hooks, subagents, skills, loop scripts); drive `claude -p` / `codex exec` as episode engines |
| Compose | `src/compose/` | harness specs, component registry, blueprints, recommender, LLM designer |
| CLI | `src/cli/` | `hforge` |

## Why these choices (framework deficiencies we address)

| Deficiency seen in ADK / Mastra / LibreChat / LangGraph / others | harness-forge answer |
|---|---|
| Loop termination = a step cap; runaway loops on new provider states | Typed statuses, bounded empty-response handling, stop hooks, goal tracker, budgets as first-class state |
| No stuck detection in any of the three | `stuckDetector` (repeat, error-loop, error-streak, oscillation, no-progress, stop-churn) + `loopJudge` + escalating recovery ladder |
| Hooks skipped by short-circuit; errors swallowed (fail open) | Tiered HookBus with documented composition; policy tier fails closed |
| Context mutated in place, cache busting, silent emergency truncation | Epoch model, append-only reminders, visible `degraded` events |
| Resume replays side effects; cancellation incomplete | Tool `effect` annotations; journal resume resolves dangling calls by effect; one abort signal threaded to model, tools and exec |
| Framework-hidden prompts ("can't see what's sent") | Requests are plain data (`buildRequest()`); `recorder` middleware; ScriptedProvider shows exact requests in tests |
| Provider lock-in / vendored SDK majors | Thin neutral message model; lazy optional SDKs |
| Weak autonomy: agents ask permission, declare victory early, tamper with tests | autoContinue, goal tracker with harness verification, integrity guards, explicit impossible/blocked exits, fresh-context judges |
| No sandbox by default | Environment port with OS sandboxes (Seatbelt tested on macOS; bwrap and Docker generate their arguments but have not been run on a real host, see `VALIDATION.md`); `auto` falls back to local with a warning when no sandbox is available; path confinement even for local |

See `docs/COMPONENTS.md` for the catalog, and the skill's `plugin/skills/harness-forge/references/task-analysis.md` and `blueprints.md` for how to choose a harness shape.
