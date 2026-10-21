/**
 * Session — the agent loop.
 *
 *   ┌──────────────── epoch (append-only) ────────────────┐
 *   │ prompt → [model → tools → results(+context)]* → stop │ ── context strategy may
 *   └──────────────────────────────────────────────────────┘    start a new epoch
 *
 * The loop itself is small and boring on purpose. All policy lives in hooks,
 * middleware, context strategies and tools, so a harness is "this loop + a
 * chosen set of components".
 */
import { HookBus } from './hooks.ts';
import { validate, formatIssues, applyDefaults, extractJson } from './schema.ts';
import type {
  AgentConfig,
  AgentEvent,
  ContentPart,
  EpochTransition,
  HookEventName,
  HookPayloads,
  Message,
  MessageMeta,
  ModelCapabilities,
  ModelMiddleware,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  RunResult,
  RunStatus,
  SessionHandle,
  SystemBlock,
  Tool,
  ToolCallInfo,
  ToolCallPart,
  ToolResult,
  ToolResultPart,
  ToolSpec,
  UsageTotals,
} from './types.ts';
import {
  addUsage,
  costOf,
  emptyTotals,
  estimateMessageTokens,
  newId,
  normalizeToolResult,
  resultText,
  textOf,
  toolCallsOf,
  truncateMiddle,
  DEFAULT_PRICING,
  USER_MESSAGES_KEY,
} from './util.ts';

const DEFAULT_MAX_RESULT_CHARS = 60_000;

interface PendingContext {
  text: string;
  kind: NonNullable<MessageMeta['kind']>;
  source?: string;
}

export class StopSession extends Error {
  status: RunStatus;
  constructor(reason: string, status: RunStatus = 'stopped') {
    super(reason);
    this.status = status;
  }
}

export class Session implements SessionHandle {
  readonly id: string;
  readonly agentName: string;
  readonly agentPath: string[];
  readonly depth: number;
  readonly state = new Map<string, unknown>();
  readonly usage: UsageTotals = emptyTotals();
  readonly startedAt = Date.now();
  readonly config: AgentConfig;
  readonly hooks: HookBus;
  readonly tools = new Map<string, Tool>();

  turn = 0;
  epoch = 0;
  /** Current epoch transcript. */
  private transcript: Message[] = [];
  /** Every message across all epochs (for journals / audit). */
  readonly history: Array<{ epoch: number; message: Message }> = [];
  private pending: PendingContext[] = [];
  private stopRequest: { reason: string; status: RunStatus } | null = null;
  private listeners = new Set<(e: AgentEvent) => void>();
  private abortController = new AbortController();
  private systemBlocks: SystemBlock[] = [];
  private toolSpecs: ToolSpec[] = [];
  private middleware: ModelMiddleware[] = [];
  private tokensAtLastRequest = 0;
  private messagesAtLastRequest = 0;
  private stopAttempts = 0;
  private schemaAttempts = 0;
  private continuations = 0;
  private resetRequest: string | null = null;
  private emptyResponses = 0;
  private roundUntrusted = false;
  private warnedUnknownModel = new Set<string>();
  private modelOverride: { model: string; provider?: ModelProvider } | null = null;
  /** run() may be called again with a follow-up (interactive use); setup and session.start happen once. */
  private started = false;

  constructor(config: AgentConfig) {
    this.config = config;
    this.id = newId('ses');
    this.agentName = config.name ?? 'agent';
    this.agentPath = config.parent ? [...config.parent.session.agentPath, config.parent.name] : [this.agentName];
    this.depth = config.parent ? config.parent.session.depth + 1 : 0;
    for (const [k, v] of Object.entries(config.state ?? {})) this.state.set(k, v);

    const plugins = config.plugins ?? [];
    this.hooks = new HookBus([...plugins.flatMap((p) => p.hooks ?? []), ...(config.hooks ?? [])]);
    this.hooks.onFire = (event, hook, outcome) => this.emit({ ...this.base('hook'), event, hook, outcome } as AgentEvent);
    this.hooks.onError = (event, hook, error) => this.log('warn', `hook ${hook} on ${event} failed: ${(error as Error)?.message ?? error}`);

    for (const t of [...(config.tools ?? []), ...plugins.flatMap((p) => p.tools ?? [])]) {
      if (this.tools.has(t.name)) throw new Error(`duplicate tool name: ${t.name}`);
      this.tools.set(t.name, t);
    }
    this.middleware = [...plugins.flatMap((p) => p.middleware ?? []), ...(config.middleware ?? [])];
    for (const sink of config.sinks ?? []) this.listeners.add(sink);
    if (config.signal) {
      if (config.signal.aborted) this.abortController.abort(config.signal.reason);
      else config.signal.addEventListener('abort', () => this.abort(String(config.signal?.reason ?? 'aborted')), { once: true });
    }
    this.freezePrefix();
  }

  // ----- SessionHandle -----------------------------------------------------

  messages(): readonly Message[] {
    return this.transcript;
  }

  emit(event: AgentEvent): void {
    for (const l of this.listeners) {
      try {
        l(event);
      } catch {
        /* sinks must not break the loop */
      }
    }
  }

  steer(text: string, meta: MessageMeta = {}): void {
    this.pending.push({ text, kind: meta.kind ?? 'steer', source: meta.source });
  }

  requestStop(reason: string, status: RunStatus = 'stopped'): void {
    this.stopRequest ??= { reason, status };
  }

  requestContextReset(reason: string): void {
    this.resetRequest ??= reason;
  }

  setModel(model: string, provider?: ModelProvider): void {
    this.modelOverride = { model, provider };
    this.log('info', `model switched to ${model}`);
  }

  get model(): string {
    return this.modelOverride?.model ?? this.config.model;
  }

  get provider(): ModelProvider {
    return this.modelOverride?.provider ?? this.config.provider;
  }

  async fireHook<E extends HookEventName>(name: E, payload: HookPayloads[E]): Promise<{ decision?: import('./types.ts').HookDecision; reason?: string }> {
    const r = await this.runHooks(name, payload);
    return { decision: r.decision, reason: r.reason };
  }

  recordChildUsage(u: UsageTotals): void {
    this.usage.inputTokens += u.inputTokens;
    this.usage.outputTokens += u.outputTokens;
    this.usage.cacheReadTokens = (this.usage.cacheReadTokens ?? 0) + (u.cacheReadTokens ?? 0);
    this.usage.cacheWriteTokens = (this.usage.cacheWriteTokens ?? 0) + (u.cacheWriteTokens ?? 0);
    this.usage.costUsd += u.costUsd;
    this.usage.modelCalls += u.modelCalls;
    this.usage.toolCalls += u.toolCalls;
    this.usage.childCostUsd = (this.usage.childCostUsd ?? 0) + u.costUsd;
  }

  contextUsage(): { tokens: number; window: number; epoch: number } {
    return { tokens: this.estimatedTokens(), window: this.contextWindow(), epoch: this.epoch };
  }

  get signal(): AbortSignal {
    return this.abortController.signal;
  }

  abort(reason = 'aborted'): void {
    if (!this.abortController.signal.aborted) this.abortController.abort(new StopSession(reason, 'aborted'));
  }

  subscribe(listener: (e: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ----- Prefix management -----------------------------------------------------

  /** Freeze system prompt + tool specs for the current epoch (cache/thinking friendly). */
  private freezePrefix(): void {
    const sys = this.config.system;
    const base: SystemBlock[] = typeof sys === 'string' ? [{ text: sys }] : [...(sys ?? [])];
    const sections = (this.config.plugins ?? [])
      .flatMap((p) => p.systemSections ?? [])
      .sort((a, b) => (a.order ?? 500) - (b.order ?? 500) || a.id.localeCompare(b.id));
    const blocks: SystemBlock[] = [...base, ...sections.map((s) => ({ text: s.text }))].filter((b) => b.text.trim().length > 0);
    if (blocks.length) blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache: true };
    this.systemBlocks = blocks;
    this.toolSpecs = [...this.tools.values()]
      .map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, ...(t.strict ? { strict: true } : {}), ...(t.native ? { native: t.native } : {}) }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  // ----- Event helpers -----------------------------------------------------

  private base<T extends AgentEvent['type']>(type: T) {
    return { type, sessionId: this.id, agentPath: this.agentPath, ts: Date.now() };
  }

  log(level: 'debug' | 'info' | 'warn' | 'error', message: string, data?: unknown): void {
    this.emit({ ...this.base('log'), level, message, data } as AgentEvent);
  }

  private async runHooks<E extends HookEventName>(name: E, payload: HookPayloads[E]) {
    // Degradation is always visible in the event stream, not only when a hook listens.
    if (name === 'degraded') this.emit({ ...this.base('custom'), name: 'degraded', data: payload } as AgentEvent);
    const r = await this.hooks.run(name, payload, this);
    for (const c of r.contexts) this.pending.push({ text: c, kind: 'reminder', source: `hook:${name}` });
    if (r.stopSession) this.requestStop(r.stopSession.reason, r.stopSession.status ?? 'stopped');
    return r;
  }

  private append(message: Message): void {
    message.meta = { ts: Date.now(), ...message.meta };
    this.transcript.push(message);
    this.history.push({ epoch: this.epoch, message });
    this.emit({ ...this.base('message'), message, epoch: this.epoch } as AgentEvent);
  }

  private flushPendingInto(parts: ContentPart[]): MessageMeta['kind'] | undefined {
    if (!this.pending.length) return undefined;
    const items = this.pending.splice(0);
    let kind: MessageMeta['kind'] | undefined;
    for (const p of items) {
      kind ??= p.kind;
      if (p.kind === 'steer') this.recordUserMessage(p.text);
      parts.push({ type: 'text', text: renderContext(p) });
    }
    return kind;
  }

  /** User-authored text (task + steers) in order, for context strategies; a flushed message's kind can't tell steers apart from what they were batched with. */
  private recordUserMessage(text: string): void {
    const all = (this.state.get(USER_MESSAGES_KEY) as string[] | undefined) ?? [];
    if (!all.includes(text)) this.state.set(USER_MESSAGES_KEY, [...all, text]);
  }

  /** Error results for calls the loop won't run, so the transcript stays valid. */
  private answerUnexecuted(calls: ToolCallPart[], why: string): void {
    const content: ContentPart[] = calls.map((c) => ({ type: 'tool_result', callId: c.id, content: `Tool call was not executed: ${why}.`, isError: true }));
    this.append({ role: 'user', content, meta: { kind: 'tool_results' } });
  }

  // ----- Main loop -----------------------------------------------------

  async run(input: string | Message[]): Promise<RunResult> {
    const cfg = this.config;
    const maxTurns = cfg.maxTurns ?? 200;
    // maxTurns bounds each run(); a follow-up in the same session gets a fresh allowance
    const firstTurn = this.turn;
    let status: RunStatus = 'completed';
    let reason: string | undefined;
    let finalText = '';
    // Text of earlier responses in a max_tokens continuation chain.
    let continued = '';
    let output: unknown;
    let error: RunResult['error'];

    // An interrupted run (abort() from a UI, e.g. Ctrl-C) doesn't end the session: a follow-up run gets a
    // fresh controller. A caller's own config.signal stays final.
    if (this.abortController.signal.aborted && !cfg.signal?.aborted) this.abortController = new AbortController();
    const inputs: Message[] = typeof input === 'string' ? [{ role: 'user', content: [{ type: 'text', text: input }], meta: { kind: 'prompt' } }] : [...input];
    // Message[] input without a prompt: the first plain-text user message is the task (kept across epochs).
    if (!inputs.some((m) => m.meta?.kind === 'prompt')) {
      const i = inputs.findIndex((m) => m.role === 'user' && !m.meta?.kind && m.content.length > 0 && m.content.every((p) => p.type === 'text'));
      if (i >= 0) inputs[i] = { ...inputs[i], meta: { ...inputs[i].meta, kind: 'prompt' } };
    }

    try {
      if (!this.started) {
        this.started = true;
        for (const p of cfg.plugins ?? []) await p.setup?.(this);
        this.emit({ ...this.base('session.start'), model: this.model, parent: cfg.parent ? { sessionId: cfg.parent.session.id, callId: cfg.parent.callId } : undefined } as AgentEvent);
        await this.runHooks('session.start', { input: inputs });
      }

      for (const msg of inputs) {
        if (msg.role === 'user') {
          const r = await this.runHooks('prompt.submit', { message: msg });
          if (r.decision === 'block') throw new StopSession(`prompt blocked: ${r.reason ?? ''}`, 'stopped');
          if (msg.meta?.kind === 'prompt' || msg.meta?.kind === 'steer') this.recordUserMessage(textOf(msg.content));
        }
        this.append(msg);
      }
      // Resuming a deferred/interrupted round: execute pending tool calls first.
      const lastIn = this.transcript[this.transcript.length - 1];
      const pendingCalls = lastIn?.role === 'assistant' ? toolCallsOf(lastIn.content) : [];
      if (pendingCalls.length) await this.executeToolRound(pendingCalls, false);
      else if (this.pending.length) {
        const parts: ContentPart[] = [];
        this.flushPendingInto(parts);
        this.append({ role: 'user', content: parts, meta: { kind: 'reminder' } });
      }

      while (true) {
        this.throwIfAborted();
        if (this.stopRequest) {
          status = this.stopRequest.status;
          reason = this.stopRequest.reason;
          break;
        }
        if (this.turn - firstTurn >= maxTurns) {
          status = 'max_turns';
          reason = `reached maxTurns=${maxTurns}`;
          break;
        }
        this.turn++;
        this.emit({ ...this.base('turn.start'), turn: this.turn } as AgentEvent);
        await this.runHooks('turn.start', { turn: this.turn });

        // Epoch transitions happen before pending context is flushed, so verifier feedback / steers /
        // reminders queued for this turn land in the new epoch instead of being summarized away.
        await this.maybeTransition();
        // Below the strategy's own thresholds there may still be too little room left for a reply
        // (small local windows, long thinking): start a new epoch rather than send a starved request.
        if (cfg.context) {
          const budget = this.outputBudget();
          if (budget && budget.room < budget.minRoom) await this.maybeTransition('output_room');
        }

        // Pending context (steers, hook context) lands before the request.
        if (this.pending.length) {
          const parts: ContentPart[] = [];
          const kind = this.flushPendingInto(parts);
          this.append({ role: 'user', content: parts, meta: { kind } });
        }

        const response = await this.callModel();
        finalText = continued + textOf(response.content);
        continued = '';

        // Unrecognized / empty model states never silently loop (see Mastra #21897, ADK #5054).
        // An unrecognized stop reason with content is treated as end-of-turn (so it goes through stop hooks, never auto-continues).
        // An overflowed request may come back empty; that is a transition, not an empty response.
        const empty = response.content.length === 0 && response.stopReason !== 'pause_turn' && response.stopReason !== 'context_overflow';
        if (response.stopReason === 'other') await this.runHooks('degraded', { kind: 'model-state', detail: `unrecognized stopReason, empty=${empty}` });
        if (empty) {
          this.emptyResponses++;
          if (this.emptyResponses >= (cfg.maxEmptyResponses ?? 2)) {
            status = 'error';
            reason = `model returned ${this.emptyResponses} consecutive empty responses (stopReason=${response.stopReason})`;
            break;
          }
          this.pending.push({ text: 'Your last response was empty. Continue the task.', kind: 'nudge', source: 'loop' });
          continue;
        }
        this.emptyResponses = 0;

        if (response.content.length) this.append({ role: 'assistant', content: response.content, meta: { kind: 'assistant' } });
        const calls = toolCallsOf(response.content);

        // Calls from an overflowed response may be incomplete, and a stop requested while the model was
        // talking (e.g. by a model.response hook) wins over its calls.
        if (response.stopReason === 'context_overflow') {
          if (calls.length) this.answerUnexecuted(calls, 'the request overflowed the context window');
          await this.maybeTransition('context_overflow');
          continue;
        }
        if (calls.length && this.stopRequest) {
          this.answerUnexecuted(calls, 'the session is stopping');
          continue;
        }

        if (response.stopReason === 'pause_turn') continue;
        if (response.stopReason === 'refusal') {
          status = 'refused';
          reason = 'model refused';
          break;
        }
        if (calls.length) {
          const truncated = response.stopReason === 'max_tokens';
          await this.executeToolRound(calls, truncated);
          await this.runHooks('turn.end', { turn: this.turn, toolCalls: calls.length });
          continue;
        }

        await this.runHooks('turn.end', { turn: this.turn, toolCalls: 0 });

        if (response.stopReason === 'max_tokens') {
          if (this.continuations < (cfg.maxContinuations ?? 3)) {
            this.continuations++;
            continued = finalText;
            // A response that spent the whole output budget reasoning has nothing visible to continue, and
            // OpenAI-compatible endpoints do not replay reasoning, so "continue where you left off" is
            // meaningless to the model and tends to restart the same long deliberation.
            const text = finalText.trim()
              ? 'Your previous response was cut off by the output limit. Continue exactly where you left off.'
              : 'Your previous response used the whole output limit on reasoning and produced no answer or tool call; that reasoning may not be visible to you now. Act on what you know: make the next tool call or write the answer, and keep any further reasoning short.';
            this.pending.push({ text, kind: 'nudge', source: 'loop' });
            continue;
          }
        }

        // Steers queued while the model was talking take precedence over stopping.
        // Plain reminders (e.g. budget warnings attached to the final response) must not force another model call.
        if (this.pending.some((p) => p.kind !== 'reminder')) continue;
        this.pending = this.pending.filter((p) => p.kind !== 'reminder');
        if (this.stopRequest) continue;

        // Structured output enforcement.
        if (cfg.outputSchema) {
          const check = this.checkStructured(finalText);
          if (check.ok) output = check.value;
          else if (++this.schemaAttempts <= 5) {
            this.pending.push({ text: check.feedback, kind: 'feedback', source: 'output-schema' });
            continue;
          } else {
            status = 'error';
            reason = `final output did not match outputSchema after ${this.schemaAttempts} attempts`;
            break;
          }
        }

        this.stopAttempts++;
        const stop = await this.runHooks('stop', { finalText, response, stopAttempts: this.stopAttempts });
        if (stop.decision === 'block' && !this.stopRequest) {
          this.pending.push({ text: stop.reason ?? 'You are not done yet. Continue working.', kind: 'feedback', source: 'stop-gate' });
          continue;
        }
        if (this.stopRequest) continue;
        status = 'completed';
        break;
      }
    } catch (e) {
      if (e instanceof StopSession || (this.signal.aborted && this.signal.reason instanceof StopSession)) {
        const s = e instanceof StopSession ? e : (this.signal.reason as StopSession);
        status = s.status;
        reason = s.message;
      } else {
        status = 'error';
        error = { message: (e as Error)?.message ?? String(e), stack: (e as Error)?.stack };
        reason = error.message;
        this.emit({ ...this.base('log'), level: 'error', message: error.message, data: error.stack } as AgentEvent);
        await this.runHooks('error', { error: e, where: 'loop' }).catch(() => {});
      }
    }

    const result: RunResult = {
      status,
      finalText,
      output,
      reason,
      turns: this.turn,
      epochs: this.epoch + 1,
      usage: { ...this.usage },
      durationMs: Date.now() - this.startedAt,
      error,
      sessionId: this.id,
    };
    await this.runHooks('session.end', { result }).catch(() => {});
    this.emit({ ...this.base('session.end'), result } as AgentEvent);
    return result;
  }

  private throwIfAborted(): void {
    if (this.signal.aborted) {
      const r = this.signal.reason;
      throw r instanceof StopSession ? r : new StopSession(String(r ?? 'aborted'), 'aborted');
    }
  }

  private checkStructured(text: string): { ok: true; value: unknown } | { ok: false; feedback: string } {
    const schema = this.config.outputSchema!;
    let value: unknown;
    try {
      value = extractJson(text);
    } catch {
      return { ok: false, feedback: `Your final answer must be a JSON value matching this schema (no prose):\n${JSON.stringify(schema)}` };
    }
    const issues = validate(schema, value, 'output');
    if (issues.length) return { ok: false, feedback: `Your final JSON did not match the required schema:\n${formatIssues(issues)}\nReturn corrected JSON only.` };
    return { ok: true, value };
  }

  // ----- Context / epochs -----------------------------------------------------

  estimatedTokens(): number {
    const appended = this.transcript.slice(this.messagesAtLastRequest);
    const sysTokens = this.tokensAtLastRequest ? 0 : estimateMessageTokens([{ role: 'user', content: this.systemBlocks.map((b) => ({ type: 'text' as const, text: b.text })) }]) + JSON.stringify(this.toolSpecs).length / 3.5;
    const base = this.tokensAtLastRequest || sysTokens;
    return Math.ceil(base + estimateMessageTokens(this.tokensAtLastRequest ? appended : this.transcript));
  }

  contextWindow(): number {
    const caps = this.provider.capabilities?.(this.model);
    if (!caps && !this.warnedUnknownModel.has(this.model)) {
      this.warnedUnknownModel.add(this.model);
      this.log('warn', `no capability info for model ${this.model}; assuming 200k context window`);
      this.emit({ ...this.base('custom'), name: 'degraded', data: { kind: 'unknown-model', model: this.model } } as AgentEvent);
    }
    return caps?.contextWindow ?? 200_000;
  }

  /**
   * Output tokens left in the context window for the next reply. Servers that don't enforce the
   * window themselves (Ollama, llama.cpp) shift context mid-reply and keep generating, so a
   * request whose prompt nearly fills the window can run until a timeout kills it.
   */
  outputBudget(): { room: number; minRoom: number } | undefined {
    const caps = this.provider.capabilities?.(this.model);
    if (!caps) return undefined;
    return { room: outputRoom(caps.contextWindow, this.estimatedTokens()), minRoom: Math.min(8192, Math.floor(caps.contextWindow / 4)) };
  }

  private async maybeTransition(force?: string): Promise<void> {
    // (force: a reason string that makes the strategy transition regardless of thresholds)
    if (!force && this.resetRequest) {
      force = this.resetRequest;
      this.resetRequest = null;
      if (!this.config.context) {
        this.log('warn', `context reset requested (${force}) but no context strategy configured; ignoring`);
        return;
      }
    }
    const strategy = this.config.context;
    if (!strategy) {
      if (force) throw new Error('context overflow and no context strategy configured');
      return;
    }
    const tokens = this.estimatedTokens();
    let transition: EpochTransition | null = await strategy.maybeTransition(
      { epoch: this.epoch, messages: this.transcript, estimatedTokens: tokens, contextWindow: this.contextWindow(), force },
      this,
    );
    if (!transition && force) {
      if (force === 'context_overflow') throw new Error(`context overflow and strategy ${strategy.name} declined to transition`);
      this.log('warn', `context strategy ${strategy.name} declined requested reset (${force})`);
    }
    if (!transition) return;
    const before = await this.runHooks('compact.before', { reason: transition.reason, tokens });
    // Hooks may veto a discretionary transition (Claude Code PreCompact block); overflow can't be vetoed.
    if (before.decision === 'block' && force !== 'context_overflow') {
      this.log('info', `context transition vetoed by hook: ${before.reason ?? ''}`);
      return;
    }
    // A strategy (e.g. a summarizer call) may have been interrupted by an abort.
    this.throwIfAborted();
    this.startEpoch(transition);
    const after = this.estimatedTokens();
    await this.runHooks('compact.after', { reason: transition.reason, tokensBefore: tokens, tokensAfter: after, epoch: this.epoch });
    this.emit({ ...this.base('compact'), epoch: this.epoch, tokensBefore: tokens, tokensAfter: after, reason: transition.reason } as AgentEvent);
  }

  /** Start a fresh append-only epoch seeded with the given messages. */
  startEpoch(transition: EpochTransition): void {
    this.epoch++;
    this.transcript = [];
    this.tokensAtLastRequest = 0;
    this.messagesAtLastRequest = 0;
    this.freezePrefix();
    for (const m of transition.seed) this.append(m);
    if (this.pending.length) {
      const parts: ContentPart[] = [];
      const kind = this.flushPendingInto(parts);
      this.append({ role: 'user', content: parts, meta: { kind: kind ?? 'reminder' } });
    }
  }

  // ----- Model call -----------------------------------------------------

  /** Build the provider request for the current epoch. Exposed for forks (summarizers, judges) that want to reuse the cached prefix. */
  buildRequest(): ModelRequest {
    const cfg = this.config;
    return {
      model: this.model,
      system: this.systemBlocks,
      messages: [...this.transcript],
      tools: this.toolSpecs,
      maxTokens: cfg.maxTokens,
      toolChoice: cfg.toolChoice,
      reasoning: cfg.reasoning,
      temperature: cfg.temperature,
      outputSchema: undefined,
      providerOptions: cfg.providerOptions,
      signal: this.signal,
    };
  }

  /** Side-channel model call routed through middleware + hooks, accounted to this session. */
  async generate(
    req: Omit<ModelRequest, 'model'> & { model?: string },
    opts: { purpose?: string; provider?: ModelProvider } = {},
  ): Promise<ModelResponse> {
    const provider = opts.provider ?? this.provider;
    let request: ModelRequest = { ...req, model: req.model ?? this.model, signal: req.signal ?? this.signal };
    // Side calls (summaries, judges) that reuse the transcript need the same output fitting as the main call.
    const caps = provider.capabilities?.(request.model);
    if (caps) {
      const prompt = estimateMessageTokens(request.messages) + Math.ceil(JSON.stringify(request.system).length / 3.5 + JSON.stringify(request.tools).length / 3.5);
      request = fitOutput(request, caps, prompt);
    }
    const pre = await this.runHooks('model.request', { request, purpose: opts.purpose ?? 'side' });
    request = pre.payload.request;
    const chain = this.middleware.reduceRight<(r: ModelRequest) => Promise<ModelResponse>>(
      (next, mw) => (r) => mw(r, next),
      (r) => provider.generate(r),
    );
    const started = Date.now();
    let response = await chain(request);
    const costUsd = costOf(response.model || request.model, response.usage, { ...DEFAULT_PRICING, ...(this.config.pricing ?? {}) });
    addUsage(this.usage, response.usage, costUsd);
    const post = await this.runHooks('model.response', { request, response, costUsd, latencyMs: Date.now() - started, purpose: opts.purpose ?? 'side' });
    response = post.payload.response;
    this.emit({ ...this.base('custom'), name: 'side-call', data: { purpose: opts.purpose ?? 'side', model: response.model, usage: response.usage, costUsd } } as AgentEvent);
    return response;
  }

  private async callModel(): Promise<ModelResponse> {
    this.throwIfAborted();
    const cfg = this.config;
    let request = this.buildRequest();
    const caps = this.provider.capabilities?.(this.model);
    if (caps) request = fitOutput(request, caps, this.estimatedTokens());
    const mode = cfg.transcriptValidation ?? 'repair';
    if (mode !== 'off') {
      const problems = validateTranscript(request.messages);
      if (problems.length) {
        if (mode === 'strict') throw new Error(`transcript invariant violation: ${problems.join('; ')}`);
        request = { ...request, messages: repairTranscript(request.messages) };
        await this.runHooks('degraded', { kind: 'transcript-repaired', detail: problems.join('; ') });
      }
    }
    const pre = await this.runHooks('model.request', { request });
    request = pre.payload.request;
    if (this.stopRequest) throw new StopSession(this.stopRequest.reason, this.stopRequest.status);

    const chain = this.middleware.reduceRight<(r: ModelRequest) => Promise<ModelResponse>>(
      (next, mw) => (r) => mw(r, next, { onEvent }),
      (r) => this.provider.generate(r, { onEvent }),
    );
    const self = this;
    function onEvent(delta: import('./types.ts').ModelStreamEvent) {
      // Deltas bypass model.response hooks (e.g. secret redaction); harnesses that redact can turn them off.
      if (cfg.streamDeltas === false) return;
      self.emit({ ...self.base('model.delta'), delta } as AgentEvent);
    }

    const started = Date.now();
    let response: ModelResponse;
    try {
      response = await chain(request);
    } catch (e) {
      this.throwIfAborted();
      await this.runHooks('model.error', { request, error: e, attempt: 1 });
      throw e;
    }
    const latencyMs = Date.now() - started;
    const costUsd = costOf(response.model || request.model, response.usage, { ...DEFAULT_PRICING, ...(cfg.pricing ?? {}) });
    addUsage(this.usage, response.usage, costUsd);
    const reportedInput = response.usage.inputTokens + (response.usage.cacheReadTokens ?? 0) + (response.usage.cacheWriteTokens ?? 0);
    // Providers that don't report usage (some OpenAI-compatible servers) fall back to an estimate.
    const inputTokens = reportedInput > 0 ? reportedInput : estimateMessageTokens(request.messages) + Math.ceil(JSON.stringify(request.system).length / 3.5 + JSON.stringify(request.tools).length / 3.5);
    const outputTokens = Math.max(response.usage.outputTokens, estimateMessageTokens([{ role: 'assistant', content: response.content }]));
    this.tokensAtLastRequest = inputTokens + outputTokens;
    // +1: the assistant message about to be appended (the loop drops empty responses).
    this.messagesAtLastRequest = this.transcript.length + (response.content.length ? 1 : 0);

    const post = await this.runHooks('model.response', { request, response, costUsd, latencyMs });
    response = post.payload.response;
    this.emit({
      ...this.base('model.response'),
      turn: this.turn,
      model: response.model,
      usage: response.usage,
      costUsd,
      latencyMs,
      stopReason: response.stopReason,
      provider: this.provider.name,
      responseId: response.id,
      text: textOf(response.content),
    } as AgentEvent);
    return response;
  }

  // ----- Tools -----------------------------------------------------

  private async executeToolRound(calls: ToolCallPart[], truncatedOutput: boolean): Promise<void> {
    const cfg = this.config;
    const results: ToolResultPart[] = new Array(calls.length);

    type Prepared = { index: number; info: ToolCallInfo; tool?: Tool; immediate?: ToolResult; denied?: boolean };
    const prepared: Prepared[] = [];

    for (let i = 0; i < calls.length; i++) {
      const c = calls[i];
      const tool = this.tools.get(c.name);
      const info: ToolCallInfo = { id: c.id, name: c.name, input: c.input, tool };
      if (truncatedOutput) {
        prepared.push({ index: i, info, immediate: { content: 'Tool call was not executed: your response hit the output token limit so the arguments may be incomplete. Retry with a smaller call.', isError: true, meta: { errorKind: 'truncated_output' } } });
        continue;
      }
      if (!tool) {
        prepared.push({ index: i, info, immediate: { content: `Unknown tool "${c.name}". Available tools: ${[...this.tools.keys()].join(', ')}`, isError: true, meta: { errorKind: 'unknown_tool' } } });
        continue;
      }
      const maxBytes = cfg.toolExecution?.maxInputBytes ?? 256_000;
      const inputBytes = JSON.stringify(c.input ?? null).length;
      if (inputBytes > maxBytes) {
        prepared.push({ index: i, info, immediate: { content: `Tool input for ${c.name} is ${inputBytes} bytes, above the ${maxBytes}-byte limit. Split the work into smaller calls (e.g. write large files in parts or use edit).`, isError: true, meta: { errorKind: 'input_too_large' } } });
        continue;
      }
      const input = applyDefaults(tool.inputSchema, c.input);
      const issues = validate(tool.inputSchema, input);
      if (issues.length) {
        prepared.push({ index: i, info, immediate: { content: `Invalid input for ${c.name}:\n${formatIssues(issues)}`, isError: true, meta: { errorKind: 'invalid_input' } } });
        continue;
      }
      info.input = input;

      const pre = await this.runHooks('tool.call', { call: info });
      const finalInfo = pre.payload.call;
      // A hook rewrote the input: it must still satisfy the tool's schema, and policy hooks re-check
      // the rewritten input once (mutations are neither a validation nor a policy bypass).
      if (finalInfo.input !== info.input) {
        const rewriteIssues = validate(tool.inputSchema, finalInfo.input);
        if (rewriteIssues.length) {
          prepared.push({ index: i, info: finalInfo, tool, immediate: { content: `A harness hook rewrote the input for ${c.name} into an invalid shape:\n${formatIssues(rewriteIssues)}`, isError: true, meta: { errorKind: 'invalid_input' } } });
          continue;
        }
        const recheck = await this.hooks.run('tool.call', { call: finalInfo }, this, { tiers: ['policy'] });
        const order = ['allow', 'ask', 'defer', 'deny'];
        if (recheck.decision && order.indexOf(recheck.decision) > order.indexOf(pre.decision ?? '')) {
          pre.decision = recheck.decision;
          pre.reason = recheck.reason ?? pre.reason;
          pre.fired.push(...recheck.fired);
        }
      }
      if (pre.decision === 'deny') {
        const deniedBy = [...pre.fired].reverse().find((f) => f.outcome.decision === 'deny')?.hook;
        prepared.push({ index: i, info: finalInfo, tool, denied: true, immediate: { content: `Permission denied for ${c.name}: ${pre.reason ?? 'blocked by policy'}`, isError: true, meta: { errorKind: 'denied', deniedBy } } });
        continue;
      }
      if (pre.decision === 'defer') {
        // Pause between tool selection and execution; the transcript ends with the pending
        // assistant tool calls so the run can be resumed after out-of-band approval.
        throw new StopSession(`deferred ${c.name}: ${pre.reason ?? 'awaiting approval'}`, 'deferred');
      }
      if (pre.decision === 'ask') {
        const verdict = await this.resolvePermission(finalInfo, pre.reason ?? 'policy requires approval');
        if (verdict.decision === 'deny') {
          prepared.push({ index: i, info: finalInfo, tool, denied: true, immediate: { content: `Permission denied for ${c.name}: ${verdict.reason ?? 'not approved'}`, isError: true, meta: { errorKind: 'denied', deniedBy: 'permission-resolver' } } });
          continue;
        }
      }
      prepared.push({ index: i, info: finalInfo, tool });
    }

    // Partition into runs: consecutive parallel-safe calls execute concurrently.
    const parallel = cfg.toolExecution?.parallel ?? true;
    const maxConc = cfg.toolExecution?.maxConcurrency ?? 8;
    let i = 0;
    while (i < prepared.length) {
      const p = prepared[i];
      const safe = parallel && !p.immediate && isParallelSafe(p.tool, p.info.input);
      if (!safe) {
        results[p.index] = await this.finishCall(p.info, p.tool, p.immediate, p.denied);
        i++;
        continue;
      }
      const batch: Prepared[] = [];
      while (i < prepared.length && !prepared[i].immediate && isParallelSafe(prepared[i].tool, prepared[i].info.input)) batch.push(prepared[i++]);
      for (let b = 0; b < batch.length; b += maxConc) {
        const slice = batch.slice(b, b + maxConc);
        const out = await Promise.all(slice.map((q) => this.finishCall(q.info, q.tool, undefined, false)));
        slice.forEach((q, k) => (results[q.index] = out[k]));
      }
    }

    const parts: ContentPart[] = [...results];
    const kind = this.flushPendingInto(parts);
    this.append({ role: 'user', content: parts, meta: { kind: 'tool_results', ...(kind ? { contextKind: kind } : {}), ...(this.roundUntrusted ? { untrusted: true } : {}) } });
    this.roundUntrusted = false;
  }

  private async resolvePermission(info: ToolCallInfo, reason: string): Promise<{ decision: 'allow' | 'deny'; reason?: string }> {
    const r = await this.runHooks('permission.request', { call: info, reason });
    if (r.decision === 'allow' || r.decision === 'deny') return { decision: r.decision, reason: r.reason };
    if (this.config.permissions) return this.config.permissions(info, reason, this);
    return { decision: 'deny', reason: `${reason} (no permission resolver configured; running headless)` };
  }

  private async finishCall(info: ToolCallInfo, tool: Tool | undefined, immediate: ToolResult | undefined, denied: boolean | undefined): Promise<ToolResultPart> {
    const started = Date.now();
    this.emit({ ...this.base('tool.start'), call: { id: info.id, name: info.name, input: info.input } } as AgentEvent);
    let result: ToolResult;
    if (immediate) {
      result = immediate;
    } else {
      result = await this.invoke(tool!, info);
      this.usage.toolCalls++;
    }
    const durationMs = Date.now() - started;

    if (!immediate) {
      result = await this.limitResult(info, result);
      const post = await this.runHooks('tool.result', { call: info, result, durationMs });
      result = post.payload.result;
      if (post.decision === 'block') {
        result = { ...result, isError: true, content: `${resultText(result)}\n\n[harness] ${post.reason ?? 'result blocked by policy'}` };
      }
    }

    const errorKind = (result.meta?.errorKind as string | undefined) ?? (result.isError ? 'execution' : undefined);
    this.emit({ ...this.base('tool.end'), call: { id: info.id, name: info.name, input: info.input }, result, durationMs, denied, errorKind, deniedBy: result.meta?.deniedBy } as AgentEvent);
    if (result.untrusted || (!immediate && tool?.annotations?.untrustedOutput)) this.roundUntrusted = true;
    return { type: 'tool_result', callId: info.id, content: result.content, ...(result.isError ? { isError: true } : {}) };
  }

  private async invoke(tool: Tool, info: ToolCallInfo): Promise<ToolResult> {
    const timeoutMs = tool.timeoutMs ?? this.config.toolExecution?.defaultTimeoutMs ?? 10 * 60_000;
    const ac = new AbortController();
    const onAbort = () => ac.abort(this.signal.reason);
    this.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => ac.abort(new Error(`tool ${tool.name} timed out after ${timeoutMs}ms`)), timeoutMs);
    try {
      const out = await Promise.race([
        tool.execute(info.input, { callId: info.id, env: this.config.env, signal: ac.signal, session: this }),
        new Promise<never>((_, reject) => ac.signal.addEventListener('abort', () => reject(ac.signal.reason), { once: true })),
      ]);
      return normalizeToolResult(out);
    } catch (e) {
      this.throwIfAborted();
      await this.runHooks('tool.error', { call: info, error: e });
      return { content: `Error: ${(e as Error)?.message ?? String(e)}`, isError: true };
    } finally {
      clearTimeout(timer);
      this.signal.removeEventListener('abort', onAbort);
    }
  }

  /** Truncate oversized results at insertion time (append-safe), spilling the full text to the environment when possible. */
  private async limitResult(info: ToolCallInfo, result: ToolResult): Promise<ToolResult> {
    const max = this.config.toolExecution?.maxResultChars ?? DEFAULT_MAX_RESULT_CHARS;
    if (typeof result.content !== 'string' || result.content.length <= max) return result;
    let spillPath: string | undefined;
    try {
      spillPath = `.harness/spill/${info.id}.txt`;
      await this.config.env.writeFile(spillPath, result.content);
    } catch {
      spillPath = undefined;
    }
    await this.runHooks('degraded', { kind: 'tool-result-truncated', detail: `${info.name} result ${result.content.length} chars > ${max}${spillPath ? ` (spilled to ${spillPath})` : ''}` });
    const note = spillPath ? `truncated; full output saved to ${spillPath} (use read/grep tools to inspect)` : 'truncated';
    const { text } = truncateMiddle(result.content, max, note);
    return { ...result, content: text, meta: { ...result.meta, truncated: true, spillPath } };
  }
}

/**
 * Transcript invariants (the #1 bug class across agent frameworks):
 *  - first message is from the user
 *  - every tool_call in an assistant message is answered by a tool_result in the next message
 *  - every tool_result answers a tool_call from the immediately preceding assistant message
 *  - no empty messages
 */
export function validateTranscript(messages: readonly Message[]): string[] {
  const problems: string[] = [];
  const conv = messages.filter((m) => m.role !== 'system');
  if (conv.length && conv[0].role !== 'user') problems.push('first message is not from the user');
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (!m.content.length) problems.push(`message ${i} is empty`);
    if (m.role === 'assistant') {
      const ids = toolCallsOf(m.content).map((c) => c.id);
      if (!ids.length) continue;
      const next = messages[i + 1];
      if (!next) continue; // trailing pending calls are allowed (the loop is about to execute them)
      const answered = new Set(next.content.filter((p): p is ToolResultPart => p.type === 'tool_result').map((p) => p.callId));
      for (const id of ids) if (!answered.has(id)) problems.push(`tool_call ${id} (message ${i}) has no tool_result in the next message`);
    }
    if (m.role === 'user') {
      const results = m.content.filter((p): p is ToolResultPart => p.type === 'tool_result');
      if (!results.length) continue;
      const prev = messages[i - 1];
      const calls = new Set(prev?.role === 'assistant' ? toolCallsOf(prev.content).map((c) => c.id) : []);
      for (const r of results) if (!calls.has(r.callId)) problems.push(`tool_result ${r.callId} (message ${i}) does not answer a tool_call in the previous message`);
    }
  }
  return problems;
}

/** Conservative repair: drop orphan tool_results, add error results for unanswered calls, drop empty messages. */
export function repairTranscript(messages: readonly Message[]): Message[] {
  const out: Message[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role === 'user') {
      const prev = out[out.length - 1];
      const calls = new Set(prev?.role === 'assistant' ? toolCallsOf(prev.content).map((c) => c.id) : []);
      const content = m.content.filter((p) => p.type !== 'tool_result' || calls.has(p.callId));
      if (content.length) out.push({ ...m, content });
    } else if (m.content.length) out.push(m);
    const last = out[out.length - 1];
    if (last?.role === 'assistant' && i + 1 < messages.length) {
      const ids = toolCallsOf(last.content).map((c) => c.id);
      if (!ids.length) continue;
      const next = messages[i + 1];
      const answered = new Set(next.content.filter((p): p is ToolResultPart => p.type === 'tool_result').map((p) => p.callId));
      const missing = ids.filter((id) => !answered.has(id));
      if (missing.length) {
        const fill: ToolResultPart[] = missing.map((id) => ({ type: 'tool_result', callId: id, content: '[no result recorded for this call]', isError: true }));
        if (next.role === 'user') messages = [...messages.slice(0, i + 1), { ...next, content: [...fill, ...next.content] }, ...messages.slice(i + 2)];
        else out.push({ role: 'user', content: fill, meta: { kind: 'tool_results', source: 'repair' } });
      }
    }
  }
  if (out.length && out[0].role !== 'user') out.unshift({ role: 'user', content: [{ type: 'text', text: '(conversation resumed)' }], meta: { kind: 'reminder', source: 'repair' } });
  return out;
}

function isParallelSafe(tool: Tool | undefined, input?: unknown): boolean {
  if (!tool) return false;
  if (tool.isParallelSafe) return tool.isParallelSafe(input);
  return tool.annotations?.parallelSafe ?? tool.annotations?.readOnly ?? false;
}

function renderContext(p: PendingContext): string {
  switch (p.kind) {
    case 'steer':
      return p.text;
    case 'feedback':
      return `<harness-feedback source="${p.source ?? 'harness'}">\n${p.text}\n</harness-feedback>`;
    case 'nudge':
      return `<harness-nudge>\n${p.text}\n</harness-nudge>`;
    default:
      return `<system-reminder>\n${p.text}\n</system-reminder>`;
  }
}

// ----- Convenience API -----------------------------------------------------

export interface RunHandle {
  session: Session;
  result: Promise<RunResult>;
  events: AsyncIterable<AgentEvent>;
}

/** Start an agent run. Consume `events` for streaming UIs; await `result` for the outcome. */
export function startAgent(config: AgentConfig, input: string | Message[]): RunHandle {
  const session = new Session(config);
  const queue: AgentEvent[] = [];
  let wake: (() => void) | null = null;
  let done = false;
  session.subscribe((e) => {
    queue.push(e);
    wake?.();
  });
  const result = session.run(input).finally(() => {
    done = true;
    wake?.();
  });
  const events: AsyncIterable<AgentEvent> = {
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (queue.length) {
          yield queue.shift()!;
          continue;
        }
        if (done) return;
        await new Promise<void>((r) => (wake = r));
        wake = null;
      }
    },
  };
  return { session, result, events };
}

export async function runAgent(config: AgentConfig, input: string | Message[]): Promise<RunResult> {
  return new Session(config).run(input);
}

/**
 * Tokens left for a reply after the prompt, less a 5% margin: only the part of the prompt
 * appended since the last response is estimated (chars/3.5), and code tokenizes denser
 * than that, so a large fresh tool result can be undercounted by ~15%.
 */
function outputRoom(window: number, promptTokens: number): number {
  return window - promptTokens - Math.ceil(window * 0.05);
}

/**
 * Lower the request's max output tokens to what still fits in the window. It only ever lowers:
 * the comparison point is what the request would ask for anyway (its own maxTokens, or 32k,
 * the Anthropic provider default), so requests to large-window models are unchanged.
 */
export function fitOutput(request: ModelRequest, caps: ModelCapabilities, promptTokens: number): ModelRequest {
  const room = outputRoom(caps.contextWindow, promptTokens);
  const wanted = request.maxTokens ?? Math.min(caps.maxOutputTokens, 32_000);
  return room < wanted ? { ...request, maxTokens: Math.max(256, room) } : request;
}
