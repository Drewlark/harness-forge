/**
 * ClaudeCodeEngine — drive `claude -p` headlessly as an episode runner and translate its
 * stream-json output into harness-forge AgentEvents and a RunResult.
 *
 * Wire format (verified with Claude Code 2.1.270: `claude --help`, the binary's schemas, and one
 * `--max-turns 1` haiku smoke run; research/01 §2.1):
 *  - `{"type":"system","subtype":"init", session_id, model, cwd, tools[], permissionMode, claude_code_version, ...}`
 *    (also `system/status`, `system/compact_boundary`, `system/api_retry`, ...)
 *  - `{"type":"assistant","message":{id, model, content:[ONE block], usage}, parent_tool_use_id, session_id}` —
 *    one line PER CONTENT BLOCK; consecutive lines share `message.id` (and a repeated, partial `usage`)
 *  - `{"type":"user","message":{content:[{type:"tool_result", tool_use_id, content, is_error}]}, tool_use_result}`
 *  - `{"type":"result", subtype: success|error_max_turns|error_max_budget_usd|error_during_execution|
 *    error_max_structured_output_retries, is_error, result?, errors?, num_turns, total_cost_usd, usage,
 *    modelUsage{model:{inputTokens,outputTokens,cacheReadInputTokens,cacheCreationInputTokens,costUSD}},
 *    stop_reason, terminal_reason, permission_denials, structured_output?, duration_ms}`
 *  - `stream_event` partial deltas with `--include-partial-messages`; subagent lines carry `parent_tool_use_id`.
 *
 * Mapping: system/init → session.start; each assistant message id → model.response (+ message);
 * tool_use → tool.start; tool_result → tool.end; compact_boundary → compact; result → RunResult
 * (success → completed | deferred (stop_reason tool_deferred) | refused | error; error_max_turns →
 * max_turns; error_max_budget_usd → budget_exceeded; anything unrecognized → error, never "completed").
 * Per-call cost in model.response is an estimate from DEFAULT_PRICING (stream usage is partial);
 * RunResult.usage uses the authoritative `total_cost_usd` and `modelUsage` totals.
 *
 * Headless flags verified in `claude --help` (2.1.270): -p, --output-format stream-json, --verbose,
 * --model, --fallback-model, --max-budget-usd, --permission-mode (acceptEdits|auto|bypassPermissions|
 * manual|dontAsk|plan), --permission-prompts, --allowedTools, --disallowedTools, --tools,
 * --append-system-prompt, --system-prompt, --mcp-config, --strict-mcp-config, --settings,
 * --setting-sources, --add-dir, --resume, --continue, --fork-session, --session-id, --effort,
 * --json-schema, --agents, --agent, --bare, --dangerously-skip-permissions, --no-session-persistence,
 * --include-partial-messages, --include-hook-events. `--max-turns` is a hidden print-mode option
 * (present in the binary's option table). The prompt is sent on stdin (`cat PROMPT.md | claude -p`),
 * which avoids variadic options swallowing a positional prompt.
 * Security note (research/07 §2.2): `-p` treats the folder as trusted, so project hooks run; use
 * `bare` or `settings: {disableAllHooks: true}` over untrusted repositories.
 */
import type { AgentEvent, ContentPart, Effort, JsonSchema, Message, RunResult, RunStatus, StopReason, ToolResult, Usage, UsageTotals } from '../core/types.ts';
import { costOf, emptyTotals } from '../core/util.ts';
import { makeEmitter, spawnLines, tail, type CliRunner, type CliRunOptions, type ProcessExit } from './process.ts';

export type ClaudePermissionMode = 'default' | 'manual' | 'acceptEdits' | 'auto' | 'bypassPermissions' | 'dontAsk' | 'plan';

export interface ClaudeCodeEngineOptions {
  /** Executable. Default 'claude'. */
  bin?: string;
  model?: string;
  fallbackModel?: string | string[];
  maxTurns?: number;
  maxBudgetUsd?: number;
  permissionMode?: ClaudePermissionMode;
  permissionPrompts?: 'host' | 'none';
  allowedTools?: string[];
  disallowedTools?: string[];
  /** Restrict the built-in tool set (`--tools`). */
  tools?: string[];
  appendSystemPrompt?: string;
  systemPrompt?: string;
  mcpConfig?: string[];
  strictMcpConfig?: boolean;
  /** Settings file path or inline settings object (`--settings`). */
  settings?: string | Record<string, unknown>;
  settingSources?: Array<'user' | 'project' | 'local'>;
  addDirs?: string[];
  resume?: string;
  continue?: boolean;
  forkSession?: boolean;
  sessionId?: string;
  effort?: Effort;
  jsonSchema?: JsonSchema;
  agents?: Record<string, { description: string; prompt: string; tools?: string[]; model?: string }>;
  agent?: string;
  bare?: boolean;
  dangerouslySkipPermissions?: boolean;
  noSessionPersistence?: boolean;
  includePartialMessages?: boolean;
  includeHookEvents?: boolean;
  extraArgs?: string[];
  env?: Record<string, string>;
  cwd?: string;
  timeoutMs?: number;
  killGraceMs?: number;
  /** Name used in agentPath. Default 'claude-code'. */
  agentName?: string;
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

export function buildClaudeArgs(o: ClaudeCodeEngineOptions, run: CliRunOptions = {}): string[] {
  const a = ['-p', '--output-format', 'stream-json', '--verbose'];
  const flag = (name: string, on: boolean | undefined) => on && a.push(name);
  const val = (name: string, v: string | number | undefined) => v !== undefined && v !== '' && a.push(name, String(v));
  const list = (name: string, v: string[] | undefined) => v?.length && a.push(name, ...v);
  val('--model', o.model);
  val('--fallback-model', Array.isArray(o.fallbackModel) ? o.fallbackModel.join(',') : o.fallbackModel);
  val('--max-turns', o.maxTurns);
  const budget = [o.maxBudgetUsd, run.maxBudgetUsd].filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  if (budget.length) val('--max-budget-usd', Math.max(0, Math.min(...budget)).toFixed(2));
  val('--permission-mode', o.permissionMode === 'default' ? 'manual' : o.permissionMode);
  val('--permission-prompts', o.permissionPrompts);
  list('--allowedTools', o.allowedTools);
  list('--disallowedTools', o.disallowedTools);
  if (o.tools) a.push('--tools', o.tools.join(','));
  val('--append-system-prompt', o.appendSystemPrompt);
  val('--system-prompt', o.systemPrompt);
  list('--mcp-config', o.mcpConfig);
  flag('--strict-mcp-config', o.strictMcpConfig);
  if (o.settings !== undefined) a.push('--settings', typeof o.settings === 'string' ? o.settings : JSON.stringify(o.settings));
  if (o.settingSources) a.push('--setting-sources', o.settingSources.join(','));
  list('--add-dir', o.addDirs);
  val('--resume', o.resume);
  flag('--continue', o.continue);
  flag('--fork-session', o.forkSession);
  val('--session-id', o.sessionId);
  val('--effort', o.effort);
  if (o.jsonSchema) a.push('--json-schema', JSON.stringify(o.jsonSchema));
  if (o.agents) a.push('--agents', JSON.stringify(o.agents));
  val('--agent', o.agent);
  flag('--bare', o.bare);
  flag('--dangerously-skip-permissions', o.dangerouslySkipPermissions);
  flag('--no-session-persistence', o.noSessionPersistence);
  flag('--include-partial-messages', o.includePartialMessages);
  flag('--include-hook-events', o.includeHookEvents);
  if (o.extraArgs) a.push(...o.extraArgs);
  return a;
}

// ---------------------------------------------------------------------------
// stream-json parser
// ---------------------------------------------------------------------------

export interface StreamParserOptions {
  agentPath?: string[];
  emit?: (e: AgentEvent) => void;
  sessionId?: string;
  now?: () => number;
}

interface PendingMessage {
  id: string;
  model: string;
  parts: ContentPart[];
  usage: Usage;
  stopReason?: string | null;
  parent: string | null;
  startedAt: number;
}

export function mapClaudeUsage(u: any): Usage {
  return {
    inputTokens: Number(u?.input_tokens ?? u?.inputTokens ?? 0),
    outputTokens: Number(u?.output_tokens ?? u?.outputTokens ?? 0),
    cacheReadTokens: Number(u?.cache_read_input_tokens ?? u?.cacheReadInputTokens ?? 0),
    cacheWriteTokens: Number(u?.cache_creation_input_tokens ?? u?.cacheCreationInputTokens ?? 0),
    reasoningTokens: Number(u?.output_tokens_details?.thinking_tokens ?? u?.thinkingTokens ?? 0),
  };
}

const STOP: Record<string, StopReason> = { end_turn: 'end_turn', tool_use: 'tool_use', max_tokens: 'max_tokens', stop_sequence: 'stop_sequence', refusal: 'refusal', pause_turn: 'pause_turn', model_context_window_exceeded: 'context_overflow' };

function toolResultContent(c: unknown): ToolResult['content'] {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return c === undefined || c === null ? '' : JSON.stringify(c);
  const parts: Array<{ type: 'text'; text: string } | { type: 'image'; mediaType: string; data: string }> = [];
  for (const b of c as any[]) {
    if (b?.type === 'text') parts.push({ type: 'text', text: String(b.text ?? '') });
    else if (b?.type === 'image' && b.source?.data) parts.push({ type: 'image', mediaType: b.source.media_type ?? 'image/png', data: b.source.data });
    else parts.push({ type: 'text', text: JSON.stringify(b) });
  }
  return parts.every((p) => p.type === 'text') ? parts.map((p) => (p as { text: string }).text).join('\n') : parts;
}

/** Map a stream-json `result` event (or its absence) to a RunStatus + reason. */
export function mapClaudeResult(r: any | null, exit: Pick<ProcessExit, 'aborted' | 'timedOut' | 'exitCode' | 'stderr' | 'spawnError'> & { timeoutMs?: number }): { status: RunStatus; reason?: string } {
  if (exit.aborted) return { status: 'aborted', reason: 'aborted by caller' };
  if (!r) {
    if (exit.timedOut) return { status: 'budget_exceeded', reason: `claude timed out${exit.timeoutMs ? ` after ${exit.timeoutMs}ms` : ''} without a result` };
    if (exit.spawnError) return { status: 'error', reason: `failed to start claude: ${exit.spawnError}` };
    return { status: 'error', reason: `claude exited with code ${exit.exitCode} without a result event${exit.stderr ? `: ${tail(exit.stderr.trim(), 800)}` : ''}` };
  }
  const errs = Array.isArray(r.errors) && r.errors.length ? r.errors.join('; ') : undefined;
  switch (r.subtype) {
    case 'success':
      if (r.stop_reason === 'tool_deferred') return { status: 'deferred', reason: `tool call deferred${r.deferred_tool_use ? `: ${JSON.stringify(r.deferred_tool_use)}` : ''}` };
      if (r.stop_reason === 'refusal') return { status: 'refused', reason: 'model refused' };
      if (r.is_error) return { status: 'error', reason: errs ?? (r.api_error_status ? `API error ${r.api_error_status}` : String(r.result ?? 'error result')) };
      return { status: 'completed', reason: r.terminal_reason && r.terminal_reason !== 'completed' ? r.terminal_reason : undefined };
    case 'error_max_turns':
      return { status: 'max_turns', reason: errs ?? 'maximum turns reached' };
    case 'error_max_budget_usd':
      return { status: 'budget_exceeded', reason: errs ?? 'max budget reached' };
    case 'error_max_structured_output_retries':
      return { status: 'error', reason: errs ?? 'structured output retries exhausted' };
    case 'error_during_execution':
      return { status: exit.timedOut ? 'budget_exceeded' : 'error', reason: errs ?? 'error during execution' };
    default:
      if (r.terminal_reason === 'max_turns') return { status: 'max_turns', reason: errs };
      if (r.terminal_reason === 'budget_exhausted') return { status: 'budget_exceeded', reason: errs };
      return { status: 'error', reason: `unrecognized result subtype ${String(r.subtype)}${errs ? `: ${errs}` : ''}` };
  }
}

export class ClaudeStreamParser {
  sessionId: string;
  model = '';
  result: any = null;
  finalText = '';
  modelCalls = 0;
  toolCalls = 0;
  compactions = 0;
  readonly totals: UsageTotals = emptyTotals();
  private started = false;
  /** In-flight assistant message per agent (key: parent_tool_use_id, '' for the root agent). */
  private pending = new Map<string, PendingMessage>();
  private calls = new Map<string, { name: string; input: unknown; ts: number; path: string[] }>();
  private lastBoundary: number;
  private readonly emit: (e: AgentEvent) => void;
  private readonly agentPath: string[];
  private readonly now: () => number;

  constructor(opts: StreamParserOptions = {}) {
    this.emit = opts.emit ?? (() => {});
    this.agentPath = opts.agentPath ?? ['claude-code'];
    this.sessionId = opts.sessionId ?? 'claude-pending';
    this.now = opts.now ?? Date.now;
    this.lastBoundary = this.now();
  }

  private base(path = this.agentPath) {
    return { sessionId: this.sessionId, agentPath: path, ts: this.now() };
  }

  private pathFor(parent: string | null | undefined): string[] {
    return parent ? [...this.agentPath, `subagent:${parent}`] : this.agentPath;
  }

  private start(sessionId?: string): void {
    if (sessionId) this.sessionId = sessionId;
    if (this.started) return;
    this.started = true;
    this.emit({ type: 'session.start', ...this.base(), ...(this.model ? { model: this.model } : {}) });
  }

  push(line: string): void {
    const t = line.trim();
    if (!t.startsWith('{')) return;
    let j: any;
    try {
      j = JSON.parse(t);
    } catch {
      this.emit({ type: 'log', ...this.base(), level: 'warn', message: 'unparseable stream-json line', data: tail(t, 300) });
      return;
    }
    switch (j.type) {
      case 'system':
        return this.onSystem(j);
      case 'assistant':
        return this.onAssistant(j);
      case 'user':
        return this.onUser(j);
      case 'result':
        this.flushAll();
        this.start(j.session_id);
        this.result = j;
        return;
      case 'stream_event': {
        const d = j.event?.delta;
        if (j.event?.type === 'content_block_delta' && d?.type === 'text_delta') this.emit({ type: 'model.delta', ...this.base(this.pathFor(j.parent_tool_use_id)), delta: { type: 'text_delta', text: d.text } });
        else if (j.event?.type === 'content_block_delta' && d?.type === 'thinking_delta') this.emit({ type: 'model.delta', ...this.base(this.pathFor(j.parent_tool_use_id)), delta: { type: 'thinking_delta', text: d.thinking } });
        return;
      }
      default:
        this.emit({ type: 'custom', ...this.base(), name: `claude.${j.type ?? 'unknown'}`, data: j });
    }
  }

  private onSystem(j: any): void {
    if (j.subtype === 'init') {
      this.model = j.model ?? this.model;
      this.start(j.session_id);
      this.emit({ type: 'custom', ...this.base(), name: 'claude.init', data: { model: j.model, cwd: j.cwd, permissionMode: j.permissionMode, version: j.claude_code_version, tools: j.tools?.length, mcpServers: j.mcp_servers, agents: j.agents } });
      return;
    }
    this.start(j.session_id);
    if (j.subtype === 'compact_boundary') {
      this.flushAll();
      this.compactions++;
      const m = j.compact_metadata ?? j.compactMetadata ?? {};
      this.emit({ type: 'compact', ...this.base(), epoch: this.compactions + 1, tokensBefore: Number(m.pre_tokens ?? m.preTokens ?? 0), tokensAfter: Number(m.post_tokens ?? m.postTokens ?? 0), reason: String(m.trigger ?? 'auto') });
    } else if (j.subtype === 'api_retry') {
      this.emit({ type: 'log', ...this.base(), level: 'warn', message: `API retry ${j.attempt ?? ''}`.trim(), data: j });
    } else if (j.subtype !== 'status') {
      this.emit({ type: 'custom', ...this.base(), name: `claude.system.${j.subtype ?? 'unknown'}`, data: j });
    }
  }

  private onAssistant(j: any): void {
    this.start(j.session_id);
    const msg = j.message ?? {};
    const id = String(msg.id ?? j.uuid ?? `msg-${this.modelCalls}`);
    const key = j.parent_tool_use_id ?? '';
    const cur = this.pending.get(key);
    if (cur && cur.id !== id) this.flush(key);
    let p = this.pending.get(key);
    if (!p) {
      p = { id, model: msg.model ?? this.model, parts: [], usage: mapClaudeUsage(msg.usage), parent: j.parent_tool_use_id ?? null, startedAt: this.lastBoundary };
      this.pending.set(key, p);
    }
    if (msg.usage) p.usage = mapClaudeUsage(msg.usage);
    if (msg.stop_reason) p.stopReason = msg.stop_reason;
    for (const b of Array.isArray(msg.content) ? msg.content : []) {
      if (b.type === 'text') p.parts.push({ type: 'text', text: String(b.text ?? '') });
      else if (b.type === 'thinking') p.parts.push({ type: 'thinking', text: String(b.thinking ?? ''), signature: b.signature });
      else if (b.type === 'redacted_thinking') p.parts.push({ type: 'thinking', text: '', signature: b.data, redacted: true });
      else if (b.type === 'tool_use') {
        const path = this.pathFor(p.parent);
        p.parts.push({ type: 'tool_call', id: b.id, name: b.name, input: b.input });
        this.calls.set(b.id, { name: b.name, input: b.input, ts: this.now(), path });
        this.toolCalls++;
        this.emit({ type: 'tool.start', ...this.base(path), call: { id: b.id, name: b.name, input: b.input } });
      } else p.parts.push({ type: 'opaque', provider: 'anthropic', data: b });
    }
  }

  private onUser(j: any): void {
    this.flush(j.parent_tool_use_id ?? '');
    this.start(j.session_id);
    const content = j.message?.content;
    if (!Array.isArray(content)) return;
    const parts: ContentPart[] = [];
    for (const b of content) {
      if (b?.type !== 'tool_result') continue;
      const call = this.calls.get(b.tool_use_id);
      const result: ToolResult = { content: toolResultContent(b.content), isError: b.is_error === true };
      parts.push({ type: 'tool_result', callId: b.tool_use_id, content: result.content, isError: result.isError });
      this.calls.delete(b.tool_use_id);
      this.emit({
        type: 'tool.end',
        ...this.base(call?.path ?? this.pathFor(j.parent_tool_use_id)),
        call: { id: b.tool_use_id, name: call?.name ?? 'unknown', input: call?.input },
        result,
        durationMs: call ? this.now() - call.ts : 0,
      });
    }
    if (parts.length) this.emit({ type: 'message', ...this.base(this.pathFor(j.parent_tool_use_id)), message: { role: 'user', content: parts, meta: { kind: 'tool_results', source: 'claude-code' } }, epoch: this.compactions + 1 });
    this.lastBoundary = this.now();
  }

  private flushAll(): void {
    for (const key of [...this.pending.keys()]) this.flush(key);
  }

  private flush(key: string): void {
    const p = this.pending.get(key);
    if (!p) return;
    this.pending.delete(key);
    this.modelCalls++;
    const model = p.model || this.model;
    const text = p.parts.map((x) => (x.type === 'text' ? x.text : '')).join('');
    const stopReason: StopReason = p.stopReason ? STOP[p.stopReason] ?? 'other' : p.parts.some((x) => x.type === 'tool_call') ? 'tool_use' : 'end_turn';
    const costUsd = costOf(model, p.usage);
    this.totals.inputTokens += p.usage.inputTokens;
    this.totals.outputTokens += p.usage.outputTokens;
    this.totals.cacheReadTokens = (this.totals.cacheReadTokens ?? 0) + (p.usage.cacheReadTokens ?? 0);
    this.totals.cacheWriteTokens = (this.totals.cacheWriteTokens ?? 0) + (p.usage.cacheWriteTokens ?? 0);
    this.totals.costUsd += costUsd;
    const path = this.pathFor(p.parent);
    this.emit({ type: 'model.response', ...this.base(path), turn: this.modelCalls, model, provider: 'claude-code', responseId: p.id, usage: p.usage, costUsd, latencyMs: Math.max(0, this.now() - p.startedAt), stopReason, text });
    const message: Message = { role: 'assistant', content: p.parts, meta: { kind: 'assistant', source: 'claude-code', messageId: p.id } };
    this.emit({ type: 'message', ...this.base(path), message, epoch: this.compactions + 1 });
    if (!p.parent && text.trim()) this.finalText = text;
    this.lastBoundary = this.now();
  }

  /** Close out the stream and produce the RunResult (emits session.end). */
  finish(exit: ProcessExit & { timeoutMs?: number }): RunResult {
    this.flushAll();
    this.start();
    for (const [id, c] of this.calls) {
      this.emit({ type: 'tool.end', ...this.base(c.path), call: { id, name: c.name, input: c.input }, result: { content: 'tool call did not complete before the process ended', isError: true }, durationMs: this.now() - c.ts });
    }
    this.calls.clear();
    const r = this.result;
    const { status, reason } = mapClaudeResult(r, exit);
    const usage: UsageTotals = { ...this.totals, modelCalls: this.modelCalls, toolCalls: this.toolCalls };
    if (r?.modelUsage && typeof r.modelUsage === 'object') {
      const mu = Object.values(r.modelUsage) as any[];
      usage.inputTokens = mu.reduce((s, m) => s + Number(m.inputTokens ?? 0), 0);
      usage.outputTokens = mu.reduce((s, m) => s + Number(m.outputTokens ?? 0), 0);
      usage.cacheReadTokens = mu.reduce((s, m) => s + Number(m.cacheReadInputTokens ?? 0), 0);
      usage.cacheWriteTokens = mu.reduce((s, m) => s + Number(m.cacheCreationInputTokens ?? 0), 0);
      usage.reasoningTokens = mu.reduce((s, m) => s + Number(m.thinkingTokens ?? 0), 0);
    } else if (r?.usage) {
      Object.assign(usage, mapClaudeUsage(r.usage));
    }
    if (typeof r?.total_cost_usd === 'number') usage.costUsd = r.total_cost_usd;
    const result: RunResult = {
      status,
      finalText: typeof r?.result === 'string' ? r.result : this.finalText,
      output: r?.structured_output,
      reason,
      turns: typeof r?.num_turns === 'number' ? r.num_turns : this.modelCalls,
      epochs: this.compactions + 1,
      usage,
      durationMs: typeof r?.duration_ms === 'number' ? r.duration_ms : exit.durationMs,
      sessionId: this.sessionId,
      ...(status === 'error' ? { error: { message: reason ?? 'error' } } : {}),
    };
    this.emit({ type: 'session.end', ...this.base(), result });
    return result;
  }
}

/** Parse a complete stream-json transcript (e.g. a ralph.sh iteration log). */
export function parseClaudeStreamJson(text: string | string[], exit: Partial<ProcessExit> = {}): { events: AgentEvent[]; result: RunResult } {
  const events: AgentEvent[] = [];
  const parser = new ClaudeStreamParser({ emit: (e) => events.push(e) });
  for (const l of Array.isArray(text) ? text : text.split('\n')) parser.push(l);
  const result = parser.finish({ exitCode: 0, signal: null, timedOut: false, aborted: false, stderr: '', durationMs: 0, ...exit });
  return { events, result };
}

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export class ClaudeCodeEngine {
  readonly name = 'claude-code';
  readonly opts: ClaudeCodeEngineOptions;

  constructor(opts: ClaudeCodeEngineOptions = {}) {
    this.opts = opts;
  }

  buildArgs(run: CliRunOptions = {}): string[] {
    return buildClaudeArgs(this.opts, run);
  }

  async run(prompt: string, run: CliRunOptions = {}): Promise<RunResult> {
    const emit = makeEmitter(run.sinks);
    const parser = new ClaudeStreamParser({ agentPath: run.agentPath ?? [this.opts.agentName ?? 'claude-code'], emit, sessionId: this.opts.sessionId ?? this.opts.resume });
    const timeoutMs = run.timeoutMs ?? this.opts.timeoutMs;
    const exit = await spawnLines(this.opts.bin ?? 'claude', this.buildArgs(run), {
      cwd: run.cwd ?? this.opts.cwd ?? process.cwd(),
      env: { ...process.env, ...(this.opts.env ?? {}), ...(run.env ?? {}) },
      stdin: prompt,
      signal: run.signal,
      timeoutMs,
      killGraceMs: this.opts.killGraceMs,
      onLine: (l) => parser.push(l),
    });
    return parser.finish({ ...exit, timeoutMs });
  }
}

/** Episode runner for runCliOuterLoop: `(prompt, {cwd, signal, sinks}) => Promise<RunResult>`. */
export function claudeCodeRunner(opts: ClaudeCodeEngineOptions = {}): CliRunner {
  const engine = new ClaudeCodeEngine(opts);
  return (prompt, run) => engine.run(prompt, run);
}
