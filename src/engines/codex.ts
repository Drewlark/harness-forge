/**
 * CodexEngine — drive `codex exec --json` headlessly and translate its JSONL events into
 * harness-forge AgentEvents and a RunResult.
 *
 * Event shapes (research/01 §2.2 "Headless, SDK, app-server"; codex-rs exec JSONL — NOT verified
 * against a live binary, codex is not installed on the authoring machine; the parser is tolerant
 * and unit-tested on fixture lines):
 *  - `{"type":"thread.started","thread_id"}`            → session.start
 *  - `{"type":"turn.started"}`                          → turn.start
 *  - `{"type":"item.started"|"item.updated"|"item.completed","item":{id,type,...}}` with item types
 *    `agent_message{text}`, `reasoning{text}`, `command_execution{command, aggregated_output,
 *    exit_code, status}`, `file_change{changes[{path,kind}], status}`, `mcp_tool_call{server, tool,
 *    arguments, result, error, status}`, `web_search{query}`, `todo_list{items}`
 *                                                       → message / tool.start / tool.end / custom
 *  - `{"type":"turn.completed","usage":{input_tokens, cached_input_tokens, output_tokens}}`
 *                                                       → model.response (one per turn; OpenAI
 *                                                         input_tokens include cached tokens)
 *  - `{"type":"turn.failed","error":{message}}`, `{"type":"error","message"}` → error status
 * Codex reports tokens, not dollars: pass `pricing` to estimate cost.
 *
 * Flags (research/01 §2.2, research/02 §P14): `exec`, `--json`, `-m/--model`, `--sandbox
 * read-only|workspace-write|danger-full-access`, `-o/--output-last-message`, `--output-schema`,
 * `exec resume --last|<id>`. Commonly used but unverified here: `--full-auto`,
 * `--dangerously-bypass-approvals-and-sandbox`, `--skip-git-repo-check`, `-C`, `-c key=value`,
 * `--profile` — exposed as options, off by default. The prompt is passed as the final positional
 * argument after `--`.
 */
import type { AgentEvent, ModelPricing, RunResult, RunStatus, ToolResult, Usage, UsageTotals } from '../core/types.ts';
import { costOf, emptyTotals } from '../core/util.ts';
import { makeEmitter, spawnLines, tail, type CliRunner, type CliRunOptions, type ProcessExit } from './process.ts';

export interface CodexEngineOptions {
  bin?: string;
  model?: string;
  sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
  fullAuto?: boolean;
  dangerouslyBypassApprovalsAndSandbox?: boolean;
  skipGitRepoCheck?: boolean;
  /** `-c key=value` config overrides. Values are TOML literals (strings must be quoted). */
  config?: Record<string, string>;
  profile?: string;
  outputSchemaFile?: string;
  outputLastMessageFile?: string;
  /** Resume the last session or a specific session id. */
  resume?: 'last' | string;
  images?: string[];
  extraArgs?: string[];
  env?: Record<string, string>;
  cwd?: string;
  timeoutMs?: number;
  killGraceMs?: number;
  agentName?: string;
  /** $/1M tokens for cost estimates, keyed by model id. */
  pricing?: Record<string, ModelPricing>;
}

export function buildCodexArgs(o: CodexEngineOptions, prompt: string): string[] {
  const a = ['exec', '--json'];
  if (o.model) a.push('-m', o.model);
  if (o.sandbox) a.push('--sandbox', o.sandbox);
  if (o.fullAuto) a.push('--full-auto');
  if (o.dangerouslyBypassApprovalsAndSandbox) a.push('--dangerously-bypass-approvals-and-sandbox');
  if (o.skipGitRepoCheck) a.push('--skip-git-repo-check');
  if (o.profile) a.push('--profile', o.profile);
  for (const [k, v] of Object.entries(o.config ?? {})) a.push('-c', `${k}=${v}`);
  if (o.outputSchemaFile) a.push('--output-schema', o.outputSchemaFile);
  if (o.outputLastMessageFile) a.push('-o', o.outputLastMessageFile);
  for (const img of o.images ?? []) a.push('-i', img);
  if (o.extraArgs) a.push(...o.extraArgs);
  if (o.resume) a.push('resume', ...(o.resume === 'last' ? ['--last'] : [o.resume]));
  a.push('--', prompt);
  return a;
}

export function mapCodexUsage(u: any): Usage {
  const input = Number(u?.input_tokens ?? 0);
  const cached = Number(u?.cached_input_tokens ?? 0);
  return { inputTokens: Math.max(0, input - cached), outputTokens: Number(u?.output_tokens ?? 0), cacheReadTokens: cached, reasoningTokens: Number(u?.reasoning_output_tokens ?? 0) };
}

export interface CodexParserOptions {
  agentPath?: string[];
  emit?: (e: AgentEvent) => void;
  model?: string;
  pricing?: Record<string, ModelPricing>;
  now?: () => number;
}

export class CodexJsonParser {
  sessionId = 'codex-pending';
  finalText = '';
  turns = 0;
  completedTurns = 0;
  toolCalls = 0;
  readonly errors: string[] = [];
  turnFailed: string | null = null;
  readonly totals: UsageTotals = emptyTotals();
  private started = false;
  /** agent_message texts of the open turn; emitted as one assistant message after the turn's model.response. */
  private turnTexts: string[] = [];
  private turnStartedAt: number;
  private open = new Map<string, { name: string; input: unknown; ts: number }>();
  private readonly emit: (e: AgentEvent) => void;
  private readonly agentPath: string[];
  private readonly now: () => number;
  private readonly model: string;
  private readonly pricing?: Record<string, ModelPricing>;

  constructor(opts: CodexParserOptions = {}) {
    this.emit = opts.emit ?? (() => {});
    this.agentPath = opts.agentPath ?? ['codex'];
    this.now = opts.now ?? Date.now;
    this.model = opts.model ?? 'codex';
    this.pricing = opts.pricing;
    this.turnStartedAt = this.now();
  }

  private base() {
    return { sessionId: this.sessionId, agentPath: this.agentPath, ts: this.now() };
  }

  private start(): void {
    if (this.started) return;
    this.started = true;
    this.emit({ type: 'session.start', ...this.base(), model: this.model });
  }

  push(line: string): void {
    const t = line.trim();
    if (!t.startsWith('{')) return;
    let j: any;
    try {
      j = JSON.parse(t);
    } catch {
      return;
    }
    switch (j.type) {
      case 'thread.started':
        this.sessionId = String(j.thread_id ?? j.session_id ?? this.sessionId);
        this.start();
        return;
      case 'turn.started':
        this.start();
        this.turns++;
        this.flushMessage();
        this.turnStartedAt = this.now();
        this.emit({ type: 'turn.start', ...this.base(), turn: this.turns });
        return;
      case 'item.started':
        this.start();
        return this.itemStarted(j.item ?? {});
      case 'item.updated':
        if (j.item?.type === 'todo_list') this.emit({ type: 'custom', ...this.base(), name: 'codex.todo_list', data: j.item.items ?? j.item });
        return;
      case 'item.completed':
        this.start();
        return this.itemCompleted(j.item ?? {});
      case 'turn.completed': {
        this.start();
        this.completedTurns++;
        const usage = mapCodexUsage(j.usage);
        const costUsd = this.pricing ? costOf(this.model, usage, this.pricing) : 0;
        this.totals.inputTokens += usage.inputTokens;
        this.totals.outputTokens += usage.outputTokens;
        this.totals.cacheReadTokens = (this.totals.cacheReadTokens ?? 0) + (usage.cacheReadTokens ?? 0);
        this.totals.reasoningTokens = (this.totals.reasoningTokens ?? 0) + (usage.reasoningTokens ?? 0);
        this.totals.costUsd += costUsd;
        this.totals.modelCalls++;
        this.emit({ type: 'model.response', ...this.base(), turn: this.turns || this.completedTurns, model: this.model, provider: 'codex', usage, costUsd, latencyMs: Math.max(0, this.now() - this.turnStartedAt), stopReason: 'end_turn', text: this.turnTexts.join('\n\n') });
        this.flushMessage();
        return;
      }
      case 'turn.failed':
        this.start();
        this.turnFailed = String(j.error?.message ?? j.message ?? 'turn failed');
        this.flushMessage();
        this.emit({ type: 'log', ...this.base(), level: 'error', message: `codex turn failed: ${this.turnFailed}`, data: j });
        return;
      case 'error':
        this.errors.push(String(j.message ?? j.error?.message ?? 'error'));
        this.emit({ type: 'log', ...this.base(), level: 'error', message: `codex error: ${this.errors[this.errors.length - 1]}`, data: j });
        return;
      default:
        this.emit({ type: 'custom', ...this.base(), name: `codex.${j.type ?? 'unknown'}`, data: j });
    }
  }

  /**
   * Codex reports usage once per turn (turn.completed), after the turn's agent_message items, so the
   * assistant text is held back and emitted after model.response — the order the in-process loop and
   * the Claude Code parser use, which trajectory/ATIF export pairs into one model step per turn.
   */
  private flushMessage(): void {
    if (!this.turnTexts.length) return;
    const text = this.turnTexts.join('\n\n');
    this.turnTexts = [];
    this.emit({ type: 'message', ...this.base(), message: { role: 'assistant', content: [{ type: 'text', text }], meta: { kind: 'assistant', source: 'codex' } }, epoch: 1 });
  }

  private describe(item: any): { name: string; input: unknown } {
    switch (item.type) {
      case 'command_execution':
        return { name: 'shell', input: { command: item.command } };
      case 'file_change':
        return { name: 'apply_patch', input: { changes: item.changes ?? [] } };
      case 'mcp_tool_call':
        return { name: `mcp__${item.server ?? 'unknown'}__${item.tool ?? 'unknown'}`, input: item.arguments ?? {} };
      case 'web_search':
        return { name: 'web_search', input: { query: item.query } };
      default:
        return { name: String(item.type), input: item };
    }
  }

  private isTool(item: any): boolean {
    return ['command_execution', 'file_change', 'mcp_tool_call', 'web_search'].includes(item.type);
  }

  private itemStarted(item: any): void {
    if (!this.isTool(item)) return;
    const id = String(item.id ?? `item-${this.toolCalls}`);
    if (this.open.has(id)) return;
    const d = this.describe(item);
    this.open.set(id, { ...d, ts: this.now() });
    this.toolCalls++;
    this.emit({ type: 'tool.start', ...this.base(), call: { id, ...d } });
  }

  private itemCompleted(item: any): void {
    if (item.type === 'agent_message') {
      const text = String(item.text ?? '');
      if (text.trim()) {
        this.turnTexts.push(text);
        this.finalText = text;
      }
      return;
    }
    if (item.type === 'reasoning') {
      this.emit({ type: 'custom', ...this.base(), name: 'codex.reasoning', data: { text: item.text } });
      return;
    }
    if (item.type === 'todo_list') {
      this.emit({ type: 'custom', ...this.base(), name: 'codex.todo_list', data: item.items ?? item });
      return;
    }
    if (!this.isTool(item)) {
      this.emit({ type: 'custom', ...this.base(), name: `codex.item.${item.type ?? 'unknown'}`, data: item });
      return;
    }
    const id = String(item.id ?? `item-${this.toolCalls}`);
    if (!this.open.has(id)) this.itemStarted({ ...item, id });
    const call = this.open.get(id)!;
    this.open.delete(id);
    const status = String(item.status ?? 'completed');
    const denied = status === 'declined';
    let result: ToolResult;
    switch (item.type) {
      case 'command_execution':
        result = { content: String(item.aggregated_output ?? ''), isError: status === 'failed' || denied || (typeof item.exit_code === 'number' && item.exit_code !== 0), meta: { exitCode: item.exit_code } };
        break;
      case 'file_change':
        result = { content: (item.changes ?? []).map((c: any) => `${c.kind ?? 'update'} ${c.path}`).join('\n'), isError: status === 'failed' || denied, meta: { filesChanged: (item.changes ?? []).map((c: any) => c.path) } };
        break;
      case 'mcp_tool_call': {
        const err = item.error?.message ?? (typeof item.error === 'string' ? item.error : undefined);
        const content = err ?? (typeof item.result === 'string' ? item.result : JSON.stringify(item.result?.content ?? item.result ?? ''));
        result = { content, isError: !!err || status === 'failed' || denied };
        break;
      }
      default:
        result = { content: '', isError: status === 'failed' };
    }
    this.emit({ type: 'tool.end', ...this.base(), call: { id, name: call.name, input: call.input }, result, durationMs: this.now() - call.ts, ...(denied ? { denied: true, errorKind: 'denied' as const } : result.isError ? { errorKind: 'execution' as const } : {}) });
  }

  finish(exit: ProcessExit & { timeoutMs?: number }): RunResult {
    this.start();
    for (const [id, c] of this.open) this.emit({ type: 'tool.end', ...this.base(), call: { id, name: c.name, input: c.input }, result: { content: 'tool call did not complete before the process ended', isError: true }, durationMs: this.now() - c.ts });
    this.open.clear();
    this.flushMessage();
    let status: RunStatus;
    let reason: string | undefined;
    if (exit.aborted) [status, reason] = ['aborted', 'aborted by caller'];
    else if (exit.timedOut) [status, reason] = ['budget_exceeded', `codex timed out${exit.timeoutMs ? ` after ${exit.timeoutMs}ms` : ''}`];
    else if (exit.spawnError) [status, reason] = ['error', `failed to start codex: ${exit.spawnError}`];
    else if (this.turnFailed) [status, reason] = ['error', this.turnFailed];
    else if (exit.exitCode !== 0) [status, reason] = ['error', `codex exited with code ${exit.exitCode}${this.errors.length ? `: ${this.errors.join('; ')}` : exit.stderr ? `: ${tail(exit.stderr.trim(), 800)}` : ''}`];
    else if (this.completedTurns > 0) status = 'completed';
    else [status, reason] = ['error', `codex produced no completed turn${this.errors.length ? `: ${this.errors.join('; ')}` : ''}`];
    const result: RunResult = {
      status,
      finalText: this.finalText,
      reason,
      turns: this.completedTurns,
      epochs: 1,
      usage: { ...this.totals, toolCalls: this.toolCalls },
      durationMs: exit.durationMs,
      sessionId: this.sessionId,
      ...(status === 'error' ? { error: { message: reason ?? 'error' } } : {}),
    };
    this.emit({ type: 'session.end', ...this.base(), result });
    return result;
  }
}

export function parseCodexJsonl(text: string | string[], exit: Partial<ProcessExit> = {}, opts: CodexParserOptions = {}): { events: AgentEvent[]; result: RunResult } {
  const events: AgentEvent[] = [];
  const parser = new CodexJsonParser({ ...opts, emit: (e) => events.push(e) });
  for (const l of Array.isArray(text) ? text : text.split('\n')) parser.push(l);
  return { events, result: parser.finish({ exitCode: 0, signal: null, timedOut: false, aborted: false, stderr: '', durationMs: 0, ...exit }) };
}

export class CodexEngine {
  readonly name = 'codex';
  readonly opts: CodexEngineOptions;

  constructor(opts: CodexEngineOptions = {}) {
    this.opts = opts;
  }

  buildArgs(prompt: string): string[] {
    return buildCodexArgs(this.opts, prompt);
  }

  async run(prompt: string, run: CliRunOptions = {}): Promise<RunResult> {
    const parser = new CodexJsonParser({ agentPath: run.agentPath ?? [this.opts.agentName ?? 'codex'], emit: makeEmitter(run.sinks), model: this.opts.model, pricing: this.opts.pricing });
    const timeoutMs = run.timeoutMs ?? this.opts.timeoutMs;
    const exit = await spawnLines(this.opts.bin ?? 'codex', this.buildArgs(prompt), {
      cwd: run.cwd ?? this.opts.cwd ?? process.cwd(),
      env: { ...process.env, ...(this.opts.env ?? {}), ...(run.env ?? {}) },
      signal: run.signal,
      timeoutMs,
      killGraceMs: this.opts.killGraceMs,
      onLine: (l) => parser.push(l),
    });
    return parser.finish({ ...exit, timeoutMs });
  }
}

export function codexRunner(opts: CodexEngineOptions = {}): CliRunner {
  const engine = new CodexEngine(opts);
  return (prompt, run) => engine.run(prompt, run);
}
