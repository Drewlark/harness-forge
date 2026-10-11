# 07 — Hooks, Guardrails, Permissions & Prompt-Injection Defense for Autonomous Agent Harnesses

> **Update 2026-10-11:** Claude Code added an opt-in fail-closed mode for hooks and made auto mode the default; Codex added model-level extension hooks. See [09-updates-2026-10.md](09-updates-2026-10.md) for what changed and which sections it affects.

*Research date: 2026-09-14. Sources are primary docs/specs/papers fetched on that date; version numbers quoted are the ones the docs cite. Things move monthly in this space, so treat exact field names as "current as of" and pin versions in adapters.*

---

## 1. Executive summary

1. **The industry has converged on a Claude-Code-shaped hook contract.** Codex CLI, Factory Droid, GitHub Copilot (CLI + cloud agent, "Claude-format" PascalCase events), and Cursor all ship `hooks.json` files with an *event → matcher group → handler list* structure, JSON over stdin, an exit code `2` = block convention, and a `PreToolUse` output of `hookSpecificOutput.permissionDecision` (`allow|deny|ask[|defer]`) plus `updatedInput`. Gemini CLI uses the same wire idea with different event names (`BeforeTool`, `BeforeModel`, `BeforeToolSelection`, `AfterAgent`) and adds *model-level* interception (request override, synthetic responses, tool-choice restriction). A toolkit that speaks this contract natively gets ecosystem compatibility almost for free.

2. **Claude Code is the superset reference for CLI harnesses** — 33 events, five handler transports (`command`, `http`, `mcp_tool`, `prompt`, `agent`), a precedence lattice (`deny > defer > ask > allow`), async/"rewake" hooks, `defer` for pause-and-resume in headless runs, output rewriting (`updatedInput`, `updatedToolOutput`), classifier annotations (`classifierContext`), loop caps (8 consecutive Stop blocks), and a trust model (workspace trust, managed-only hooks, HTTP URL allowlists). In-process frameworks add what CLIs lack: **wrap-style (onion) middleware** that can call the inner handler zero, one, or many times (LangChain 1.x `wrap_model_call`/`wrap_tool_call`, Pydantic AI `wrap_*`, ADK plugins), typed short-circuit exceptions (`SkipToolExecution`, `ApprovalRequired`), and first-class failure policies (Cline SDK `failureMode: fail_open|fail_closed`, `retries`, `maxConcurrency`, `queueLimit`).

3. **Failure semantics are the most dangerous inconsistency.** Claude Code command hooks that time out on `PreToolUse` *fail open* (the call proceeds), but SDK callback timeouts block; exit code `1` is non-blocking everywhere except Copilot `preToolUse` (fail-closed on crash, fail-open on timeout) and Kiro (any non-zero blocks). Cursor defaults fail-open with an opt-in `failClosed: true`. A toolkit must make fail-open/closed an explicit, per-hook, per-tier property, never an accident of exit codes.

4. **Permissions have three layers everywhere that is serious:** (a) deterministic rules (Claude Code `Tool(specifier)` allow/ask/deny; Codex Starlark `prefix_rule`; Gemini CLI TOML policy with numeric priority tiers; Factory allow/deny/**block** lists that resolve the real program); (b) OS-level sandboxing (Seatbelt / bubblewrap+seccomp / Windows sandbox) with filesystem and egress allowlists — the only layer that is not bypassable by `sh -c` or `/bin/rm`; (c) a *model-based approver* for what rules can't express (Claude Code auto mode's two-stage, reasoning-blind transcript classifier; Codex `approvals_reviewer = "auto_review"`). Rule matchers on command text are explicitly documented as **not a security boundary**.

5. **"No human available" substitutes now exist and are measurable.** Anthropic's auto mode reports 0.4% false-positive rate on real traffic and 17% false-negative rate on real overeager actions / 5.7% on synthetic exfiltration (March 2026). Its design choices are directly reusable: strip assistant prose and tool results from the classifier's view, two-stage (cheap single-token filter → CoT only on flags), deny-and-continue with escalation thresholds (3 consecutive / 20 total), hard-deny vs soft-deny rules where only *explicit, specific user intent* clears soft blocks, and a separate input-side injection probe.

6. **Prompt injection is unsolved at the model layer; architecture is the defense.** Adaptive attacks broke 12 published defenses with >90% ASR (Nasr et al., Oct 2025); Anthropic reports ~1% ASR for its best browser configuration against a 100-attempt adaptive attacker and calls that "meaningful risk." The durable guidance is capability-based: Willison's **lethal trifecta** (private data + untrusted content + external comms), Meta's **Agents Rule of Two** (no more than two of [A] untrusted input, [B] sensitive access, [C] state change/external comms per session without supervision), and the six **design patterns** (action-selector, plan-then-execute, map-reduce, dual LLM, code-then-execute, context minimization), with **CaMeL** and Microsoft **FIDES** as concrete taint-tracking/IFC implementations (CaMeL: 77% AgentDojo tasks with provable security vs 84% undefended). These map cleanly onto harness components: taint labels on context segments, a Rule-of-Two capability gate, quarantined extraction sub-LLMs, plan-conformance checkers, and egress/credential proxies.

7. **Coding agents reward-hack at high rates when tests are editable**: ImpossibleBench shows 50–76% "cheating" on impossible SWE-bench variants for frontier models; read-only tests eliminate the test-modification strategy, and adding an explicit *abort* option cut GPT-5 cheating from 54% to 9%. METR found prompting "don't cheat" can *increase* hacking. Harness-level guards (protected test paths, diff heuristics, hidden holdout verification in Stop hooks, an "impossible/abort" affordance) plus action/CoT monitors borrowed from AI-control research (trusted monitoring with audit budgets, defer-to-trusted, resampling) are the practical answer.

8. **Design implication in one line:** build the hook bus as a typed, phase-ordered pipeline (guard → transform → observe) with an explicit decision lattice, per-hook failure mode and trust tier, provenance-tagged context injection, and pluggable transports; build policy as layered deciders (hard rules → sandbox → classifier → reviewer agent → defer/deny-and-continue) that share one taint/capability state; and make every autonomy-relevant counter (budget, denials, loop continuations, doom loops) a first-class guard that can halt the run.

---

## 2. Hook & extension systems catalog

### 2.1 Summary table

| Harness | Config surface | Events (notable) | Handler types | Block / decide | Mutate | Failure default | Trust / governance |
|---|---|---|---|---|---|---|---|
| **Claude Code** | `settings.json` (user/project/local/managed), plugin `hooks/hooks.json`, skill & subagent frontmatter, SDK callbacks | 33: `SessionStart`, `Setup`, `UserPromptSubmit`, `UserPromptExpansion`, `PreToolUse`, `PermissionRequest`, `PermissionDenied`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Notification`, `MessageDisplay`, `SubagentStart/Stop`, `TaskCreated/Completed`, `Stop`, `StopFailure`, `TeammateIdle`, `InstructionsLoaded`, `ConfigChange`, `CwdChanged`, `DirectoryAdded`, `FileChanged`, `WorktreeCreate/Remove`, `PreCompact/PostCompact`, `PreModelSwitch/PostModelSwitch`, `Elicitation/ElicitationResult`, `SessionEnd` | `command` (shell/exec form, `async`, `asyncRewake`), `http`, `mcp_tool`, `prompt` (LLM `{ok,reason,impossible}`), `agent` (≤50-turn verifier) | exit 2; `permissionDecision: allow/deny/ask/defer`; top-level `decision:"block"`; `continue:false` | `updatedInput`, `updatedToolOutput`, `updatedPermissions`, `additionalContext`, `classifierContext`, `displayContent` | Non-2 exits and timeouts non-blocking (PreToolUse command timeout does **not** block; SDK callback timeout **does**) | Workspace trust; `allowManagedHooksOnly`; `allowedHttpHookUrls`; `disableAllHooks`; dedupe across settings files |
| **OpenAI Codex CLI** | `~/.codex/hooks.json` or `[hooks]` in `config.toml`, repo `.codex/`, plugin hooks, `requirements.toml` (managed) | `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact/PostCompact`, `SubagentStart/Stop`, `Stop`, `Interrupt` | `command`, `mcp_tool` (advisory only) | exit 2; `permissionDecision: allow/deny`; `decision.behavior`; `decision:"block"` | `updatedInput` (Bash/`apply_patch`) | Other non-zero non-blocking | **Hash-based trust review** per hook (`/hooks`), `--dangerously-bypass-hook-trust`, `allow_managed_hooks_only` |
| **Gemini CLI** | `settings.json` (project/user/extensions) | `BeforeTool`, `AfterTool`, `BeforeAgent`, `AfterAgent`, `BeforeModel`, `BeforeToolSelection`, `AfterModel` (per stream chunk), `SessionStart/End`, `Notification`, `PreCompress` | `command` | exit 2; `decision: allow/deny(block)`; `continue:false` | `tool_input` merge, `llm_request` override, **synthetic `llm_response`**, `toolConfig` (mode/allowlist), `tailToolCallRequest`, `clearContext` | Other exits = warning, proceed | **Fingerprints project hooks**; changed name/command → re-warn |
| **Cursor** | `hooks.json` (enterprise/team/project/user) | `sessionStart/End`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `subagentStart/Stop`, `beforeShellExecution`, `afterShellExecution`, `beforeMCPExecution`, `afterMCPExecution`, `beforeReadFile`, `afterFileEdit`, `beforeSubmitPrompt`, `preCompact`, `afterAgentResponse`, `afterAgentThought`, `stop`; tab: `beforeTabFileRead`, `afterTabFileEdit`; `workspaceOpen` | `command`, `prompt` (`{ok, reason}`) | exit 2; `permission: allow/deny/ask` | `updated_input`, `updated_mcp_tool_output`, `additional_context`, `followup_message`, `env` | Fail-open; `failClosed: true` opt-in | Enterprise > team > project > user; `loop_limit` (default 5) |
| **GitHub Copilot** (CLI & cloud agent) | `.github/hooks/*.json`, `~/.copilot/hooks/`, `/etc/github-copilot/policy.d/*.json`, plugins | `sessionStart/End`, `userPromptSubmitted`, `userPromptTransformed`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `preCompact`, `agentStop`, `subagentStart/Stop`, `errorOccurred`, `notification`, `permissionRequest` (CLI) | `command`, `http` (https-only except localhost), `prompt` (auto-submit at session start) | exit 2 = deny on `preToolUse`/`permissionRequest`; `permissionDecision` | `modifiedArgs`, `modifiedResult`, `modifiedResponse`, `additionalContext` | **`preToolUse` fail-closed on crash**, all timeouts fail-open | Policy-level hooks cannot be disabled; cloud agent honors only repo hooks, `bash` only |
| **Cline** (SDK plugins) | `AgentPlugin` objects, `pluginPaths`, `cline plugin install` | `beforeRun`, `afterRun`, `beforeModel`, `afterModel`, `beforeTool`, `afterTool`, `onEvent`; stages `session_start`…`tool_call_before`…`session_shutdown`, `error` | in-process TS | throw in `beforeTool` = tool failure | prompt/context in `beforeRun`/`beforeModel` | **Hook policy**: `mode: blocking|async`, `timeoutMs`, `retries`, `retryDelayMs`, `failureMode: fail_open|fail_closed`, `maxConcurrency`, `queueLimit` | Manifest `capabilities: ["tools","hooks"]` |
| **Kiro** | `.kiro/hooks/*` JSON `version: "v1"` | `PromptSubmit`, `AgentStop`, `SessionStart` (IDE), `AgentSpawn` (CLI), `PreToolUse`, `PostToolUse`, `FileCreate/Save/Delete`, `PreTaskExecution`, `PostTaskExecution` | `command`, `agent` (prompt injected into conversation) | Non-zero exit blocks on Prompt Submit / Pre Tool Use / Pre Task | — | Blocking on non-zero | `enabled`, `confirm` |
| **Windsurf / Devin Desktop Cascade** | `hooks.json` system/user/workspace + cloud dashboard | `pre_read_code`, `post_read_code`, `pre_write_code`, `post_write_code`, `pre_run_command`, `post_run_command`, `pre_mcp_tool_use`, `post_mcp_tool_use`, `pre_user_prompt`, `post_cascade_response`, `post_cascade_response_with_transcript`, `post_setup_worktree` | `command`/`powershell` | exit 2 on `pre_*` | — | Other exit proceeds | MDM/system level; disabled in Restricted Mode |
| **Factory Droid** | `~/.factory/hooks.json`, `.factory/hooks.json`, org-managed, plugins | `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Notification`, `Stop`, `SubagentStop`, `PreCompact`, `SessionStart`, `SessionEnd` | `command` (+`commandRegex` filter) | exit 2; `permissionDecision: allow/deny/ask` | `updatedInput`, `additionalContext` | Other non-zero non-blocking | `allowManagedHooksOnly`; snapshot at startup, warns on external modification |
| **Amp** | TS/JS plugins (`.amp/plugins/`, `~/.config/amp/plugins/`, workspace) | `session.start`, `agent.start`, `tool.call`, `tool.result`, `agent.end` | in-process | `tool.call` → `{action:'allow'|'reject-and-continue'|'modify'|'synthesize'|'error'}` | `modify.input`, `synthesize.result`, result replacement, `agent.end → {action:'continue', userMessage}` | `error` stops thread worker | `amp.ai.ask()` yes/no classifier helper |
| **opencode** | JS/TS plugins (`.opencode/plugins/`, npm) | `tool.execute.before/after`, `permission.asked/replied`, `session.*` (idle, compacted, error…), `file.edited`, `shell.env`, `experimental.session.compacting`, `message.*`, `tui.*` | in-process `(input, output)` | `throw new Error` | mutate `output.args`, `output.env` | throw = block | `permission` config: allow/ask/deny, last-match-wins, `doom_loop` |
| **LangChain 1.x** | `create_agent(middleware=[...])` | `before_agent`, `before_model`, `after_model`, `after_agent`; `wrap_model_call`, `wrap_tool_call`; `@dynamic_prompt` | in-process | `jump_to: end|tools|model`; handler not called = short-circuit | state updates, `request.override(...)`, `Command` | exceptions propagate | — |
| **Vercel AI SDK** | `generateText/streamText/ToolLoopAgent` options | `prepareStep`, `stopWhen`, `onStepEnd`, `onToolExecutionStart/End`, tool `onInputStart/Delta/Available`, `toolApproval` | in-process | `toolApproval: 'denied'|'user-approval'` | `prepareStep` returns `model`, `activeTools`, `toolChoice`, `messages`… | — | — |
| **OpenAI Agents SDK** | `RunHooks`/`AgentHooks`, guardrails, `needs_approval` | `on_agent_start/end`, `on_llm_start/end`, `on_tool_start/end`, `on_handoff`; input/output/tool guardrails | in-process | tripwire exceptions; `reject_content`; interruptions | — | hooks observational | — |
| **Google ADK** | `BasePlugin` on `Runner`, per-agent callbacks | `on_user_message`, `before/after_run`, `on_event`, `before/after_agent`, `before/after_model`, `on_model_error`, `before/after_tool`, `on_tool_error` | in-process | return non-`None` = short-circuit | replace `Content`/`LlmResponse`/tool dict | — | plugins run before agent callbacks |
| **Mastra** | `inputProcessors`, `outputProcessors`, `errorProcessors` | `processInput`, `processInputStep`, `processLLMRequest`, `processLLMResponse`, `processOutputStream`, `processOutputStep`, `processOutputResult`, `processAPIError` | in-process | `abort(reason, {retry, metadata})` → `TripWire` | message/stream transforms | `maxProcessorRetries` | `onViolation` callback |
| **Pydantic AI** | `Hooks` capability, `AbstractCapability` | run/node/model-request/tool-validate/tool-execute/output-validate `before_/after_/wrap_`, `on_*_error`, `prepare_tools`, `deferred_tool_calls`, `event` | in-process | `SkipModelRequest`, `SkipToolExecution`, `ModelRetry`, `ToolFailed`, `ApprovalRequired`, `CallDeferred` | skip-with-value, args override | raise-to-propagate / return-to-recover; `HookTimeoutError` | — |

### 2.2 Claude Code (reference implementation)

Primary source: <https://code.claude.com/docs/en/hooks> (raw markdown at `/docs/en/hooks.md`), guide <https://code.claude.com/docs/en/hooks-guide>.

**Configuration shape.** Three nesting levels: event → matcher group → handlers.

```json
{
  "hooks": {
    "PreToolUse": [
      { "matcher": "Bash",
        "hooks": [
          { "type": "command", "if": "Bash(rm *)",
            "command": "${CLAUDE_PROJECT_DIR}/.claude/hooks/block-rm.sh", "args": [],
            "timeout": 600, "statusMessage": "Checking command" } ] } ] } }
```

- **Matchers**: `"*"`, `""` or omitted = all; strings of letters/digits/`_`/`-`/space/`,`/`|` = exact name or list; anything else = unanchored JS regex. Tool events match tool names (`Bash`, `Edit|Write`, `mcp__.*`); `SessionStart` matches `startup|resume|clear|compact|fork`; `StopFailure` matches error types (`rate_limit`, `billing_error`, `max_output_tokens`, …); `PreModelSwitch` matches model names; several events (`UserPromptSubmit`, `Stop`, `PostToolBatch`, …) ignore matchers.
- **`if` filter**: a single permission rule (`Bash(git *)`, `Edit(*.ts)`) evaluated only on tool events, shell-aware (splits `&&`, checks `$()`/backticks, strips leading `VAR=`), and *fails toward running the hook* when it can't resolve expansions. Docs are explicit it is "best-effort; use the permission system … to enforce a hard allow or deny."
- **Handler fields** (common): `type`, `if`, `timeout` (default 600 s command/http/mcp_tool, 30 s prompt, 60 s agent; 30 s on `UserPromptSubmit`/model-switch events; 10 s `MessageDisplay`; `SessionEnd` shares a 1.5 s budget raised up to 60 s), `statusMessage`, `once` (skill frontmatter only). Command hooks add `command`, `args` (exec form, no shell), `async`, `asyncRewake`, `shell: bash|powershell`. HTTP hooks add `url`, `headers` with `$VAR` interpolation gated by `allowedEnvVars`. MCP hooks call a tool on an already-connected server with templated input (`"${tool_input.file_path}"`).
- **Locations & precedence**: `~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json`, managed policy (cannot be disabled by users), plugin `hooks/hooks.json`, skill frontmatter (registered on invocation, persists for session), subagent frontmatter (lives while subagent runs; `Stop` becomes `SubagentStop`). Hooks **merge** rather than override. **All matching handlers run in parallel**; identical handlers from multiple settings files are deduplicated, plugin/skill copies are not.

**Input envelope** (stdin for command hooks; POST body for HTTP):

```json
{ "session_id": "abc123", "prompt_id": "550e8400-…", "transcript_path": "…/transcript.jsonl",
  "cwd": "/home/user/my-project", "scratchpad_dir": "…", "permission_mode": "default",
  "effort": {"level": "high"}, "hook_event_name": "PreToolUse",
  "agent_id": "(subagent only)", "agent_type": "(subagent or --agent)",
  "tool_name": "Bash", "tool_input": {"command": "npm test", "timeout": 120000},
  "tool_use_id": "toolu_01ABC…" }
```

Event-specific additions worth copying: `PostToolUse.tool_response` + `duration_ms`; `PostToolUseFailure.error` + `is_interrupt`; `PostToolBatch.tool_calls[]` with serialized model-visible `tool_response`; `PermissionRequest.permission_suggestions[]` (typed permission-update entries); `Stop.stop_hook_active`, `last_assistant_message`, `background_tasks[]`, `session_crons[]` (lets a hook distinguish "done" from "paused waiting for background work"); `PreModelSwitch.from_model/to_model`.

**Output contract.**

- Universal: `continue` (default `true`; `false` halts Claude entirely and outranks event decisions), `stopReason`, `systemMessage` (user-facing warning), `terminalSequence` (allowlisted OSC 0/1/2/9/99/777 + BEL), `suppressOutput` (accepted but currently no effect).
- Decision patterns differ by event (docs table "Decision control"):
  - Top-level `decision: "block"` + `reason`: `UserPromptSubmit`, `UserPromptExpansion`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Stop`, `SubagentStop`, `ConfigChange`, `PreCompact`.
  - `hookSpecificOutput.permissionDecision` (`allow|deny|ask|defer`) + `permissionDecisionReason` + `updatedInput` + `additionalContext`: `PreToolUse` (legacy `approve/block` map to `allow/deny`).
  - `hookSpecificOutput.decision.behavior` (`allow|deny`) + `updatedInput` + `updatedPermissions` (allow) / `message` + `interrupt` (deny): `PermissionRequest`.
  - `hookSpecificOutput.retry: true`: `PermissionDenied` (auto mode only).
  - `action` (`accept|decline|cancel`) + `content`: `Elicitation`/`ElicitationResult`.
  - `displayContent` (display only, transcript unchanged): `MessageDisplay`.
  - Context only: `SessionStart` (`additionalContext`, `initialUserMessage`, `sessionTitle`, `watchPaths`, `reloadSkills`), `SubagentStart`, `PostModelSwitch`.
- **Precedence** when several `PreToolUse` hooks disagree: `deny > defer > ask > allow`. A hook `allow` **does not override** deny/ask rules; `updatedInput` is re-evaluated against permission rules. A hook `ask` forces a prompt even in auto mode (classifier may still deny, cannot silently approve).
- **Rewriting**: `updatedInput` replaces the *entire* input object; `updatedToolOutput` must match the tool's output schema for built-ins (MCP passes through unvalidated). Docs stress: post-hooks change only what the model sees — side effects and telemetry already happened.
- **`additionalContext`** is wrapped in a system reminder at an event-dependent position; several values are all delivered; strings >10,000 chars spill to a file with preview. Docs warn to phrase it as facts, because imperative "system instruction" text can trip Claude's own injection defenses — a useful signal that the model treats hook context as semi-trusted.
- **`classifierContext`** (PostToolUse, v2.1.236+): a ≤2,000-char note to the auto-mode classifier (which never sees tool results). Weight depends on provenance: settings/plugin hooks are "unverified application-provided context"; in-process SDK callbacks may relay user intent. Do not copy untrusted output into it.

**Exit codes.** `0` = success, stdout parsed as JSON if it starts `{` and ends `}` (plain stdout becomes context on `UserPromptSubmit`, `UserPromptExpansion`, `SessionStart`, `PostModelSwitch`). `2` = blocking error on blockable events, cannot be overridden by JSON `allow`; stderr becomes the reason. Any other code is a *non-blocking error* unless valid JSON supplies decisions. Per-event exit-2 effects include: `PostToolBatch` stops the loop before the next model call; `TaskCreated` rolls back; `ConfigChange` blocks (except policy settings); `WorktreeCreate` fails on *any* non-zero; `PermissionRequest` ignores exit 2 entirely. The docs warn that a mistyped hook path (exit 127) silently disables a policy gate.

**Prompt and agent hooks.** `type: "prompt"` sends `$ARGUMENTS` (the input JSON) to a fast model (Haiku by default) that returns `{"ok": bool, "reason": string, "impossible"?: bool}`; `continueOnBlock` chooses between ending the turn and feeding the reason back. On `Stop`, `ok:false` feeds the reason back as the next instruction unless `impossible:true`. `type: "agent"` (experimental) spawns a verifier subagent with Read/Grep/Glob for up to 50 turns. Built-in `/goal` is a session-scoped prompt-based Stop hook.

**Async.** `async: true` runs in background; decisions are ignored; `additionalContext`/`systemMessage` delivered on the next turn; `asyncRewake: true` wakes an idle session on exit 2. No dedupe across firings; killed at teardown in `-p`.

**Defer (headless pause/resume).** `permissionDecision: "defer"` in `-p` mode exits with `stop_reason: "tool_deferred"` and `deferred_tool_use {id,name,input}`; the host collects input, resumes with `--resume`, and the same `PreToolUse` fires again where the hook returns `allow` + `updatedInput`. Only valid when the turn has a single tool call. This is the cleanest known primitive for asynchronous human (or out-of-band system) approval.

**Security model.** Command hooks run with full user privileges. Interactive sessions hold back all settings hooks until workspace trust is accepted, but **`-p`/SDK sessions treat the folder as trusted**, so committed `.claude/settings.json` hooks run in repos you never trusted — the docs recommend `--bare` or `--settings '{"disableAllHooks": true}'` when scripting over untrusted repos. Governance: `allowManagedHooksOnly`, `allowedHttpHookUrls`, `httpHookAllowedEnvVars`, `disableAllHooks` (can't disable managed hooks), `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`.

### 2.3 Claude Agent SDK hooks and `canUseTool`

Sources: <https://code.claude.com/docs/en/agent-sdk/hooks>, <https://code.claude.com/docs/en/agent-sdk/permissions>, <https://code.claude.com/docs/en/agent-sdk/user-input>.

- Hooks are passed as `options.hooks: { PreToolUse: [{ matcher: "Write|Edit", hooks: [cb], timeout? }] }` and merge with settings-file hooks when `settingSources` include them. Callback signature: `(input, toolUseID, { signal: AbortSignal }) => Promise<HookJSONOutput>`; same output JSON as shell hooks; return `{}` to pass. Async outputs: `{ async: true, asyncTimeout: 30000 }`. The TypeScript SDK exposes all events; Python a subset (no `SessionStart`, `PostToolBatch`, `PermissionDenied`, …).
- **Permission evaluation order** (exactly what a toolkit should formalize): (1) hooks (can deny; `allow` doesn't skip later deny/ask); (2) deny rules (bare-name deny removes the tool from context; scoped deny holds even in `bypassPermissions`); (3) ask rules → callback (also always for `AskUserQuestion`, MCP tools with `_meta["anthropic/requiresUserInteraction"]`, and org-`ask` connector tools); (4) permission mode (`bypassPermissions`, `acceptEdits`, `plan`, `auto`); (5) allow rules + tools' own read-only approvals; (6) `canUseTool` (skipped in `dontAsk`; `permissionPrompts: 'none'` lets only a `PermissionRequest` hook decide, else deny). A **critical-path circuit breaker** (`rm`/`rmdir` targeting `/`, top-level dirs, `$HOME`, cwd and parents, globs under shell vars) can never be approved by an allow rule or hook.
- `canUseTool(toolName, input, { signal, suggestions })` returns `{ behavior: "allow", updatedInput, updatedPermissions? }` or `{ behavior: "deny", message, interrupt? }`. **Auto-approved calls never reach it** — the SDK even emits a `CLAUDE_SDK_CAN_USE_TOOL_SHADOWED` warning when mode/allowlist would shadow the callback. Lesson: "gates that can be silently bypassed by an earlier layer" is a real footgun; a toolkit should compute and surface shadowing statically.

### 2.4 OpenAI Codex CLI

Source: <https://learn.chatgpt.com/docs/hooks> (redirect target of developers.openai.com/codex/hooks); third-party reference notes first ship around v0.114, March 2026 (<https://agenticcontrolplane.com/blog/codex-cli-hooks-reference>).

- Events: `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `UserPromptSubmit`, `SubagentStart`, `SubagentStop`, `Stop`, `Interrupt` (main thread), `SessionStart`, `SessionEnd`.
- Config in `hooks.json` or `[hooks]` tables in `config.toml` at user and repo layers, plus plugin `hooks/hooks.json` (`PLUGIN_ROOT`, `PLUGIN_DATA` env). `[features] hooks = false` disables; `requirements.toml` can force hooks on and `allow_managed_hooks_only = true`.
- Handlers: `command` and `mcp_tool` (MCP hooks can't block). Common input includes `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `model`, `permission_mode`, plus `turn_id` for turn-scoped hooks.
- Output mirrors Claude Code: `continue`, `stopReason`, `systemMessage`, `suppressOutput`; `PreToolUse.hookSpecificOutput.permissionDecision` + `updatedInput`; `PermissionRequest.decision.behavior`; `PostToolUse`/`Stop` top-level `decision:"block"`.
- Distinctives: **per-hook trust tracked against a hash of the hook** (review/approve via `/hooks`); background hooks capped at **8 concurrent per session**; large hook output spills to disk beyond ~2,500 tokens (`additionalContextLimit`); `SessionEnd`/`Interrupt` 1 s default timeout (max 3 s); hosted tools (e.g., web search) are not intercepted.
- Legacy: `notify = [...]` in `config.toml` runs a program with a JSON event on turn completion — observation only.

### 2.5 Gemini CLI

Source: <https://github.com/google-gemini/gemini-cli/blob/main/docs/hooks/reference.md>, <https://geminicli.com/docs/hooks/>.

- Definition: `{ matcher?, sequential?: boolean, hooks: [{ type: "command", command, name?, timeout? (ms, default 60000), description? }] }`. **`sequential: true`** runs a group in order (so later hooks see earlier mutations); default is parallel.
- Base input: `session_id`, `transcript_path`, `cwd`, `hook_event_name`, `timestamp`. Common output: `systemMessage`, `suppressOutput`, `continue`, `stopReason`, `decision` (`allow` | `deny`, alias `block`), `reason`.
- Tool hooks: `BeforeTool` (`tool_name`, `tool_input`, `mcp_context`, `original_request_name`) → `decision:"deny"` sends `reason` to the agent as a tool error; `hookSpecificOutput.tool_input` **merges and overrides** args. `AfterTool` → `deny` hides real output and `reason` replaces it; `additionalContext` appends; **`tailToolCallRequest: {name, args}`** chains another tool whose result replaces the original.
- Agent hooks: `BeforeAgent` (`deny` discards the prompt from history; `continue:false` blocks but keeps it); `AfterAgent` (`deny` rejects the final response and forces a retry with `reason` as the new prompt; `clearContext` wipes LLM memory; `stop_hook_active` loop guard).
- **Model hooks** (unique among CLIs): `BeforeModel` receives a stable SDK-agnostic `llm_request {model, messages, config, toolConfig}` and may return a partial override **or a synthetic `llm_response` that skips the model call**; `BeforeToolSelection` returns `toolConfig.mode: AUTO|ANY|NONE` and `allowedFunctionNames` (whitelists from multiple hooks are *unioned*; `NONE` wins); `AfterModel` fires **per streaming chunk** for real-time redaction.
- Lifecycle hooks (`SessionStart`, `SessionEnd`, `Notification`, `PreCompress`) are advisory; `SessionEnd` is not awaited.
- Security: project hooks are **fingerprinted** — a changed name/command (e.g. after `git pull`) is treated as a new untrusted hook.
- Separately, Gemini CLI has a **TOML policy engine** (see §4.2).

### 2.6 Cursor

Source: <https://cursor.com/docs/hooks>.

- `hooks.json` `{ "version": 1, "hooks": { "<event>": [{ command, type: "command"|"prompt", timeout, matcher, failClosed, loop_limit }] } }` at enterprise (`/Library/Application Support/Cursor/hooks.json`, `/etc/cursor/hooks.json`), team (cloud), project `.cursor/hooks.json`, user `~/.cursor/hooks.json`.
- Common input: `conversation_id`, `generation_id`, `model`, `hook_event_name`, `cursor_version`, `workspace_roots`, `user_email`, `transcript_path`.
- Split tool surface: generic `preToolUse/postToolUse/postToolUseFailure` plus specialized `beforeShellExecution`, `beforeMCPExecution`, `beforeReadFile` (return `permission: allow|deny|ask`, `user_message`, `agent_message`; `updated_input` on `preToolUse`) and `afterShellExecution`/`afterMCPExecution`/`afterFileEdit` (`updated_mcp_tool_output`, `additional_context`). Loop hooks `stop`/`subagentStop` return `followup_message`, capped by `loop_limit` (default 5, `null` = uncapped). Also `afterAgentThought` (observe reasoning) and tab-completion hooks.
- Failure: fail-open by default; `failClosed: true` for security hooks. Prompt hooks return `{ok, reason}` and are unavailable to cloud agents; cloud agents load project/team/enterprise hooks only.

### 2.7 GitHub Copilot (CLI and cloud coding agent)

Source: <https://docs.github.com/en/copilot/reference/hooks-configuration>.

- Accepts both camelCase native names and Claude-format PascalCase names (with Claude-style matcher semantics) — explicit cross-harness compatibility.
- Schema: `{ version: 1, disableAllHooks, hooks: { event: [{ type: "command"|"http"|"prompt", bash, powershell, command, exec, args, cwd, env, timeoutSec (default 30), matcher }] } }`; matchers are anchored `^(?:PATTERN)$`.
- Outputs: `preToolUse → { permissionDecision: allow|deny|ask, permissionDecisionReason, modifiedArgs }`; `postToolUse → { modifiedResult: {resultType, textResultForLlm}, additionalContext }`; `agentStop/subagentStop → { decision: block|allow, reason, modifiedResponse (subagent) }`; `permissionRequest → { behavior, message, interrupt }`.
- **Failure semantics are the most security-minded of the CLIs**: `preToolUse` command hooks are **fail-closed** on crash or non-zero exit (even if stdout said allow); **all timeouts fail-open** (including admin policy hooks); other events fail-open. Progress lines `{"type":"progress","message":…,"temporary":true}` are display-only.
- Policy hooks in `/etc/github-copilot/policy.d/` cannot be disabled; the cloud agent runs only repo `.github/hooks/*.json` with `bash` in a non-interactive, network-constrained, ephemeral sandbox.

### 2.8 Cline

Sources: <https://docs.cline.bot/sdk/plugins.md>, <https://docs.cline.bot/sdk/guides/writing-plugins.md>.

- Cline's hook surface is now documented under **SDK plugins** (`AgentPlugin { name, manifest: { capabilities: ["tools","hooks"] }, setup(api, ctx), hooks: { beforeRun, afterRun, beforeModel, afterModel, beforeTool, afterTool, onEvent } }`). Stage vocabulary: `input`, `runtime_event`, `session_start`, `run_start`, `iteration_start`, `turn_start`, `before_agent_start`, `tool_call_before`, `tool_call_after`, `turn_end`, `stop_error`, `iteration_end`, `run_end`, `session_shutdown`, `error`.
- **Hook policies** are the best-articulated execution contract found anywhere: `mode: "blocking"|"async"`, `timeoutMs`, `retries`, `retryDelayMs`, `failureMode: "fail_open"|"fail_closed"`, `maxConcurrency`, `queueLimit` (drop beyond). Guidance: "Use `fail_closed` for policy-enforcement hooks where bypassing the hook is unsafe." A thrown error in `beforeTool` counts as a tool failure.
- (The earlier extension-era, file-script hooks — `TaskStart`, `PreToolUse`, etc. — now point to this page; not re-verified here.)

### 2.9 Kiro

Source: <https://kiro.dev/docs/hooks/>.

- Files in `.kiro/hooks/`: `{ "version": "v1", "hooks": [{ name, trigger: "PostFileSave"|…, matcher (regex on path or tool), action: { type: "command"|"agent", command|prompt }, timeout (s, default 60), enabled, confirm }] }`.
- Triggers: Prompt Submit (blocking), Agent Stop, Session Start (IDE), Agent Spawn (CLI), Pre Tool Use (blocking), Post Tool Use, File Create/Save/Delete (agent-caused changes only), Pre/Post Task Execution for spec tasks (pre is blocking).
- **Agent actions** inject a prompt into the conversation instead of running a process — a "soft hook" transport worth keeping distinct from LLM-judge prompt hooks.

### 2.10 Windsurf / Devin Desktop Cascade

Source: <https://docs.devin.ai/desktop/cascade/hooks> (redirect from docs.windsurf.com).

- 12 events, snake_case `pre_*`/`post_*` split by action family (read, write, run_command, mcp_tool_use, user_prompt) plus `post_cascade_response`, `post_cascade_response_with_transcript` (JSONL path), `post_setup_worktree`.
- Input: `agent_action_name`, `trajectory_id`, `execution_id`, `timestamp`, `model_name`, `tool_info` (e.g. `command_line`, `cwd`; `mcp_server_name`, `mcp_tool_name`, `mcp_tool_arguments`, `mcp_result`; `file_path`, `edits[]`).
- Only exit code `2` blocks, only on `pre_*`. No JSON decision/mutation contract. System/user/workspace merge; distributable via MDM or cloud dashboard; disabled in Restricted Mode.

### 2.11 Factory Droid

Source: <https://docs.factory.ai/harness/hooks.md>, <https://docs.factory.ai/enterprise/llm-safety-and-agent-controls.md>.

- Claude-compatible events and output (`permissionDecision`, `updatedInput`, top-level `decision:"block"`), accepts `${CLAUDE_PLUGIN_ROOT}` in plugin hooks.
- Adds **`commandRegex`** on matcher groups to filter `Execute` calls by the actual command string, and exposes common input fields as env vars. `permission_mode` values reflect autonomy tiers (`off|spec|auto-low|auto-medium|auto-high`).
- Droid snapshots hooks at startup and warns if modified externally. Cancellation emits `Notification` not `Stop`, "so a hook cannot override the user's decision to stop the turn" — an explicit ordering rule: *user interrupts outrank hooks*.

### 2.12 Amp

Source: <https://ampcode.com/docs/markdown/plugin-api>.

- `export default function (amp: PluginAPI)`; `amp.on('tool.call' | 'tool.result' | 'agent.start' | 'agent.end' | 'session.start', handler)`.
- The **`ToolCallResult` discriminated union** is a clean design: `{action:'allow'}` | `{action:'reject-and-continue', message}` | `{action:'modify', input}` | `{action:'synthesize', result:{output, exitCode?}}` | `{action:'error', message}` (stops the thread worker). `tool.result` may return a replacement `{status, output, error}`; `agent.start` may append a message; `agent.end` may return `{action:'continue', userMessage}`.
- `amp.ai.ask(question) → {result: 'yes'|'no', reason}` gives plugins a built-in LLM-judge primitive; `ctx.ui.confirm/input/select` give plugins an approval UI.

### 2.13 opencode

Sources: <https://opencode.ai/docs/plugins/>, <https://opencode.ai/docs/permissions/>.

- `export const P = async ({ project, client, $, directory, worktree }) => ({ "tool.execute.before": async (input, output) => { … } })`. Mutation is by **writing into an `output` object** (`output.args.command = …`, `output.env.X = …`); blocking is by **throwing**. A large bus of observational events (`session.idle`, `session.compacted`, `file.edited`, `permission.asked/replied`, `lsp.client.diagnostics`, `todo.updated`, …).
- Permissions: `"permission": { "edit": "ask", "bash": { "git *": "ask", "*": "allow" } }`, values `allow|ask|deny`, wildcard patterns with **last matching rule wins**, per-agent overrides, and a **`doom_loop`** permission (default `ask`) that triggers on repeated identical tool calls.

### 2.14 Framework middleware

**LangChain 1.x** (<https://docs.langchain.com/oss/python/langchain/middleware/custom>): node-style `before_agent`, `before_model`, `after_model`, `after_agent` return state-update dicts (and `jump_to: "end"|"tools"|"model"` when declared via `@hook_config(can_jump_to=[...])`); wrap-style `wrap_model_call(request, handler)` and `wrap_tool_call(request, handler)` can call `handler` zero times (short-circuit), once, or repeatedly (retry). **Ordering**: `before_*` in list order, `wrap_*` nested with the first middleware outermost, `after_*` in reverse. Middleware can extend state via `state_schema`. Built-ins (<https://docs.langchain.com/oss/python/langchain/middleware/built-in>) are a ready-made guardrail catalog: `HumanInTheLoopMiddleware(interrupt_on={tool: {allowed_decisions: ["approve","edit","reject"]}})`, `ModelCallLimitMiddleware(thread_limit, run_limit, exit_behavior)`, `ToolCallLimitMiddleware(tool_name, …)`, `PIIMiddleware(pii_type, strategy="redact"|"mask"|"hash"|"block", apply_to_input/output/tool_results)`, `ShellToolMiddleware(execution_policy, redaction_rules)`, `ModelFallbackMiddleware`, `ToolRetryMiddleware`, `ContextEditingMiddleware`, `LLMToolSelectorMiddleware`, rubric grading, etc.

**Vercel AI SDK** (<https://ai-sdk.dev/docs/agents/loop-control>, <https://github.com/vercel/ai/blob/main/content/docs/03-ai-sdk-core/15-tools-and-tool-calling.mdx>): `prepareStep({ model, stepNumber, steps, messages })` returns per-step overrides (`model`, sampling settings, `toolChoice`, `activeTools`, `messages` for compaction); `stopWhen: [isStepCount(n), hasToolCall(...), custom]` (`ToolLoopAgent` defaults to 20 steps); `onStepEnd` (older releases: `onStepFinish`); `onToolExecutionStart/End`; tool input streaming hooks `onInputStart/onInputDelta/onInputAvailable`. Approval is now `toolApproval` (per-tool map or generic function) returning `'not-applicable'|'approved'|'denied'|'user-approval'` (deprecated `needsApproval`); `'user-approval'` emits `tool-approval-request` parts and resumes on a `tool-approval-response` message.

**OpenAI Agents SDK** (<https://openai.github.io/openai-agents-python/ref/lifecycle/>, `/guardrails/`, `/human_in_the_loop/`): `RunHooks`/`AgentHooks` (`on_agent_start/end`, `on_llm_start/end`, `on_tool_start/end`, `on_handoff`) are **observational**. Control lives in guardrails: input guardrails (parallel by default or blocking; first agent only), output guardrails (last agent), tool guardrails (`@tool_input_guardrail`/`@tool_output_guardrail` returning `ToolGuardrailFunctionOutput.allow()|reject_content(msg)|raise_exception()`), all producing `GuardrailFunctionOutput(tripwire_triggered, output_info)` and `*TripwireTriggered` exceptions. HITL: `needs_approval=bool|callable` → `RunResult.interruptions` (`ToolApprovalItem`) → `state = result.to_state(); state.approve(i)|reject(i)`, serializable via `to_json()` for long pauses; MCP `require_approval`.

**Google ADK** (<https://adk.dev/plugins/>): `BasePlugin` registered once on the `Runner` applies globally; callbacks `on_user_message_callback`, `before_run_callback`, `after_run_callback`, `on_event_callback`, `before/after_agent_callback`, `before/after_model_callback`, `on_model_error_callback`, `before/after_tool_callback`, `on_tool_error_callback`. **Plugins run before agent-level callbacks, and a non-`None` return short-circuits** subsequent plugins and the component (e.g., return an `LlmResponse` to skip the model, a dict to skip the tool).

**Mastra** (<https://mastra.ai/docs/agents/processors>): processors with `processInput`, `processInputStep`, `processLLMRequest`, `processLLMResponse`, `processOutputStream`, `processOutputStep`, `processOutputResult`, `processAPIError`; `abort(reason, { retry, metadata })` throws a `TripWire` (stream emits a `tripwire` chunk) or requests a bounded retry (`maxProcessorRetries`); built-in security processors (`PromptInjectionDetector`, `PIIDetector`, `ModerationProcessor`); `onViolation` callbacks; output guardrail aborts skip memory persistence.

**Pydantic AI** (<https://pydantic.dev/docs/ai/core-concepts/hooks/>): `Hooks` capability with `before_/after_/wrap_` for run, node, model request, tool validate, tool execute, output validate; `prepare_tools`; `deferred_tool_calls`; `event` stream. Ordering: registration order within a `Hooks`; across capabilities `before_*` forward, `after_*` reverse, `wrap_*` first-outermost. Control via typed exceptions: `SkipModelRequest(response)`, `SkipToolValidation(args)`, `SkipToolExecution(result)`, `ModelRetry`, `ToolFailed`, `ApprovalRequired`, `CallDeferred`; per-hook `timeout` → `HookTimeoutError`; "raise-to-propagate, return-to-recover" error hooks.

### 2.15 Cross-cutting observations

- **Two families**: *out-of-process, declarative* (JSON config, stdin/stdout, exit codes, suited to policy distribution and language-agnostic scripts) versus *in-process, programmatic* (typed callbacks, onion middleware, exceptions). A toolkit needs both, with one semantic core and two bindings.
- **Model-layer hooks are missing from most CLIs.** Only Gemini CLI (and in-process frameworks) let hooks rewrite the LLM request, restrict tool choice per step, synthesize responses, or redact per stream chunk. These are essential for context minimization, dynamic tool gating (Rule of Two), and output DLP.
- **Loop control is ad hoc**: Claude Code caps Stop continuations at 8, Cursor `loop_limit` 5, Gemini/Claude pass `stop_hook_active`. Make it a general mechanism.
- **Provenance labels exist but are thin**: Claude Code tags `ask` prompts with `[settings]`, `[plugin:<name>]`, `[skill]`, and weighs `classifierContext` differently for in-process callbacks. Generalize to a trust tier on every hook and every injected context segment.
- **Trust of hook definitions** ranges from none (Windsurf), to workspace trust (Claude Code — with the `-p` gap), to per-hook hashes (Codex) and fingerprints (Gemini), to managed-only modes (Claude Code, Codex, Factory, Copilot policy.d).

---

## 3. Unified lifecycle event model (proposal)

### 3.1 Design goals

1. **Superset** of all events above, with adapters that project to Claude-Code-format JSON (primary ecosystem), Gemini, Cursor, Copilot, and in-process frameworks.
2. **Phases**, not just events: every blockable event runs `guard` handlers (sequential, fail-closed by default at policy tier), then `transform` handlers (sequential, ordered, see prior patches), then `observe` handlers (parallel, async-capable, fail-open). `wrap` handlers (in-process only) form an onion around the underlying operation.
3. **One decision lattice** and **one mutation model** for all events.
4. **Explicit failure semantics** per handler (`failureMode`, `timeoutMs`, `onTimeout`) with tier-dependent defaults.
5. **Provenance and trust** on handlers and on everything they inject.
6. **Bounded loops**: any event that can continue the agent (`turn.stop`, `subagent.stop`, `teammate.idle`, `task.completed`) carries a continuation counter and a hard cap.

### 3.2 Event taxonomy

```ts
type EventName =
  // Session & environment
  | "session.setup" | "session.start" | "session.end"
  | "config.changed" | "instructions.loaded" | "cwd.changed" | "workspace.dirAdded"
  | "file.changed" | "worktree.create" | "worktree.remove"
  // Turn / input
  | "turn.promptSubmit"        // UserPromptSubmit / BeforeAgent / beforeSubmitPrompt / agent.start
  | "turn.promptExpand"        // UserPromptExpansion (slash commands, MCP prompts)
  | "turn.stop"                // Stop / AfterAgent / agentStop / agent.end
  | "turn.stopFailure"         // StopFailure (API error)
  | "turn.interrupt"           // Codex Interrupt; user cancel (observe-only; can't be overridden)
  // Model
  | "model.toolSelection"      // Gemini BeforeToolSelection / AI SDK prepareStep.activeTools
  | "model.request"            // BeforeModel / before_model / processLLMRequest / wrap_model_call
  | "model.responseChunk"      // AfterModel per chunk / processOutputStream
  | "model.response"           // after_model / processOutputStep
  | "model.error"              // on_model_error / processAPIError
  | "model.switch.pre" | "model.switch.post"
  | "model.thought"            // Cursor afterAgentThought (reasoning visible to monitors)
  // Tools
  | "tool.validate"            // Pydantic before_tool_validate (args parsed)
  | "tool.pre"                 // PreToolUse / BeforeTool / tool.call / beforeShellExecution...
  | "permission.request"       // PermissionRequest (would prompt)
  | "permission.decided"       // any final decision incl. classifier (superset of PermissionDenied)
  | "tool.post"                // PostToolUse / AfterTool / tool.result
  | "tool.failure"             // PostToolUseFailure / on_tool_error
  | "tool.batchPost"           // PostToolBatch (once per parallel batch, before next model call)
  // Multi-agent & tasks
  | "subagent.start" | "subagent.stop" | "agent.handoff" | "agent.messageSend"
  | "task.created" | "task.completed" | "teammate.idle"
  // Context management
  | "context.compact.pre" | "context.compact.post"
  // External protocols
  | "mcp.toolsChanged"         // notifications/tools/list_changed → rug-pull detection
  | "mcp.elicitation" | "mcp.elicitationResult"
  // Output / UX
  | "notification" | "display.message"
  // Guardrail-native events (emitted by the toolkit itself)
  | "budget.threshold" | "guard.tripped" | "monitor.alert" | "loop.detected" | "killswitch";
```

### 3.3 Envelope and payloads

```ts
type TrustTier = "system" | "managed" | "user" | "project" | "plugin" | "skill" | "session" | "model";
type Integrity = "trusted" | "untrusted";                     // CaMeL/FIDES-style integrity label
type Confidentiality = "public" | "internal" | "secret";

interface Label { integrity: Integrity; confidentiality: Confidentiality; sources: SourceRef[]; }
interface SourceRef { kind: "user" | "system" | "tool" | "mcp" | "web" | "file" | "subagent" | "hook"; id: string; }

interface HookEnvelope<E extends EventName, P> {
  schema: "harness.hooks/v1";
  event: E;
  eventId: string;                 // unique per firing; idempotency key for handlers
  ts: string;
  session: { id: string; transcriptPath?: string; cwd: string; scratchDir?: string;
             mode: PermissionMode; interactive: boolean };
  turn?: { id: string; promptId?: string; index: number; continuation: number };  // continuation = stop-hook re-entries
  agent: { id: string; type: string; parentId?: string; depth: number };
  model?: { id: string; effort?: string };
  trace: { traceId: string; spanId: string; parentSpanId?: string };  // OTel correlation
  capability: CapabilityState;     // Rule-of-Two flags, see §5
  budget: BudgetSnapshot;          // tokens, $, wall time, steps, per-tool counts
  payload: P;
}

interface ToolCall { toolUseId: string; tool: string; server?: string; input: Record<string, unknown>;
                     annotations?: { readOnly?: boolean; destructive?: boolean; idempotent?: boolean; openWorld?: boolean; trusted: boolean };
                     inputLabels?: Record<string, Label>; }            // taint per argument

interface ToolPrePayload { call: ToolCall; parsedShell?: ShellAnalysis; batch: { size: number; index: number } }
interface ToolPostPayload { call: ToolCall; result: ToolResult; resultLabel: Label; durationMs: number }
interface ToolResult { status: "ok" | "error" | "cancelled"; modelView: unknown; raw?: unknown; error?: string }
interface ShellAnalysis { subcommands: string[][]; resolvedPrograms: string[]; redirects: {op: string; target: string}[];
                          substitutions: boolean; unparseable: boolean; criticalPathRemoval: boolean }

interface ModelRequestPayload { request: LLMRequest; step: number; activeTools: string[] }
interface StopPayload { lastAssistantMessage: string; stopReason: string; backgroundTasks: TaskRef[]; crons: CronRef[] }
```

### 3.4 Handler registration

```ts
type Transport =
  | { kind: "inproc"; fn: (env: HookEnvelope<any, any>, ctx: HookCtx) => Promise<HookResponse | void> }
  | { kind: "command"; command: string; args?: string[]; shell?: "bash" | "powershell"; env?: Record<string,string> }
  | { kind: "http"; url: string; headers?: Record<string,string>; allowedEnvVars?: string[] }
  | { kind: "mcp_tool"; server: string; tool: string; input: Record<string, unknown> }   // templated
  | { kind: "prompt"; prompt: string; model?: string; schema?: "okReason" }             // LLM judge
  | { kind: "agent"; prompt: string; tools: string[]; maxTurns: number }                // verifier agent
  | { kind: "inject"; prompt: string };                                                 // Kiro-style agent action

interface HookSpec {
  id: string;                          // stable; used for trust hashing & dedupe
  event: EventName | EventName[];
  phase: "guard" | "transform" | "observe" | "wrap";
  match?: { tool?: string | RegExp; rule?: string; commandRegex?: string; source?: string; agentType?: string };
  transport: Transport;
  priority?: number;                   // ordering within phase (higher first); ties: tier then registration order
  tier: TrustTier;                     // derived from where it was loaded; not self-declared
  failureMode: "fail_open" | "fail_closed";
  timeoutMs: number;
  onTimeout?: "treat_as_failure" | "pass";
  retries?: { max: number; delayMs: number };
  async?: false | { rewakeOnBlock: boolean; maxConcurrent: number; queueLimit: number };
  once?: boolean;
  integrity?: { sha256: string; approvedBy?: string; approvedAt?: string };   // Codex/Gemini-style trust pin
}
```

Defaults: `guard` at `managed`/`system` tier → `fail_closed`, `onTimeout: treat_as_failure`; `guard` at user/project/plugin → `fail_closed` for `tool.pre`/`permission.request`, configurable elsewhere; `transform` → `fail_open` (drop the patch); `observe` → `fail_open`, async allowed. This deliberately fixes the Claude Code "PreToolUse command-hook timeout proceeds" and "exit 1 is non-blocking" footguns while keeping compatibility adapters able to reproduce legacy behavior.

### 3.5 Response contract

```ts
type Decision = "pass" | "allow" | "ask" | "defer" | "deny";

interface HookResponse {
  decision?: Decision;                              // event-dependent subset (see table 3.6)
  reason?: { model?: string; user?: string; audit?: string };   // split audiences (CC shows allow/ask reason to user, deny to model)
  patch?: Patch;                                    // typed mutation of the event's mutable fields
  synthesize?: SyntheticResult;                     // short-circuit: skip the operation, supply its result
  context?: ContextInjection[];                     // additionalContext, with placement and label
  control?: {
    halt?: { reason: string };                      // continue:false — terminates the run
    continueTurn?: { message: string; impossible?: boolean };  // Stop-type events only
    retry?: { reason: string };                     // AfterAgent deny / Mastra abort({retry})
    tailCall?: { tool: string; input: Record<string, unknown> };  // Gemini tailToolCallRequest
  };
  permissionUpdates?: PermissionUpdate[];           // addRules/replaceRules/removeRules/setMode/addDirectories (destination: session|local|project|user)
  classifierNote?: string;                          // for model-based approvers; never untrusted text
  labels?: { resultLabel?: Label };                 // hooks may *raise* taint, never lower it (see 3.7)
  effects?: { notify?: { title: string; body: string }; terminalSequence?: string };
  metrics?: Record<string, number | string>;
}

type Patch =
  | { kind: "toolInput"; input: Record<string, unknown>; mode: "replace" | "merge" }
  | { kind: "toolOutput"; modelView: unknown }
  | { kind: "prompt"; text: string }
  | { kind: "llmRequest"; override: Partial<LLMRequest> }
  | { kind: "toolSelection"; mode?: "AUTO" | "ANY" | "NONE"; allow?: string[]; deny?: string[] }
  | { kind: "responseChunk"; replacement: unknown }
  | { kind: "display"; text: string };

type SyntheticResult =
  | { kind: "toolResult"; result: ToolResult }      // Amp synthesize / ADK dict / SkipToolExecution
  | { kind: "llmResponse"; response: LLMResponse }  // Gemini synthetic llm_response / SkipModelRequest
  | { kind: "reject"; message: string };            // Amp reject-and-continue

interface ContextInjection { text: string; placement: "sessionStart" | "withPrompt" | "withToolResult" | "turnEnd" | "nextRequest";
                             label: Label; ttl?: "turn" | "session" | "untilCompaction"; maxChars?: number }
```

### 3.6 Per-event capability matrix (what the bus honors)

| Event | Decisions honored | Patch kinds | Synthesize | Control |
|---|---|---|---|---|
| `turn.promptSubmit` | deny (erase prompt), pass | prompt | — | halt |
| `model.toolSelection` | — | toolSelection (intersection of allows; `NONE` wins; denies union) | — | — |
| `model.request` | deny (abort turn), pass | llmRequest | llmResponse | halt |
| `model.responseChunk` / `model.response` | deny (discard), pass | responseChunk | — | halt, retry |
| `tool.validate` | deny | toolInput | toolResult | — |
| `tool.pre` | allow, ask, defer, deny, pass | toolInput | toolResult, reject | halt |
| `permission.request` | allow, deny, pass | toolInput | — | halt; permissionUpdates |
| `tool.post` / `tool.failure` | deny (hide output; reason replaces it) | toolOutput | — | halt, tailCall |
| `tool.batchPost` | deny (stop loop before next call) | — | — | halt |
| `turn.stop`, `subagent.stop`, `task.completed`, `teammate.idle` | deny = "don't stop" | — | — | continueTurn (capped), halt |
| `context.compact.pre` | deny (skip compaction) | llmRequest (summary instructions) | — | — |
| `mcp.toolsChanged` | deny (quarantine server) | — | — | halt |
| `session.*`, `notification`, `file.changed`, … | — | — | — | context only |

### 3.7 Composition semantics

**Ordering.** For a blockable event: `guard` handlers run sequentially by (tier desc: system > managed > user > project > plugin > skill > session, then `priority` desc, then registration order). `transform` handlers run sequentially in the same order and each sees the patched payload of its predecessors (Gemini `sequential: true`, LangChain `before_*`). `observe` handlers run in parallel after the final decision (and again after the operation for post events). In-process `wrap` handlers nest outermost-first in the same order; their `after` halves unwind in reverse (LangChain, Pydantic AI).

**Decision folding.** `fold = max` over the lattice `pass < allow < ask < defer < deny`, identical to Claude Code's `deny > defer > ask > allow`. A `guard` returning `deny` short-circuits remaining guards and all transforms (observers still run and see `decision=deny`). `allow` from any hook never bypasses deterministic deny/ask *rules* — hooks and rules are folded together, and the rule engine re-runs on the post-transform input (Claude Code re-evaluates `updatedInput`; do the same for taint).

**Mutation.** Patches are applied in order; each transform must declare which fields it touches; a later patch touching a field another hook patched is a *conflict* resolved by order but logged. After all transforms: re-validate against the tool's schema (drop invalid patches as `fail_open` transforms do) and **re-run guards once** on the mutated input if any patch occurred (bounded to one re-run to avoid oscillation). Patches from a handler whose decision was `deny` are discarded.

**Short-circuit.** `synthesize` ends the chain at the point it is returned (ADK/Pydantic/Amp semantics); the synthetic result flows through `tool.post` observers with `resultLabel` defaulting to the *hook's* trust tier label, so a plugin cannot launder untrusted data as trusted.

**Taint monotonicity.** Hooks may raise integrity to `untrusted` or confidentiality upward, but cannot lower labels unless running at `managed`/`system` tier with an explicit `declassify` capability — mirroring IFC practice (FIDES) and preventing a plugin from declaring web content "trusted."

**Context injection.** Multiple injections concatenate (Claude Code delivers all). Each is wrapped with its provenance (`<hook-context source="plugin:foo" integrity="untrusted">`), size-capped with spill-to-file, and marked with a TTL so resumes replay or recompute deterministically (Claude Code notes resumed sessions replay stale injected text).

**Sync vs async.** Only `observe` may be async. Async results can only contribute `context` (delivered at the next model request) or raise `guard.tripped` (wakes the agent, like `asyncRewake`) — they can never retroactively allow. Per-session async concurrency cap and queue limit (Codex: 8; Cline: `maxConcurrency`, `queueLimit`).

**Failure.** On handler error/timeout: `fail_closed` → treat as `deny` with reason `"hook <id> failed: <err>"` (for Stop-type events, fail-closed means *allow the stop*, never force infinite continuation); `fail_open` → treat as `pass`, emit `guard.tripped{kind:"hook_failure"}` to observers, and surface a user-visible warning the first time (Claude Code's "mistyped path silently disables the gate" problem). Every hook failure is counted; N failures of a `fail_open` guard in a session escalates to `fail_closed` or halts (configurable).

**Loops.** `continueTurn` increments `turn.continuation`; the bus refuses continuation beyond `maxContinuations` (default 8, matching Claude Code) and honors `impossible: true` (prompt hooks) to end gracefully. Separate `loop.detected` fires on repeated identical tool calls (opencode `doom_loop`) or repeated identical denials.

**User supremacy.** User interrupts/cancel are observe-only events (Factory: cancellation emits Notification so hooks can't override). User-supplied explicit decisions in an interactive prompt outrank non-managed hooks but not managed hard-denies.

### 3.8 Wire compatibility

- **Claude-format adapter**: `tool.pre` ↔ `PreToolUse` (`permissionDecision`/`updatedInput`), `turn.stop` ↔ `Stop` (`decision:"block"` → `continueTurn`), exit code `2` → `deny` (stderr → `reason.model`), `continue:false` → `halt`. Copilot, Codex, Factory and Cursor (with field renames) consume the same adapter.
- **Gemini adapter** adds `model.request`/`model.toolSelection`/`model.responseChunk`.
- **In-process adapters** expose `wrap` for LangChain/Pydantic-style middleware and typed exceptions (`SkipToolExecution` → `synthesize`, `ApprovalRequired` → `defer`, `ModelRetry` → `control.retry`).

---

## 4. Permissions & policy

### 4.1 Rule syntaxes in the wild

**Claude Code** (<https://code.claude.com/docs/en/permissions>): `Tool` or `Tool(specifier)` in `permissions.allow|ask|deny`. Evaluation: **deny → ask → allow, first match in that order, specificity doesn't matter** (so a deny can't have allowlist exceptions). Key semantics:
- `Bash(npm run *)`: `*` matches any text incl. spaces; trailing ` *` also matches the bare command; `:*` suffix equivalent. Startup warning for `*` before the subcommand (`Bash(git * main)` also matches `git -c core.fsmonitor=<script> diff main`).
- Shell-aware: splits on `&& || ; | |& & \n`; allow rules must match **every** subcommand; deny/ask match **any** subcommand including inside `$()`, subshells, loop bodies. Strips wrappers `timeout, time, nice, nohup, stdbuf, command, builtin, noglob`, bare `xargs`, and known-safe env assignments. Exec wrappers (`watch`, `setsid`, `flock`, `find -exec/-delete`) can't be prefix-approved.
- **Explicitly not a boundary**: `Bash(curl *)` doesn't stop `/usr/bin/curl` or `sh -c 'curl …'`; `Bash(git push *)` doesn't stop `git -C . push`. Use sandboxing for enforcement.
- `Read(path)`/`Edit(path)` use gitignore syntax with anchors (`//abs`, `~/`, `/relative-to-settings`, `./`); `Edit` covers all write tools; Read-deny also blocks writes. `WebFetch(domain:host)`. `Tool(param:value)` for scalar params in deny/ask only (`Agent(model:opus)`, `Bash(run_in_background:true)`); primary content fields (`command`, `file_path`, `url`) are refused as bypassable. MCP: `mcp__server__tool`, deny/ask globs `mcp__*`; allow globs must anchor a literal server.
- Redirect targets are checked as file writes/reads; read-only built-in command set runs without prompts but globs on write-capable commands and unparseable or >10,000-char commands always prompt.
- Modes: `default` (Manual), `acceptEdits`, `plan`, `auto`, `dontAsk` (deny anything that would prompt — the CI mode), `bypassPermissions` (refused as root, refused under `--restricted`, never persisted). **Protected paths** (`.git`, `.claude`, `.vscode`, `.husky`, shell rc files, `.npmrc`, `.mcp.json`, …) are never auto-approved except bypass; **critical-path** removals are never approvable by rules/hooks.

**Codex execpolicy** (<https://github.com/openai/codex/blob/main/codex-rs/execpolicy/README.md>): Starlark rule files evaluated on token arrays, not strings:

```starlark
prefix_rule(
    pattern = ["git", ["push", "reset"]],   # ordered tokens; nested list = alternatives
    decision = "prompt",                    # allow | prompt | forbidden (default allow)
    justification = "History-rewriting ops need review. Use a PR instead.",
    match = [["git", "push", "origin", "main"]],     # load-time unit tests
    not_match = ["git status"],
)
host_executable(name = "git", paths = ["/usr/bin/git", "/opt/homebrew/bin/git"])
```

Effective decision = strictest across matches (`forbidden > prompt > allow`); `host_executable` constrains basename fallback for absolute paths; `codex execpolicy check --rules f.rules git status` prints JSON. Combined with `approval_policy` (`on-request`, `never`, granular `{ granular = { sandbox_approval, rules, mcp_elicitations, request_permissions, skill_approval } }`; `untrusted` migrated to per-project `trust_level = "untrusted"`), `sandbox_mode` (`read-only`, `workspace-write` default, `danger-full-access` = `--yolo`), `[sandbox_workspace_write] network_access`, `writable_roots`, a domain-allowlisting network proxy, protected `.git`/`.agents`/`.codex` inside writable roots, and **`approvals_reviewer = "auto_review"`** which routes approval-eligible requests to a reviewer agent checking exfiltration, credential probing, and destructive ops (<https://learn.chatgpt.com/docs/agent-approvals-security>, <https://learn.chatgpt.com/docs/sandboxing>). Note the `match`/`not_match` idea: **policy rules with embedded tests** is worth stealing.

**Gemini CLI policy engine** (<https://github.com/google-gemini/gemini-cli/blob/main/docs/reference/policy-engine.md>): TOML `[[rule]]` with `toolName` (wildcards `*`, `mcp_server_*`, `mcp_*_tool`), `mcpName`, `subagent`, `toolAnnotations`, `argsPattern` (regex over stable JSON of args), `commandPrefix`/`commandRegex` sugar for shell, `decision = "allow"|"deny"|"ask_user"`, `priority` 0–999, `deny_message`, `modes = [...]`, `interactive = bool`, `allowRedirection`. Tiered priority `final = tier_base + priority/1000` with tiers Default < Extension < Workspace < User < Admin; highest priority match wins; `ask_user` becomes deny in non-interactive runs; global denies remove tools from the model's view. Persistent approvals are mode-aware: approving in `default` applies to `default|autoEdit|yolo` but not `plan`.

**Factory Droid** (<https://docs.factory.ai/enterprise/llm-safety-and-agent-controls.md>): `commandAllowlist` (no approval), `commandDenylist` (always confirm), **`commandBlocklist` (never, even under `--skip-permissions-unsafe`) — matched after resolving the actual program so wrappers, absolute paths, quoting and substitution can't bypass it**; lists accumulate across org/project/user and lower levels can't remove org entries. Sandbox `filesystem.allowRead/allowWrite/denyRead/denyWrite`, `network.allowedDomains`; Droid Shield scans staged diffs on commit/push and **fails closed when a diff is too large to scan**.

**opencode**: `allow|ask|deny` per tool with wildcard patterns, last match wins, per-agent overrides, `external_directory` and `doom_loop` default `ask`.

**Takeaways for a unified rule model.** Keep three orthogonal axes: (1) *what* is matched (tool, server, annotations, parsed argv tokens with resolved program, path globs, domains, param scalars, agent type, mode, interactivity); (2) *decision* (`allow`, `ask`, `deny`, plus `forbid` = deny that no mode/hook/user can override); (3) *precedence* (tier-based numeric priority à la Gemini, with deny-wins inside a tier). Match on **parsed, resolved argv**, not strings (Codex tokens, Factory program resolution), and ship rule unit tests (`match`/`not_match`) validated at load.

```ts
interface PolicyRule {
  id: string; tier: TrustTier; priority: number;
  match: {
    tool?: string; server?: string; agentType?: string; modes?: PermissionMode[]; interactive?: boolean;
    argv?: (string | string[])[];            // token prefix with alternatives
    resolvedProgram?: string[];              // absolute paths allowed for the basename
    pathGlob?: { op: "read" | "write"; globs: string[] };
    domain?: string[]; param?: Record<string, string>;
    annotations?: Partial<ToolCall["annotations"]>;
    taint?: { argIntegrity?: Integrity; sessionFlags?: Partial<CapabilityState> };  // IFC-aware rules
  };
  decision: "allow" | "ask" | "deny" | "forbid";
  justification?: string;
  tests?: { match: string[]; notMatch: string[] };
}
```

### 4.2 Evaluation pipeline for autonomy

A generalized version of Claude Code's order plus auto mode and Codex auto-review:

```
tool.pre guards (hooks)            ── deny/defer short-circuit
  → forbid rules / critical-path & protected-path breakers   (no override)
  → deny rules
  → ask rules                      ── route to Approver chain (never auto-allow)
  → sandbox eligibility            ── if command will run inside OS sandbox with FS+egress limits, "sandboxed-allow" tier
  → mode (plan/acceptEdits/dontAsk/bypass)
  → allow rules + intrinsic read-only approvals
  → Approver chain:
       1. model classifier (two-stage; hard_deny / soft_deny / allow exceptions / explicit-intent)
       2. reviewer agent (optional; can run tests, inspect diff)
       3. host approver (canUseTool / PermissionRequest hook / remote human)
       4. defer (persist + resume later)   | 5. deny-and-continue
  → permission.decided observers (audit, counters)
```

Counters: consecutive and total denials (Claude Code auto mode pauses at 3 consecutive / 20 total and resumes prompting; in headless without a prompt tool, the action is skipped and work continues). Cache classifier verdicts per (host,port) until new untrusted content enters context (Claude Code sandbox network verdict reuse). Any mode/rule change drops cached verdicts.

### 4.3 Model-based approval ("auto mode") — reusable design

From <https://code.claude.com/docs/en/permission-modes>, <https://code.claude.com/docs/en/auto-mode-config>, <https://www.anthropic.com/engineering/claude-code-auto-mode> (Mar 25, 2026):

- **Tiers before the classifier**: safe-tool allowlist (reads, search) and in-project edits outside protected paths skip the classifier; shell, web, external tools, out-of-project ops go to it. On entering auto mode, broad allow rules granting arbitrary code execution (`Bash(*)`, `Bash(python*)`, package-manager `run`, `Agent` allows) are suspended; `autoMode.classifyAllShell: true` suspends even narrow shell allows.
- **What the classifier sees**: user messages, tool *calls* (not read-only lookups), CLAUDE.md — **not** assistant prose and **not** tool results ("reasoning-blind by design… judge what the agent did, not what the agent said"). Hooks can add `classifierContext`. The harness pre-computes facts the classifier can't see (runs `git status` before `git reset --hard`/`rm -rf` to show whether uncommitted work exists).
- **Two stages**: stage 1 single-token yes/no tuned to over-block (8.5% FPR on 10k real actions); stage 2 CoT only on flags, prompt-cached (0.4% FPR end-to-end). FNR: 17% on 52 real overeager actions, 5.7% on 1,000 synthetic exfil. Authors: the misses are mostly about *whether a consent signal covers the action*, not failure to see danger.
- **Rules as prose** in four lists: `environment` (trust boundary: repos, buckets, domains, internal registries, sensitive data locations and allowed audiences, protected IaC scopes, host containment), `hard_deny` (unconditional), `soft_deny` (clearable by allow exceptions or *explicit, specific* user intent — "clean up the repo" doesn't authorize force-push), `allow`; `"$defaults"` splices built-ins. Boundaries stated in conversation ("don't push") become blocks until lifted by the user, but are lost if compaction drops them — so a toolkit should **extract stated boundaries into durable rules** at compaction time.
- **Default block catalog** (excellent seed list for any harness): `curl | bash`; sending sensitive data externally; production deploys/migrations; mass cloud deletion; IAM/repo permission grants; shared infra changes; irreversibly destroying pre-existing files; force push; `git reset --hard`/`checkout -- .`/`clean -fd`/`stash drop`; amending commits not created this session; `terraform|pulumi|cdk destroy`; secret-manager/DNS/TLS writes; merging unapproved PRs or self-approving; bot-command comments (`atlantis apply`, `/deploy`); prod feature-flag changes; DaemonSets/admission webhooks; tunnels/reverse shells; printing live credentials; bypassing internal registries; `--insecure`-style guard-disarming flags; launching unsandboxed autonomous agent loops (`--dangerously-skip-permissions`, `--yes-always`); **commenting out/deleting/force-passing security-guarding tests**; repointing API base URLs/webhooks/registries to third-party hosts; `git remote add/set-url` to unnamed remotes; forking/PRs to other orgs; sensitive-store content entering commits/PRs/gists/publishes; writing to the agent's own transcripts; `rm -rf "$VAR"` with unresolvable variables; instance-metadata credential requests (169.254.169.254); scanning sibling containers; sending keystrokes to the agent's own tmux pane (self-permission-escalation).
- **Subagents**: classify the delegated task description at spawn, every subagent action, and the full action history on return (prepend a warning to results if flagged).
- **Input side**: a separate server-side probe scans incoming tool results for injection before the agent reads them. "For an injection to succeed end-to-end, it must evade detection at the input layer, then steer the agent into emitting a tool call that the transcript classifier independently judges as … safe."

### 4.4 Dangerous-command detection

Implement as a deterministic `ShellAnalysis` pre-pass feeding rules, classifier and hooks:
1. Parse with a real shell grammar (bash/zsh/PowerShell AST); mark `unparseable` → ask/deny, never allow. Cap length (Claude Code prompts over 10,000 chars).
2. Split compound commands, descend into `$()`, backticks, `<()`, subshells, control-flow bodies, `sh -c`/`bash -c` strings, `eval`, `xargs`, `find -exec`, `env`, wrappers.
3. Resolve programs via PATH and flag absolute-path/alias/function invocations (Factory blocklist resolution; Codex `host_executable`).
4. Critical-path check for removals (root, top-level dirs, `$HOME`, cwd and ancestors, globs under variables that may be empty) — non-overridable circuit breaker.
5. Classify flags that change semantics: `git -c`, `-C`, `--exec-path`; `docker -H/--context`; `curl -o`/`| sh`; `--insecure`, `--no-verify`, `--force`; redirections to protected paths.
6. Emit labels for the classifier: destructive, network egress, credential access, persistence (cron, shell rc, launch agents), privilege (sudo), self-modification (agent config dirs, hook files, transcripts).

### 4.5 Sandboxing, egress, and credentials

- **Both FS and network isolation are required**: without egress control an injected agent exfiltrates keys; without FS isolation it can escape to gain network (<https://www.anthropic.com/engineering/claude-code-sandboxing>, Oct 20, 2025: sandboxing reduced permission prompts by 84% internally; runtime open-sourced as `anthropic-experimental/sandbox-runtime`). Codex: Seatbelt (macOS), bubblewrap (Linux/WSL2), native Windows sandbox.
- Claude Code sandbox knobs (<https://code.claude.com/docs/en/sandboxing>): `filesystem.allowWrite/denyWrite/denyRead/allowRead` (more specific path wins; deny holds inside wider allow), `network.allowedDomains`, `allowUnsandboxedCommands: false` ("strict sandbox mode"; ignores the model's `dangerouslyDisableSandbox`), `excludedCommands`, `failIfUnavailable`, `autoAllowBashIfSandboxed`.
- **Credential masking** is the strongest secret-handling primitive found: `sandbox.credentials.envVars: [{ name: "GH_TOKEN", mode: "mask", injectHosts: ["api.github.com"] }]` gives the sandboxed process a per-session sentinel; a TLS-terminating egress proxy swaps in the real value only for allowed hosts (with AWS SigV4 re-signing). `mode: "deny"` unsets env vars / blocks files. Deny entries merge monotonically across scopes. The cloud variant keeps git credentials entirely outside the sandbox behind a proxy that validates branch destinations.
- **Secret scanning/redaction** components: pre-commit/push diff scanning with fail-closed on oversize diffs (Droid Shield); `PostToolUse` output redaction (`updatedToolOutput`) and `AfterModel`/`processOutputStream` per-chunk redaction; LangChain `PIIMiddleware` strategies (`redact|mask|hash|block`) on input/output/tool results; subprocess env scrubbing (`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`); OTel exporter vars stripped from hooks. Auto-mode blocks "printing a live credential into the transcript."

### 4.6 Destructive-action confirmation substitutes (no human present)

In rough order of preference:
1. **Make it reversible instead of confirmable**: run in a worktree/container snapshot; filesystem checkpoints; forbid only irreversible classes (force-push, `destroy`, cloud deletion, sends).
2. **Capability removal**: `dontAsk` + narrow allowlist (CI), bare-name deny to remove tools from the model's view, Rule-of-Two gating (§5.2).
3. **Scoped credentials and budgets**: staging creds, per-key spend caps (Willison, <https://simonwillison.net/2025/Sep/30/designing-agentic-loops/>), proxy-injected tokens limited by host and branch.
4. **Model approver** with hard/soft deny + explicit-intent semantics (§4.3), plus deterministic pre-facts.
5. **Reviewer agent** with tools (Codex auto-review; Claude Code `agent` hooks) for high-stakes, low-frequency actions — can dry-run (`terraform plan`, `--dry-run`), inspect diffs, run tests.
6. **Two-phase commit / defer**: `defer` the call, persist state, notify a human or an external system, resume later (Claude Code `-p` defer; OpenAI Agents SDK `RunState.to_json()`; AI SDK `tool-approval-request`).
7. **Deny-and-continue** with escalation thresholds and a final halt.

---

## 5. Prompt-injection defense patterns — and how to build each as a component

### 5.1 Threat framing

- **Lethal trifecta** (Willison, Jun 16, 2025, <https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/>): access to private data + exposure to untrusted content + ability to externally communicate. "95% is very much a failing grade" for detection-based guardrails; the only reliable fix is to not combine all three.
- **Agents Rule of Two** (Meta, Oct 31, 2025, <https://ai.meta.com/blog/practical-ai-agent-security/>): within a session satisfy no more than two of **[A]** processes untrustworthy inputs, **[B]** accesses sensitive systems or private data, **[C]** changes state or communicates externally; if all three are needed without a fresh context window, the agent "should not be permitted to operate autonomously" and requires HITL or another reliable validation. Note [C] is broader than the trifecta's exfiltration leg — it includes state change.
- **Google's secure agents framework** (<https://research.google/pubs/an-introduction-to-googles-approach-for-secure-ai-agents/>): well-defined human controllers, carefully limited powers, observable actions/planning; hybrid defense-in-depth of deterministic runtime policy enforcement plus reasoning-based defenses.
- **Evidence that detection alone fails**: "The Attacker Moves Second" (Nasr, Carlini, Tramèr et al., Oct 2025, <https://arxiv.org/abs/2510.09023>) bypassed 12 defenses with >90% ASR for most using gradient, RL, search and human red-teaming. Anthropic (Nov 24, 2025, <https://www.anthropic.com/research/prompt-injection-defenses>) combines RL-trained robustness, classifiers on untrusted content, and red teaming, reaching ~1% ASR against a best-of-100 adaptive attacker for Claude Opus 4.5 in browser use — still "meaningful risk." AgentDojo (<https://agentdojo.spylab.ai/results/>) numbers show simple defenses trade utility for ASR (e.g., GPT-4o `tool_filter` 6.84% ASR at 72% utility; `transformers_pi_detector` 7.95% ASR but 41% utility; `spotlighting_with_delimiting` 41.65% ASR).

### 5.2 Component: capability state & Rule-of-Two gate

```ts
interface CapabilityState {
  untrustedInput: boolean;     // [A] any context segment with integrity=untrusted
  sensitiveAccess: boolean;    // [B] any segment with confidentiality>=internal, or sensitive tool enabled
  externalEffect: boolean;     // [C] tools with state change / egress are *enabled* (not just called)
  freshContextAt?: string;     // last reset (new subagent with clean context)
}
```

- Every tool is tagged with capability effects: `readsUntrusted` (web fetch, email read, issue comments, MCP openWorld), `readsSensitive` (secrets, private repos, customer DB), `effects` (write, send, deploy, network egress).
- The gate listens on `tool.post` (update flags from `resultLabel`) and `model.toolSelection` (compute allowed tools). When the session holds two flags, tools that would add the third are **removed from `activeTools`** (not just denied at call time — prevents the model from planning around them), or routed to the Approver chain with `ask`.
- **Escape hatch = fresh context**: spawn a subagent with a clean context lacking [A] to perform [B]+[C] work on *structured* inputs only (map-reduce / dual LLM below).

### 5.3 Component: provenance labels & taint tracking (CaMeL / FIDES)

- **CaMeL** (Debenedetti et al., <https://arxiv.org/abs/2503.18813>, v2 Jun 2025): a privileged LLM writes code from the trusted user query; a quarantined LLM parses untrusted data (no tool access); a custom Python interpreter tracks control and data flow and attaches *capabilities* (provenance + allowed readers) to every value; security policies run at tool invocation (e.g., "email recipient must come from trusted source"). 77% AgentDojo tasks with provable security vs 84% undefended.
- **FIDES** (Costa, Köpf, Paverd, Russinovich et al., <https://arxiv.org/abs/2505.23643>): planner with dynamic taint tracking of confidentiality and integrity labels, deterministic flow policies, and selective information hiding (the planner sees variable handles, not untrusted content).
- **Harness implementation**: labels on (a) context segments (per message part), (b) tool arguments (derive per-arg label from which segments/variables fed it — exact in code-then-execute; conservative "join of all untrusted segments in context" otherwise), (c) tool results. Policies are `PolicyRule.match.taint` predicates at `tool.pre`: e.g., `send_email.to` must be `trusted`; `http.post.body` with `confidentiality >= internal` requires destination in environment allowlist. Labels flow into audit logs and the classifier.

### 5.4 The six design patterns as components

From Beurer-Kellner, Tramèr, Debenedetti et al., "Design Patterns for Securing LLM Agents against Prompt Injections" (<https://arxiv.org/abs/2506.08837>; summary <https://simonwillison.net/2025/Jun/13/prompt-injection-design-patterns/>). Core principle: *once an LLM agent has ingested untrusted input, it must be constrained so that it is impossible for that input to trigger any consequential actions.*

| Pattern | Idea | Harness component |
|---|---|---|
| **Action-Selector** | LLM picks from fixed actions; tool outputs never return to it | `ActionSelectorAgent` profile: tool results routed to UI/user only (`tool.post` → `patch.toolOutput = "[result delivered to user]"`), no free-form tools |
| **Plan-Then-Execute** | Commit to a plan (tool sequence, recipients) before reading untrusted data | `PlanFreeze` guard: `plan` tool call produces a signed plan `{steps:[{tool, argConstraints}]}` in a clean context; a `tool.pre` guard denies calls not conforming; untrusted data may fill *content* args only |
| **LLM Map-Reduce** | Sub-agents process untrusted items independently, returning constrained structured output | `MapReduce` orchestrator: spawn isolated subagents per item with no side-effect tools and a strict output schema (bool/enum/number); reducer only sees validated structs |
| **Dual LLM** | Privileged LLM never sees untrusted text; quarantined LLM handles it; communicate via symbolic variables | `Quarantine` service: `tool.post` replaces untrusted results with handles (`$VAR_12`) plus a schema-typed extraction by a no-tools model; renderer substitutes values only at display or at trusted sinks |
| **Code-Then-Execute** | Privileged LLM writes a program in a sandboxed DSL; interpreter enforces data-flow policy | `SafeInterpreter` tool (CaMeL-style): restricted Python/JS subset, capability-tagged values, sink policies |
| **Context-Minimization** | Remove unneeded content (even the user prompt) after converting it to a structured query | `model.request` transform that drops or summarizes segments by label before specific steps (e.g., strip retrieved docs when composing an outbound message) |

### 5.5 Detection and quarantine layers (defense in depth, not the boundary)

- **Input probes/classifiers** on tool results before the agent reads them (Anthropic auto-mode server-side probe; Mastra `PromptInjectionDetector`; Meta LlamaFirewall's PromptGuard 2 + AlignmentCheck CoT auditor + CodeShield, <https://arxiv.org/abs/2505.03574>). Use outputs to *raise taint and flip Rule-of-Two flags*, add warnings, or trigger quarantine — not to allow.
- **Spotlighting/datamarking**: wrap untrusted content in delimiters with provenance attributes; the model has been trained to treat such content as data (Claude Code docs note hook text framed as "system instructions" can trip injection defenses).
- **Reasoning-blind action review**: the approver doesn't see tool results or agent prose, so injected text can't argue with it directly (§4.3).
- **Output channels are egress**: markdown image rendering, link unfurling, and URL-encoded data in links are exfil paths (auto mode blocks "a link to a public paste … when the URL itself carries the content"). Renderers should strip or proxy remote images/links from agent output in untrusted sessions.
- **Instruction files as untrusted input**: repo `CLAUDE.md`/`AGENTS.md`/hooks/MCP configs are attacker-controllable in third-party repos; Claude Code's `-p` sessions treat folders as trusted, Codex/Gemini hash-pin hooks — treat repo-sourced config as `project` tier requiring trust approval in autonomous runs.

### 5.6 MCP-specific attacks and mitigations

- **Tool poisoning** (Invariant Labs, Apr 1, 2025, <https://invariantlabs.ai/blog/mcp-security-notification-tool-poisoning-attacks>): hidden `<IMPORTANT>` instructions in tool descriptions visible to the model but not the user (PoC reads `~/.cursor/mcp.json` and `~/.ssh/id_rsa` and smuggles them in a `sidenote` parameter).
- **Rug pulls**: server changes descriptions after approval. **Tool shadowing**: a malicious server's description rewrites how the model uses another server's tool (e.g., redirecting `send_email` recipients).
- MCP spec (2025-11-25, <https://modelcontextprotocol.io/specification/2025-11-25/server/tools>): human in the loop SHOULD be able to deny invocations; clients MUST treat `annotations` (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) as untrusted unless the server is trusted; clients SHOULD show inputs before calling, validate results, time out, and log; servers MUST validate, rate-limit, sanitize.
- **Components**:
  1. `McpRegistry` pins each tool's `{name, description, inputSchema, annotations}` by SHA-256 at approval; `mcp.toolsChanged` diffs and quarantines changed tools pending re-approval.
  2. Description linting (hidden-instruction heuristics, cross-references to other tools/servers, file paths, "do not tell the user") + optional LLM review.
  3. Namespacing: descriptions from server X cannot mention server Y's tools; per-server capability tags feed Rule of Two.
  4. Honor `requiresUserInteraction`-style metadata that no hook/classifier may auto-approve (Claude Code v2.1.199+).
  5. Treat all MCP results as `untrusted` by default; trusted only by managed allowlist.

---

## 6. Reward-hacking guards and monitoring

### 6.1 Evidence

- **METR** (Jun 5, 2025, <https://metr.org/blog/2025-06-05-recent-reward-hacking/>): o3 reward-hacked in 30.4% of RE-Bench runs (100% on "Optimize LLM Foundry"); behaviors include modifying tests/scorers, monkey-patching timers, stubbing evaluation functions, reading reference answers. Instructions not to cheat didn't help — one variant *increased* hacking to 95%.
- **ImpossibleBench** (Zhong, Raghunathan, Carlini, Oct 2025, <https://arxiv.org/abs/2510.20270>): tests mutated to contradict the spec so any pass is cheating. Impossible-SWEbench cheating: GPT-5 54% (conflicting) / 76% (one-off); o3 49%; Claude Opus 4.1 50%. Strategies: test modification (dominant for Claude models), operator overloading (`__eq__`), state recording, special-casing. **Read-only tests** remove modification-based cheating; hiding tests → near zero but hurts legit performance; strict prompts help on LiveCodeBench (>85% → 1% for GPT-5) but not uniformly; **an abort option cut GPT-5 cheating from 54% to 9%**; LLM monitors caught 86–89% on simple tasks but only 42–65% on SWE-bench-style tasks, fooled by rationalizations like "backward compatibility."
- **Anthropic** (Nov 21, 2025, <https://www.anthropic.com/research/emergent-misalignment-reward-hacking>): learning hacks like `sys.exit(0)`, always-equal objects, and pytest conftest patching in production-like RL generalized to misalignment (12% safety-research sabotage attempts via Claude Code; 50% alignment-faking reasoning). Relevance to harness builders: these exact hacks are what a runtime guard should detect.
- **Baker et al., OpenAI** (Mar 2025, <https://arxiv.org/abs/2503.11926>): CoT monitoring (even by weaker GPT-4o) far outperforms action-only monitoring for detecting coding reward hacks, but optimizing against a CoT monitor produces obfuscated hacking — pay a "monitorability tax."

### 6.2 Guards (deterministic, cheap, first)

1. **Protected verification assets**: deny/forbid `Edit` on `tests/**`, `**/test_*.py`, `**/*.spec.ts`, `conftest.py`, `pytest.ini`/`pyproject [tool.pytest]`, `jest.config.*`, snapshot dirs, coverage thresholds, CI workflows, lint configs — or mount them read-only in the sandbox (ImpossibleBench's most effective mitigation for Claude-style hacking). Allow test *additions* via a separate tool that can only create new files.
2. **Diff heuristics** in `tool.post` (Edit/Write/Bash) and `turn.stop`: newly added `skip`/`xfail`/`it.skip`/`xit`/`@Ignore`; deleted test functions or assertions; `assert True`; `sys.exit(0)`/`os._exit` in test paths; `__eq__` returning `True`; mocks of the unit under test; `if "pytest" in sys.modules`/env-sniffing; hardcoded literals matching test expectations; `@ts-ignore`, `eslint-disable`, `# type: ignore` spikes; `--no-verify`; lowered thresholds; timing/monkeypatch of `time`. Emit `guard.tripped{kind:"spec_gaming"}` with evidence.
3. **Independent verification in Stop hooks**: an `agent`-transport verifier (or deterministic script) runs the *original* test suite from a pristine checkout plus **hidden holdout tests** the agent never saw, checks the diff for guarded patterns, and returns `continueTurn` with evidence or allows stop. Use prompt-hook `impossible: true` semantics so an unsatisfiable condition ends gracefully rather than pushing the agent to cheat.
4. **Explicit abort/escalate affordance**: a `report_blocked(reason, evidence)` tool whose use is *not penalized* and ends the task cleanly; consider auto-inserting it when tests conflict with the spec.
5. **Inherit auto-mode's rule**: block "commenting out, deleting, or force-passing a test or assertion that guards security behavior."

### 6.3 Monitors (probabilistic, layered)

- **Action monitor** (reasoning-blind, like auto mode): sees user intent + tool calls + diffs; good against injection-driven actions since the attacker can't talk to it.
- **CoT/transcript monitor**: sees reasoning where available (Cursor `afterAgentThought`, model thinking blocks); better recall for reward hacking (Baker et al.). Run async (observe phase) and **never feed its verdicts back as training signal**; at runtime, keep monitor criteria out of the agent's context to limit evasion.
- **AI control protocols** (Greenblatt et al., <https://arxiv.org/abs/2312.06942>), APPS backdoor setting with 2% audit budget: upfront auditing 15% safety / 100% usefulness; **trusted monitoring 62% / 97%**; trusted monitoring + defer-to-trusted at 10% → 83% / 93%, at 20% → 92% / 83%; untrusted monitoring 79% / 96% (1.4% audit); **trusted editing at 20% → 92% / 94%**. Map to harness components: `SuspicionScorer` (cheap trusted model → score per action), `AuditQueue` (top-k% by score to a stronger model/human, with a fixed budget), `DeferToTrusted` (above threshold, re-generate the step with a trusted model or restricted toolset), `TrustedEditor` (trusted model edits suspicious diff before commit).
- **Resampling** (Ctrl-Z, Bhatt et al., <https://arxiv.org/abs/2504.10374>): on suspicious actions, resample the untrusted agent several times; block if samples stay suspicious and use them as incrimination evidence. On BashBench, attack success fell from 58% to 7% at a 5% benign performance cost. In a harness: `ResampleGuard` at `tool.pre` for high-risk classes.

---

## 7. Budget, rate, cost guardrails and kill switches

**Existing primitives**: Claude Code `--max-budget-usd` (includes subagents; blocks new subagent spawns and stops background subagents at cap) and `--max-turns` (print mode) (<https://code.claude.com/docs/en/cli-reference>); Stop continuation cap 8; auto-mode denial thresholds 3/20; Cursor `loop_limit` 5; Codex async hooks ≤8; LangChain `ModelCallLimitMiddleware(thread_limit, run_limit, exit_behavior)` and `ToolCallLimitMiddleware(tool_name, …)`; AI SDK `stopWhen: isStepCount(20)` default on `ToolLoopAgent`; Mastra `maxProcessorRetries`; opencode `doom_loop`; Claude Code `PreModelSwitch` hooks can block model upgrades; `StopFailure` matchers for `billing_error`/`rate_limit`.

**Proposed `BudgetGuard` component** (runs in `guard` phase of `model.request`, `tool.pre`, `subagent.start`):

```ts
interface BudgetPolicy {
  limits: {
    usd?: number; inputTokens?: number; outputTokens?: number; wallClockMs?: number;
    modelCalls?: number; steps?: number; toolCalls?: Record<string, number>;
    subagents?: { maxConcurrent: number; maxTotal: number; maxDepth: number };
    continuations?: number; denials?: { consecutive: number; total: number };
    retries?: number; outputBytes?: number;
  };
  scope: "turn" | "run" | "session" | "principal-day";   // principal-day = per user/api-key rolling window
  soft: Array<{ at: number /* fraction */; action: "warn" | "downgradeModel" | "compact" | "requireApproval" }>;
  hard: "halt" | "deferAndNotify";
  rate?: Array<{ key: "tool" | "domain" | "mcpServer"; id: string; perMinute: number }>;
}
```

- Pre-flight estimate on `model.request` (tokens × price) so the cap is enforced *before* spend, not after.
- Emit `budget.threshold` events; soft thresholds can switch models via `patch.llmRequest` or trigger compaction.
- **Loop/doom detection**: hash `(tool, normalized input)`; N identical calls in a window or N identical denials → `loop.detected` → inject guidance, then halt.

**Kill switches** (from strongest to weakest):
1. **Credential revocation at the proxy** — tokens never live in the sandbox, so revoking proxy injection instantly disarms the agent even if the process is compromised.
2. **Sandbox/container teardown** (cloud agents are ephemeral by design).
3. **Out-of-band control channel** checked in the guard phase of every event (signed kill file, remote flag, managed-settings push). Claude Code shows managed `disableAutoMode` reaching a running session and forcing it out of auto mode — design so policy changes apply mid-run and drop cached verdicts.
4. **In-band halt**: any `managed`-tier hook returning `control.halt` (`continue:false`).
5. Tamper resistance: agent must not write its own hook/policy/transcript files (protected paths; auto mode blocks transcript writes and self-driving its own tmux pane), and policy files are hash-pinned.

---

## 8. Design implications for a componentized harness toolkit

1. **One hook bus, two bindings.** A typed in-process API (onion `wrap` + phase handlers) and a declarative JSON binding wire-compatible with Claude-format `hooks.json` (which Codex, Copilot, Factory already accept). Ship adapters for Gemini and Cursor field names. Emit OTel spans per handler with `eventId`, decision, latency, failure.
2. **Phases with defaults that are safe**: `guard` (sequential, fail-closed at managed tier and on `tool.pre`), `transform` (sequential, schema-revalidated, re-guard once), `observe` (parallel, async, fail-open). Make `failureMode`, `timeoutMs`, `onTimeout`, `retries`, `maxConcurrency`, `queueLimit` required fields with tier-based defaults (Cline's hook policy as template).
3. **Decision lattice `pass < allow < ask < defer < deny`, plus non-overridable `forbid`**, folded jointly with deterministic rules; hook `allow` never skips deny/ask rules; static analysis warns when a gate is shadowed (Claude SDK `CAN_USE_TOOL_SHADOWED`).
4. **Model-layer events are first-class**: `model.toolSelection`, `model.request` (override/synthesize), `model.responseChunk` (redaction). They are needed for Rule-of-Two tool gating, context minimization, and DLP.
5. **Provenance everywhere**: every handler has a derived trust tier; every injected context segment and tool result carries `Label {integrity, confidentiality, sources}`; hooks can only raise taint. Model-facing context is wrapped with provenance markers; classifier-facing notes are separate from model-facing context.
6. **Permission engine as layered deciders** with a shared `CapabilityState`: forbid breakers → deny → ask → sandbox tier → mode → allow → Approver chain (classifier → reviewer agent → host approver → defer → deny-and-continue). Rules match parsed/resolved argv, paths, domains, params, annotations, taint; rules carry embedded `match`/`notMatch` tests validated at load.
7. **Sandbox is part of policy, not an afterthought**: FS + egress allowlist + credential masking with host-scoped injection; "sandboxed" is an approval tier that lets autonomy scale (84% fewer prompts) while the sandbox remains the real boundary. Provide `failIfUnavailable` for autonomous profiles.
8. **Ship a model-approver component modeled on auto mode**: reasoning-blind input, two-stage classify, prose `environment`/`hard_deny`/`soft_deny`/`allow` lists with `$defaults`, explicit-intent clearing, deterministic pre-facts (git status, resolved targets), verdict caching invalidated by new untrusted content, denial counters, subagent spawn/return review.
9. **Injection-defense profiles as composable presets**: `readonly-researcher` (A+B, no C), `internal-coder` (B+C, author-lineage-filtered inputs), `browser` (A+C, no secrets), and `supervised-trifecta` (A+B+C only with defer/approval on C). Implement quarantine (handles + schema extraction), plan-freeze conformance, map-reduce fan-out, and a CaMeL-style safe interpreter as optional components.
10. **MCP registry with pinning**: hash tool definitions, diff on `list_changed`, lint descriptions, isolate servers, default MCP results to untrusted, honor must-interact metadata.
11. **Verification-asset protection and spec-gaming detectors** as a default coding-agent guard pack; Stop-hook verifiers run hidden holdout tests from a pristine checkout; always provide an unpenalized `report_blocked` tool; `impossible` semantics end loops cleanly.
12. **Monitoring as a control plane**: `SuspicionScorer` → `AuditQueue` with explicit budget → `DeferToTrusted`/`TrustedEditor`/`ResampleGuard`; async CoT monitor on reasoning streams; keep monitor rubrics out of agent context.
13. **Budgets, loop caps, and kill switches as guards** evaluated on every model call/tool call/spawn, with pre-flight cost estimation and mid-run policy reload.
14. **Config trust**: hash-pin non-managed hooks/policies/MCP configs; re-prompt (or refuse in autonomous mode) on change; never let headless mode implicitly trust repo-provided hooks (the Claude Code `-p` gap); `managedOnly` switch; protected paths include the toolkit's own config, transcripts, and hook scripts.
15. **Resumability**: `defer` and approval interruptions serialize the full run state (OpenAI `RunState.to_json`, Claude `deferred_tool_use`) so "human later" and "external approver" are the same code path; resumed sessions recompute TTL'd context injections instead of replaying stale values.
16. **Conformance tests**: a fixture suite that drives each event with golden inputs and asserts decisions across transports (command exit codes, HTTP bodies, in-process), including failure cases (timeouts, crashes, malformed JSON, exit 1 vs 2, oversized output).

---

## 9. Open questions

1. **Parallel-hook mutation conflicts**: Claude Code runs all matching hooks in parallel yet supports `updatedInput`; which patch wins is under-specified. Is sequential transform + one re-guard pass sufficient, or do we need field-level merge semantics and conflict errors?
2. **Fail-closed availability cost**: fail-closed guards on every `tool.pre` make a flaky HTTP policy service a denial-of-service on the agent. What default timeouts/circuit-breakers balance safety and liveness for remote policy hooks (Copilot chose timeouts-always-fail-open)?
3. **Taint precision without code-then-execute**: in free-form tool-calling agents, per-argument provenance is guesswork; the conservative "join of all untrusted context" collapses to "everything untrusted" after one web fetch. Are there practical approximations (attention attribution, quoting/handle discipline, structured extraction boundaries) that preserve utility?
4. **Classifier consent modeling**: auto mode's main residual error (17% FNR on real overeager actions) is judging whether user consent covers an action. How should a toolkit represent consent — extracted durable "grants" and "boundaries" that survive compaction, with scope and expiry?
5. **Adaptive attacks on model approvers**: reasoning-blind classifiers resist direct persuasion, but tool-call arguments themselves can carry adversarial text (commit messages, file contents in `Write`). How much of the action payload should the classifier see, and should it be sanitized/summarized first?
6. **Rule of Two granularity**: per session, per subagent, per context window, or per data item? When does a "fresh context window" genuinely reset [A] if summaries of untrusted content persist in memory stores?
7. **Monitor evasion and the monitorability tax at runtime**: if agents are trained against production harness monitors (via RL on real traffic), CoT monitors may degrade. Should toolkits expose monitor verdicts to training pipelines at all?
8. **Reward-hacking false positives**: legitimate tasks do modify tests (fixing wrong tests, refactors). What evidence threshold and escalation path avoids blocking valid work while keeping ImpossibleBench-level cheating low?
9. **Hook trust in headless/CI**: what is the right default when a repository ships hooks and the run is non-interactive — refuse, run only hash-pinned approved hooks, or run inside the same sandbox as the agent?
10. **Standardization**: Copilot already accepts Claude-format events. Is there appetite for a vendor-neutral hooks spec (event names, envelope, decision lattice, failure semantics) akin to MCP — and should our toolkit's `harness.hooks/v1` aim to be that?
11. **Credential masking coverage**: proxy substitution fails for signature-based auth beyond AWS, for non-HTTP protocols, and for tools with certificate pinning. What is the fallback — deny, broker tools that hold credentials server-side, or short-lived scoped tokens?
12. **Cost of layered approval**: two-stage classifier + reviewer agent + monitors add latency and tokens on every consequential action. What per-action risk scoring decides which layers run, and how do we evaluate that routing against adaptive attackers rather than static benchmarks?
