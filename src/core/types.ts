/**
 * Core contracts for harness-forge.
 *
 * Everything else in the toolkit (providers, tools, environments, hooks, context
 * strategies, autonomy controls, topologies) is written against these types.
 * They are intentionally provider-neutral and runtime-neutral.
 *
 * Design invariants (see docs/ARCHITECTURE.md):
 *  1. The transcript is APPEND-ONLY within an epoch. Compaction / context resets
 *     start a new epoch instead of editing history. This keeps prompt caches warm
 *     and satisfies "preserved thinking" checks on current Claude models.
 *  2. The system prompt and tool list are frozen for the life of an epoch.
 *     Dynamic context is appended (reminders), never spliced into the prefix.
 *  3. Every externally meaningful thing that happens is an event on the bus;
 *     hooks can observe, decide, or mutate at well-defined points.
 */

// ---------------------------------------------------------------------------
// JSON Schema (subset used for tool inputs / structured outputs)
// ---------------------------------------------------------------------------

export type JsonSchema = {
  type?: 'object' | 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'null' | Array<string>;
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  additionalProperties?: boolean | JsonSchema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  default?: unknown;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  [k: string]: unknown;
};

// ---------------------------------------------------------------------------
// Content & messages
// ---------------------------------------------------------------------------

export type TextPart = { type: 'text'; text: string };
export type ImagePart = { type: 'image'; mediaType: string; data: string /* base64 */ };
export type ThinkingPart = {
  type: 'thinking';
  text: string;
  /** Provider-specific signature / encrypted payload that must round-trip unchanged. */
  signature?: string;
  redacted?: boolean;
};
export type ToolCallPart = { type: 'tool_call'; id: string; name: string; input: unknown };
export type ToolResultPart = {
  type: 'tool_result';
  callId: string;
  content: string | Array<TextPart | ImagePart>;
  isError?: boolean;
};
/**
 * Provider-specific block that must be passed back verbatim (e.g. Anthropic
 * compaction blocks, server-tool results, OpenAI reasoning items).
 */
export type OpaquePart = { type: 'opaque'; provider: string; data: unknown };

export type ContentPart = TextPart | ImagePart | ThinkingPart | ToolCallPart | ToolResultPart | OpaquePart;

export type Role = 'user' | 'assistant' | 'system';

export type MessageKind =
  | 'prompt' // the task / user input
  | 'tool_results'
  | 'reminder' // harness-injected context (todo state, budget, etc.)
  | 'nudge' // autonomy layer pushing the agent to continue
  | 'feedback' // verifier / stop-gate feedback
  | 'steer' // externally queued message mid-run
  | 'summary' // compaction summary seeding a new epoch
  | 'handoff' // context-reset handoff notes
  | 'assistant';

export interface MessageMeta {
  kind?: MessageKind;
  /** Component that produced this message (e.g. "stop-gate:tests"). */
  source?: string;
  ts?: number;
  /** Content originated from untrusted input (web pages, emails, tool output from open-world tools). */
  untrusted?: boolean;
  [k: string]: unknown;
}

export interface Message {
  role: Role;
  content: ContentPart[];
  meta?: MessageMeta;
}

// ---------------------------------------------------------------------------
// Models / providers
// ---------------------------------------------------------------------------

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  /** Cost in USD as reported by the provider (e.g. OpenRouter's `usage.cost`). Preferred over the price table. */
  costUsd?: number;
}

export interface SystemBlock {
  text: string;
  /** Put a cache breakpoint after this block (providers that support it). */
  cache?: boolean;
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  strict?: boolean;
  deferLoading?: boolean;
  /** Provider-defined tool declarations keyed by provider name, e.g. { anthropic: { type: 'memory_20250818', name: 'memory' } }. */
  native?: Record<string, Record<string, unknown>>;
}

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface ModelRequest {
  model: string;
  system: SystemBlock[];
  messages: Message[];
  tools: ToolSpec[];
  maxTokens?: number;
  toolChoice?: 'auto' | 'none' | 'required' | { name: string };
  reasoning?: { effort?: Effort; display?: 'summarized' | 'omitted' | 'updates'; enabled?: boolean };
  temperature?: number;
  stopSequences?: string[];
  /** JSON schema for a structured final answer (providers that support it). */
  outputSchema?: JsonSchema;
  /** Free-form passthrough to the concrete provider (betas, context_management, etc.). */
  providerOptions?: Record<string, unknown>;
  signal?: AbortSignal;
}

export type StopReason =
  | 'end_turn'
  | 'tool_use'
  | 'max_tokens'
  | 'stop_sequence'
  | 'refusal'
  | 'pause_turn'
  | 'context_overflow'
  | 'other';

export interface ModelResponse {
  id?: string;
  model: string;
  content: ContentPart[];
  stopReason: StopReason;
  usage: Usage;
  raw?: unknown;
}

export type ModelStreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'tool_call_start'; id: string; name: string };

export interface ModelCapabilities {
  contextWindow: number;
  maxOutputTokens: number;
  parallelToolCalls?: boolean;
  midConversationSystem?: boolean;
  promptCaching?: boolean;
  reasoning?: boolean;
  vision?: boolean;
}

export interface GenerateOptions {
  onEvent?: (e: ModelStreamEvent) => void;
}

export interface ModelProvider {
  readonly name: string;
  generate(req: ModelRequest, opts?: GenerateOptions): Promise<ModelResponse>;
  countTokens?(req: ModelRequest): Promise<number>;
  capabilities?(model: string): ModelCapabilities;
}

/** Wraps a provider call: retries, fallbacks, rate limiting, caching, recording. */
export type ModelMiddleware = (
  req: ModelRequest,
  next: (req: ModelRequest) => Promise<ModelResponse>,
  opts?: GenerateOptions,
) => Promise<ModelResponse>;

// ---------------------------------------------------------------------------
// Environments
// ---------------------------------------------------------------------------

export interface ExecOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  stdin?: string;
  signal?: AbortSignal;
  maxOutputBytes?: number;
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  truncated?: boolean;
  durationMs: number;
  /** Operations blocked by the sandbox policy during this command (when the environment can detect them). */
  sandboxDenials?: Array<{ kind: 'fs-read' | 'fs-write' | 'network' | 'process' | 'other'; target?: string; detail?: string }>;
}

export interface DirEntry {
  name: string;
  isDir: boolean;
}

export interface FileStat {
  size: number;
  mtimeMs: number;
  isDir: boolean;
}

/**
 * Where tools act. Local process, OS sandbox, container, git worktree, remote
 * microVM, or an in-memory fake for tests — all look the same to tools.
 */
export interface Environment {
  readonly id: string;
  readonly kind: string;
  /** Absolute workspace root. Relative paths resolve against it. */
  readonly cwd: string;
  exec(command: string, opts?: ExecOptions): Promise<ExecResult>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  deleteFile?(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  stat(path: string): Promise<FileStat | null>;
  listDir(path: string): Promise<DirEntry[]>;
  /** Resolve a (possibly relative) path to an absolute path inside the environment. */
  resolve(path: string): string;
  /** Capture restorable state; returns an opaque snapshot id. */
  snapshot?(label?: string): Promise<string>;
  restore?(snapshotId: string): Promise<void>;
  /** Create an isolated copy (e.g. new worktree / forked VM). */
  fork?(label?: string): Promise<Environment>;
  dispose(): Promise<void>;
  /** Human-readable description for prompts ("macOS seatbelt sandbox, network: off"). */
  describe?(): string;
  /** What this environment can do / enforce (for capability-based selection). */
  readonly capabilities?: EnvironmentCapabilities;
  /** Switch network policy at runtime (e.g. open during setup, closed for the agent phase). */
  setNetworkPolicy?(policy: { mode: 'none' } | { mode: 'all' } | { mode: 'allowlist'; allow: string[]; deny?: string[] }): Promise<void>;
}

export interface EnvironmentCapabilities {
  isolation: 'none' | 'process-policy' | 'namespace' | 'container' | 'microvm' | 'remote';
  snapshot?: boolean;
  fork?: 'none' | 'via-snapshot' | 'live-cow' | 'worktree';
  network?: { disable: boolean; allowlist: 'none' | 'proxy' | 'advisory' };
  writePolicy?: boolean;
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export interface ToolAnnotations {
  /** Never mutates anything. Safe to run in parallel and to auto-approve. */
  readOnly?: boolean;
  /** May destroy data / have irreversible external effects. */
  destructive?: boolean;
  idempotent?: boolean;
  /** Touches the open world (network, external services). */
  openWorld?: boolean;
  /** Output may contain attacker-controlled text (web pages, emails, issues). */
  untrustedOutput?: boolean;
  /** Can move data out of the trust boundary (http POST, send email, git push). */
  exfiltration?: boolean;
  /** Can run concurrently with other parallel-safe calls. Defaults to readOnly. */
  parallelSafe?: boolean;
  /**
   * Replay semantics for crash recovery / resume:
   *  none (pure read), idempotent (safe to re-run), at-least-once (re-run may duplicate),
   *  requires-compensation (never auto re-run; needs manual/compensating action).
   */
  effect?: 'none' | 'idempotent' | 'at-least-once' | 'requires-compensation';
  /** Tool may be legitimately called repeatedly with identical input (polling); exempt from repeat detection. */
  repeatable?: boolean;
}

export interface ToolResult {
  content: string | Array<TextPart | ImagePart>;
  isError?: boolean;
  /** Structured side-channel data for hooks/telemetry (not sent to the model). */
  meta?: Record<string, unknown>;
  untrusted?: boolean;
}

export interface ToolContext {
  callId: string;
  env: Environment;
  signal: AbortSignal;
  session: SessionHandle;
}

export interface Tool<I = any> {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  annotations?: ToolAnnotations;
  strict?: boolean;
  /** Per-call timeout override. */
  timeoutMs?: number;
  /**
   * Provider-defined declaration used instead of the JSON schema when the provider supports it
   * (e.g. { anthropic: { type: 'memory_20250818', name: 'memory' } }). The harness still executes the tool.
   */
  native?: Record<string, Record<string, unknown>>;
  execute(input: I, ctx: ToolContext): Promise<ToolResult | string>;
  /** Per-call parallel safety (overrides annotations), e.g. a delegation tool whose chosen subagent is read-only. */
  isParallelSafe?(input: I): boolean;
}

// ---------------------------------------------------------------------------
// Session handle (what tools & hooks can see of the running agent)
// ---------------------------------------------------------------------------

export interface SessionHandle {
  readonly id: string;
  readonly agentName: string;
  /** Path of agent names from the root, e.g. ["orchestrator", "researcher#2"]. */
  readonly agentPath: string[];
  readonly depth: number;
  /** Mutable scratch state shared by tools/hooks of this session. */
  readonly state: Map<string, unknown>;
  readonly usage: UsageTotals;
  /** Abort signal for this session (children should link to it). */
  readonly signal: AbortSignal;
  /** Active provider (reflects setModel overrides). */
  readonly provider: ModelProvider;
  /** Run lifecycle hooks from a component (e.g. subagent.start / subagent.end / notify). Context and stop requests are applied as usual. */
  fireHook<E extends HookEventName>(name: E, payload: HookPayloads[E]): Promise<{ decision?: HookDecision; reason?: string }>;
  /** Roll a child session's usage (subagents, episodes) into this session's totals. */
  recordChildUsage(usage: UsageTotals): void;
  readonly turn: number;
  readonly startedAt: number;
  /** Current epoch messages (read-only view). */
  messages(): readonly Message[];
  emit(event: AgentEvent): void;
  /** Queue a message to be appended at the next safe boundary. */
  steer(text: string, meta?: MessageMeta): void;
  /** Request a graceful stop after the current step. */
  requestStop(reason: string, status?: RunStatus): void;
  /** Ask the context strategy to start a fresh epoch at the next boundary (e.g. stuck recovery). */
  requestContextReset(reason: string): void;
  /** Switch model (and optionally provider) from the next request on. Invalidates prompt caches. */
  setModel(model: string, provider?: ModelProvider): void;
  /** Currently active model id. */
  readonly model: string;
  /** Subscribe to this session's event stream. */
  subscribe(listener: (e: AgentEvent) => void): () => void;
  /** Current estimate of input tokens for the next request, and the model's context window. */
  contextUsage(): { tokens: number; window: number; epoch: number };
  /**
   * Side-channel model call (summarizer, judge, approver, classifier) routed through the
   * session's middleware and hooks, with usage/cost accounted to this session.
   * `purpose` is visible to hooks as `request.providerOptions.__purpose`.
   */
  generate(request: Omit<ModelRequest, 'model'> & { model?: string }, opts?: { purpose?: string; provider?: ModelProvider }): Promise<ModelResponse>;
  /** The request the loop would send now (frozen prefix + current epoch). Forks reuse it to hit the prompt cache. */
  buildRequest(): ModelRequest;
  /** Access the config the session was built from (for spawning children). */
  readonly config: AgentConfig;
}

export interface UsageTotals extends Usage {
  costUsd: number;
  modelCalls: number;
  toolCalls: number;
  /** Portion of costUsd spent by child sessions (subagents) rolled up via recordChildUsage. */
  childCostUsd?: number;
}

// ---------------------------------------------------------------------------
// Events & hooks
// ---------------------------------------------------------------------------

export interface ToolCallInfo {
  id: string;
  name: string;
  input: unknown;
  tool?: Tool;
}

/**
 * Unified lifecycle. Superset of Claude Code hook events, ADK callbacks,
 * LangChain middleware, Vercel AI SDK step hooks and OpenAI Agents SDK hooks.
 */
export interface HookPayloads {
  'session.start': { input: Message[] };
  'session.end': { result: RunResult };
  'turn.start': { turn: number };
  'turn.end': { turn: number; toolCalls: number };
  'prompt.submit': { message: Message };
  'model.request': { request: ModelRequest; purpose?: string };
  'model.response': { request: ModelRequest; response: ModelResponse; costUsd: number; latencyMs: number; purpose?: string };
  'model.error': { request: ModelRequest; error: unknown; attempt: number };
  'tool.call': { call: ToolCallInfo };
  'tool.result': { call: ToolCallInfo; result: ToolResult; durationMs: number };
  'tool.error': { call: ToolCallInfo; error: unknown };
  'permission.request': { call: ToolCallInfo; reason: string };
  stop: { finalText: string; response: ModelResponse; stopAttempts: number };
  'compact.before': { reason: string; tokens: number };
  'compact.after': { reason: string; tokensBefore: number; tokensAfter: number; epoch: number };
  'subagent.start': { name: string; task: string };
  'subagent.end': { name: string; result: RunResult };
  'budget.warning': { dimension: string; used: number; limit: number };
  'budget.exceeded': { dimension: string; used: number; limit: number };
  stuck: { signal: string; detail: string; severity: 'low' | 'medium' | 'high' };
  checkpoint: { id: string; label: string };
  notify: { level: 'info' | 'warn' | 'error' | 'needs_human' | 'done'; message: string };
  error: { error: unknown; where: string };
  /** Something silently got worse (truncation, unknown model capabilities, disabled caching, summarizer failure). */
  degraded: { kind: string; detail: string };
}

export type HookEventName = keyof HookPayloads;

export type HookDecision = 'allow' | 'deny' | 'ask' | 'defer' | 'block' | 'continue';

export interface HookOutcome {
  /**
   * tool.call: allow (skip further checks) | deny or block (return error to model) | ask (route to permission resolver)
   *            | defer (pause the whole run before executing; status 'deferred', resumable)
   * permission.request: allow | deny
   * tool.result: block (mark result as error + reason)
   * stop: block (refuse to stop; reason is fed back to the agent)
   * prompt.submit: block (reject the prompt)
   */
  decision?: HookDecision;
  reason?: string;
  /** tool.call: replace tool input. */
  updatedInput?: unknown;
  /** tool.result: replace result. */
  updatedResult?: ToolResult;
  /** model.request: replace request (must preserve append-only prefix). */
  updatedRequest?: ModelRequest;
  /** model.response: replace response (e.g. redaction). */
  updatedResponse?: ModelResponse;
  /** Text appended as harness context at the next boundary (never spliced into history). */
  addContext?: string;
  /** Terminate the whole session gracefully. */
  stopSession?: { reason: string; status?: RunStatus };
}

export interface HookEvent<E extends HookEventName = HookEventName> {
  name: E;
  payload: HookPayloads[E];
  session: SessionHandle;
}

export type HookHandler<E extends HookEventName = HookEventName> = (
  event: HookEvent<E>,
) => HookOutcome | void | Promise<HookOutcome | void>;

export interface HookRegistration<E extends HookEventName = HookEventName> {
  event: E;
  handler: HookHandler<E>;
  name?: string;
  /** Lower runs first. Policy ~ 0-100, transforms ~ 100-500, observers ~ 900+. */
  priority?: number;
  /** tool.* events: tool-name matcher (exact, glob with *, or RegExp). */
  matcher?: string | RegExp;
  timeoutMs?: number;
  /**
   * Guarantee tier:
   *  - 'policy':    always runs (even after another hook denied); its deny/block wins; fails closed by default.
   *  - 'transform': may mutate and short-circuit later transforms (default).
   *  - 'observer':  always runs, cannot mutate or decide (outcomes other than addContext are ignored).
   */
  tier?: 'policy' | 'transform' | 'observer';
  /** What to do if the handler throws/times out. 'closed' => deny/block. Default 'open' ('closed' for policy tier). */
  failMode?: 'open' | 'closed';
}

/** Anything a component can contribute to a harness. */
export interface HarnessPlugin {
  name: string;
  hooks?: HookRegistration<any>[];
  tools?: Tool[];
  middleware?: ModelMiddleware[];
  /** Static system prompt sections contributed by this plugin (frozen per epoch). */
  systemSections?: Array<{ id: string; text: string; order?: number }>;
  /** Called once when the session is created. */
  setup?(session: SessionHandle): void | Promise<void>;
}

// ---------------------------------------------------------------------------
// Agent events (stream for UIs / telemetry)
// ---------------------------------------------------------------------------

export type AgentEvent =
  | { type: 'session.start'; sessionId: string; agentPath: string[]; ts: number; model?: string; parent?: { sessionId: string; callId?: string } }
  | { type: 'session.end'; sessionId: string; agentPath: string[]; ts: number; result: RunResult }
  | { type: 'turn.start'; sessionId: string; agentPath: string[]; ts: number; turn: number }
  | { type: 'model.delta'; sessionId: string; agentPath: string[]; ts: number; delta: ModelStreamEvent }
  | {
      type: 'model.response';
      sessionId: string;
      agentPath: string[];
      ts: number;
      turn: number;
      model: string;
      provider?: string;
      responseId?: string;
      usage: Usage;
      costUsd: number;
      latencyMs: number;
      stopReason: StopReason;
      text: string;
    }
  | { type: 'message'; sessionId: string; agentPath: string[]; ts: number; message: Message; epoch: number }
  | { type: 'tool.start'; sessionId: string; agentPath: string[]; ts: number; call: { id: string; name: string; input: unknown } }
  | {
      type: 'tool.end';
      sessionId: string;
      agentPath: string[];
      ts: number;
      call: { id: string; name: string; input: unknown };
      result: ToolResult;
      durationMs: number;
      denied?: boolean;
      /** Why a call failed before/without executing: unknown_tool | invalid_input | input_too_large | denied | truncated_output; 'execution' when the tool itself errored. */
      errorKind?: 'unknown_tool' | 'invalid_input' | 'input_too_large' | 'denied' | 'truncated_output' | 'execution';
      /** Hook that produced a deny decision, if any. */
      deniedBy?: string;
    }
  | { type: 'hook'; sessionId: string; agentPath: string[]; ts: number; event: HookEventName; hook: string; outcome: HookOutcome }
  | { type: 'compact'; sessionId: string; agentPath: string[]; ts: number; epoch: number; tokensBefore: number; tokensAfter: number; reason: string }
  | { type: 'custom'; sessionId: string; agentPath: string[]; ts: number; name: string; data: unknown }
  | { type: 'log'; sessionId: string; agentPath: string[]; ts: number; level: 'debug' | 'info' | 'warn' | 'error'; message: string; data?: unknown };

export type AgentEventSink = (event: AgentEvent) => void;

// ---------------------------------------------------------------------------
// Context strategies
// ---------------------------------------------------------------------------

export interface ContextState {
  epoch: number;
  /** Messages of the current epoch (append-only). */
  messages: Message[];
  /** Best estimate of tokens the next request will consume (input side). */
  estimatedTokens: number;
  contextWindow: number;
  lastUsage?: Usage;
  /** Set when a transition is mandatory (context overflow, stuck recovery, explicit reset request). */
  force?: string;
}

export interface EpochTransition {
  /** Seed messages for the new epoch (summary, handoff notes, re-injected task). */
  seed: Message[];
  reason: string;
}

export interface ContextStrategy {
  name: string;
  /**
   * Called before every model request. Return null to keep appending to the
   * current epoch, or an EpochTransition to start a fresh one.
   */
  maybeTransition(state: ContextState, session: SessionHandle): Promise<EpochTransition | null>;
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

/**
 * Resolves 'ask' decisions. Interactive harnesses prompt a human; autonomous
 * harnesses use a classifier / oracle agent / static policy instead.
 */
export type PermissionResolver = (
  call: ToolCallInfo,
  reason: string,
  session: SessionHandle,
) => Promise<{ decision: 'allow' | 'deny'; reason?: string }>;

// ---------------------------------------------------------------------------
// Agent config & results
// ---------------------------------------------------------------------------

export interface AgentConfig {
  name?: string;
  provider: ModelProvider;
  model: string;
  /** Stable system prompt. Frozen per epoch. */
  system?: string | SystemBlock[];
  tools?: Tool[];
  env: Environment;
  plugins?: HarnessPlugin[];
  hooks?: HookRegistration<any>[];
  middleware?: ModelMiddleware[];
  context?: ContextStrategy;
  permissions?: PermissionResolver;
  sinks?: AgentEventSink[];
  maxTurns?: number;
  maxTokens?: number;
  reasoning?: ModelRequest['reasoning'];
  temperature?: number;
  toolChoice?: ModelRequest['toolChoice'];
  outputSchema?: JsonSchema;
  providerOptions?: Record<string, unknown>;
  toolExecution?: {
    /** Run parallel-safe tool calls from one response concurrently. Default true. */
    parallel?: boolean;
    maxConcurrency?: number;
    defaultTimeoutMs?: number;
    /** Max characters of a tool result before it is truncated (and spilled to a file if possible). */
    maxResultChars?: number;
    /** Reject tool calls whose serialized input exceeds this many bytes (runaway generation guard). Default 256k. */
    maxInputBytes?: number;
  };
  /** What to do when the model returns an unrecognized / empty state. Default: stop with status 'error' after 2 in a row. */
  maxEmptyResponses?: number;
  /** Emit model.delta streaming events (unredacted, before model.response hooks). Default true. */
  streamDeltas?: boolean;
  /** Validate transcript invariants (tool_call/tool_result pairing etc.) before each send. Default 'repair'. */
  transcriptValidation?: 'strict' | 'repair' | 'off';
  /** How many times the loop may continue after max_tokens truncation. */
  maxContinuations?: number;
  /** How to render mid-run harness messages for providers without system-role support. */
  reminderStyle?: 'system-message' | 'user-text';
  /** Parent linkage (set by subagent spawners). */
  parent?: { session: SessionHandle; name: string; callId?: string };
  /** Seed state. */
  state?: Record<string, unknown>;
  /** Prices for cost accounting ($ per 1M tokens) keyed by model id. */
  pricing?: Record<string, ModelPricing>;
  signal?: AbortSignal;
}

export interface ModelPricing {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** Tiered pricing: every rate is multiplied by `multiplier` when a call's prompt exceeds `aboveTokens`. */
  longPrompt?: { aboveTokens: number; multiplier: number };
}

export type RunStatus =
  | 'completed'
  | 'stopped' // graceful stop requested by a hook/tool/steer
  | 'max_turns'
  | 'budget_exceeded'
  | 'aborted'
  | 'refused'
  | 'unverified' // stop gate never passed before its retry allowance ran out
  | 'stuck' // stuck detector exhausted its recovery ladder
  | 'blocked' // agent reported the same external blocker repeatedly (validated by the goal tracker)
  | 'impossible' // agent declared the task impossible with justification
  | 'deferred' // paused between tool selection and execution awaiting out-of-band approval (resume from journal)
  | 'error';

export interface RunResult {
  status: RunStatus;
  finalText: string;
  /** Parsed structured output when outputSchema was requested. */
  output?: unknown;
  reason?: string;
  turns: number;
  epochs: number;
  usage: UsageTotals;
  durationMs: number;
  error?: { message: string; stack?: string };
  sessionId: string;
}
