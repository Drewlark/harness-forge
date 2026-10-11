/**
 * Anthropic Messages API provider (official @anthropic-ai/sdk, loaded lazily).
 *
 * Harness-relevant behaviors:
 *  - Streams by default (long agentic turns can run for minutes).
 *  - Cache layout: explicit breakpoint on the last system block + top-level
 *    automatic caching for the growing conversation tail.
 *  - Unknown/server blocks (compaction, server tool results, fallbacks) are
 *    preserved as opaque parts and replayed verbatim.
 *  - Thinking blocks round-trip unchanged (signatures intact).
 *  - Mid-run harness context can be sent as native mid-conversation
 *    `role: "system"` messages on models that support them.
 */
import type Anthropic from '@anthropic-ai/sdk';
import type {
  ContentPart,
  GenerateOptions,
  Message,
  ModelCapabilities,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  StopReason,
} from '../core/types.ts';

export interface AnthropicProviderOptions {
  apiKey?: string;
  baseURL?: string;
  /** SDK-level retries (in addition to any harness retry middleware). Default 2. */
  maxRetries?: number;
  timeoutMs?: number;
  /** 'auto' = system breakpoint + automatic tail caching. */
  caching?: 'auto' | 'system-only' | 'off';
  cacheTtl?: '5m' | '1h';
  /** Render MessageMeta.kind==='reminder' user messages as native system messages when supported. */
  nativeSystemMessages?: boolean;
  stream?: boolean;
  defaultMaxTokens?: number;
  /** Pre-built client (for tests / custom transports). */
  client?: Anthropic;
  /**
   * Server-side refusal fallbacks (`fallbacks: "default"`, beta server-side-fallback-2026-07-01):
   * on a safety-classifier refusal the API re-runs the request on a permitted fallback model inside
   * the same call. Default: enabled on the first-party API for the models in FALLBACK_MODELS.
   */
  serverFallbacks?: boolean;
}

const FALLBACK_MODELS = ['claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5'];

/** Prefix table: the first matching prefix wins, so more specific ids come first. */
const CONTEXT: Array<[prefix: string, caps: ModelCapabilities]> = [
  ['claude-fable-5', { contextWindow: 1_000_000, maxOutputTokens: 128_000, midConversationSystem: true, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
  ['claude-mythos-5', { contextWindow: 1_000_000, maxOutputTokens: 128_000, midConversationSystem: true, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
  ['claude-opus-5', { contextWindow: 1_000_000, maxOutputTokens: 128_000, midConversationSystem: true, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
  ['claude-sonnet-5-5', { contextWindow: 1_000_000, maxOutputTokens: 128_000, midConversationSystem: true, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
  ['claude-haiku-5-5', { contextWindow: 1_000_000, maxOutputTokens: 128_000, midConversationSystem: true, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
  ['claude-opus-4-8', { contextWindow: 1_000_000, maxOutputTokens: 128_000, midConversationSystem: true, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
  ['claude-opus-4-6', { contextWindow: 1_000_000, maxOutputTokens: 128_000, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
  ['claude-opus-4-7', { contextWindow: 1_000_000, maxOutputTokens: 128_000, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
  ['claude-opus-4', { contextWindow: 200_000, maxOutputTokens: 64_000, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
  ['claude-sonnet-5', { contextWindow: 1_000_000, maxOutputTokens: 128_000, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
  ['claude-sonnet-4-6', { contextWindow: 1_000_000, maxOutputTokens: 128_000, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
  ['claude-sonnet-4', { contextWindow: 200_000, maxOutputTokens: 64_000, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
  ['claude-haiku-4-5', { contextWindow: 200_000, maxOutputTokens: 64_000, promptCaching: true, reasoning: true, vision: true, parallelToolCalls: true }],
];

export function anthropicCapabilities(model: string): ModelCapabilities {
  return CONTEXT.find(([p]) => model.startsWith(p))?.[1] ?? { contextWindow: 200_000, maxOutputTokens: 32_000, promptCaching: true };
}

/**
 * What each model accepts for the two request fields whose rules changed across generations:
 *  - turning thinking off: Fable 5/5.1, Mythos 5/5.1 and Opus 5.5 reject `{type: "disabled"}` at every
 *    effort (thinking is always on; effort is the only control). Opus 5 and Haiku 5.5 accept it only at
 *    effort `high` or below. Sonnet 5.5 rejects it and takes `{type: "between_tools"}` instead, also only
 *    at `high` or below. Where no off switch is accepted the field is omitted and the model runs adaptive.
 *  - forced tool choice (`any` / named tool): rejected by Fable 5.1, Mythos 5.1, Opus 5.5 and Sonnet 5.5.
 *    The request falls back to `auto`; callers that need structured output should use `outputSchema`.
 */
interface RequestRules {
  thinkingOff: 'disabled' | 'between_tools' | 'none';
  /** thinkingOff applies only at these efforts (undefined effort means the model default). */
  offEfforts?: ReadonlyArray<string | undefined>;
  forcedToolChoice: boolean;
}

const UP_TO_HIGH = [undefined, 'low', 'medium', 'high'];

const RULES: Array<[prefix: string, rules: RequestRules]> = [
  ['claude-fable-5-1', { thinkingOff: 'none', forcedToolChoice: false }],
  ['claude-mythos-5-1', { thinkingOff: 'none', forcedToolChoice: false }],
  ['claude-fable-5', { thinkingOff: 'none', forcedToolChoice: true }],
  ['claude-mythos-5', { thinkingOff: 'none', forcedToolChoice: true }],
  ['claude-opus-5-5', { thinkingOff: 'none', forcedToolChoice: false }],
  ['claude-opus-5', { thinkingOff: 'disabled', offEfforts: UP_TO_HIGH, forcedToolChoice: true }],
  ['claude-sonnet-5-5', { thinkingOff: 'between_tools', offEfforts: UP_TO_HIGH, forcedToolChoice: false }],
  ['claude-haiku-5-5', { thinkingOff: 'disabled', offEfforts: UP_TO_HIGH, forcedToolChoice: true }],
];

export function anthropicRequestRules(model: string): RequestRules {
  return RULES.find(([p]) => model.startsWith(p))?.[1] ?? { thinkingOff: 'disabled', forcedToolChoice: true };
}

function mapStop(r: string | null | undefined): StopReason {
  switch (r) {
    case 'end_turn':
    case 'max_tokens':
    case 'stop_sequence':
    case 'tool_use':
    case 'pause_turn':
    case 'refusal':
      return r;
    case 'model_context_window_exceeded':
      return 'context_overflow';
    default:
      return 'other';
  }
}

export class AnthropicProvider implements ModelProvider {
  readonly name = 'anthropic';
  private opts: AnthropicProviderOptions;
  private clientPromise?: Promise<Anthropic>;

  constructor(opts: AnthropicProviderOptions = {}) {
    this.opts = opts;
  }

  private client(): Promise<Anthropic> {
    if (this.opts.client) return Promise.resolve(this.opts.client);
    this.clientPromise ??= import('@anthropic-ai/sdk').then(
      ({ default: AnthropicCtor }) =>
        new AnthropicCtor({
          ...(this.opts.apiKey ? { apiKey: this.opts.apiKey } : {}),
          ...(this.opts.baseURL ? { baseURL: this.opts.baseURL } : {}),
          maxRetries: this.opts.maxRetries ?? 2,
          ...(this.opts.timeoutMs ? { timeout: this.opts.timeoutMs } : {}),
        }),
      (e) => {
        throw new Error(`AnthropicProvider requires @anthropic-ai/sdk (npm i @anthropic-ai/sdk): ${e?.message ?? e}`);
      },
    );
    return this.clientPromise;
  }

  capabilities(model: string): ModelCapabilities {
    return anthropicCapabilities(model);
  }

  /** Translate a neutral request into a Messages API body. Exposed for testing/inspection. */
  toBody(req: ModelRequest): Record<string, unknown> {
    const caps = anthropicCapabilities(req.model);
    const caching = this.opts.caching ?? 'auto';
    const ttl = this.opts.cacheTtl;
    const cacheControl = ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };

    const system = req.system.map((b) => ({
      type: 'text',
      text: b.text,
      ...(b.cache && caching !== 'off' ? { cache_control: cacheControl } : {}),
    }));

    const native = (this.opts.nativeSystemMessages ?? false) && !!caps.midConversationSystem;
    const messages: Anthropic.MessageParam[] = [];
    for (const m of req.messages) {
      const mapped = this.mapMessage(m, native);
      if (mapped) messages.push(...mapped);
    }

    const body: Record<string, unknown> = {
      model: req.model,
      max_tokens: req.maxTokens ?? this.opts.defaultMaxTokens ?? Math.min(32_000, caps.maxOutputTokens),
      system,
      messages,
    };
    if (caching === 'auto') body.cache_control = cacheControl;
    if (req.tools.length) {
      body.tools = req.tools.map((t) =>
        t.native?.anthropic
          ? { ...t.native.anthropic }
          : {
              name: t.name,
              description: t.description,
              input_schema: t.inputSchema,
              ...(t.strict ? { strict: true } : {}),
              ...(t.deferLoading ? { defer_loading: true } : {}),
            },
      );
    }
    const rules = anthropicRequestRules(req.model);
    if (req.toolChoice) {
      const tc = req.toolChoice;
      const forced = tc !== 'auto' && tc !== 'none';
      body.tool_choice =
        tc === 'none' ? { type: 'none' } : tc === 'auto' || (forced && !rules.forcedToolChoice) ? { type: 'auto' } : tc === 'required' ? { type: 'any' } : { type: 'tool', name: tc.name };
    }
    const isHaiku45 = req.model.startsWith('claude-haiku-4-5');
    if (req.reasoning) {
      const r = req.reasoning;
      if (isHaiku45) {
        if (r.enabled) body.thinking = { type: 'enabled', budget_tokens: Math.max(1024, Math.min(16_000, (body.max_tokens as number) - 1)) };
      } else {
        if (r.enabled === false) {
          const offAllowed = !rules.offEfforts || rules.offEfforts.includes(r.effort);
          if (offAllowed && rules.thinkingOff !== 'none') body.thinking = { type: rules.thinkingOff };
        } else if (r.display || r.enabled) body.thinking = { type: 'adaptive', ...(r.display ? { display: r.display } : {}) };
        if (r.effort) body.output_config = { ...(body.output_config as object), effort: r.effort };
      }
    }
    if (req.temperature !== undefined && !caps.reasoning) body.temperature = req.temperature;
    if (req.stopSequences?.length) body.stop_sequences = req.stopSequences;
    if (req.outputSchema) body.output_config = { ...(body.output_config as object), format: { type: 'json_schema', schema: req.outputSchema } };
    const { betas, ...rest } = (req.providerOptions ?? {}) as { betas?: string[] } & Record<string, unknown>;
    Object.assign(body, rest);
    const allBetas = [...(betas ?? [])];
    const wantFallbacks = this.opts.serverFallbacks ?? (FALLBACK_MODELS.some((m) => req.model === m) && !this.opts.baseURL);
    if (wantFallbacks && body.fallbacks === undefined) {
      body.fallbacks = 'default';
      allBetas.push('server-side-fallback-2026-07-01');
    }
    if (allBetas.length) body.betas = [...new Set(allBetas)];
    return body;
  }

  private mapMessage(m: Message, native: boolean): Anthropic.MessageParam[] | null {
    const content: unknown[] = [];
    for (const p of m.content) {
      const c = this.mapPart(p);
      if (c) content.push(c);
    }
    if (!content.length) return null;
    if (m.role === 'system') {
      const text = content.map((c) => (c as { text?: string }).text ?? '').join('\n');
      if (native) return [{ role: 'system', content: text }];
      return [{ role: 'user', content: [{ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` }] }];
    }
    return [{ role: m.role, content: content as Anthropic.ContentBlockParam[] }];
  }

  private mapPart(p: ContentPart): unknown {
    switch (p.type) {
      case 'text':
        return p.text ? { type: 'text', text: p.text } : null;
      case 'image':
        return { type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.data } };
      case 'thinking':
        return p.redacted ? { type: 'redacted_thinking', data: p.signature } : { type: 'thinking', thinking: p.text, signature: p.signature ?? '' };
      case 'tool_call':
        return { type: 'tool_use', id: p.id, name: p.name, input: p.input ?? {} };
      case 'tool_result':
        return {
          type: 'tool_result',
          tool_use_id: p.callId,
          content:
            typeof p.content === 'string'
              ? p.content
              : p.content.map((c) => (c.type === 'text' ? { type: 'text', text: c.text } : { type: 'image', source: { type: 'base64', media_type: c.mediaType, data: c.data } })),
          ...(p.isError ? { is_error: true } : {}),
        };
      case 'opaque':
        return p.provider === 'anthropic' ? p.data : null;
    }
  }

  fromMessage(msg: Anthropic.Message | Record<string, any>): ModelResponse {
    const m = msg as Record<string, any>;
    const content: ContentPart[] = [];
    for (const b of m.content ?? []) {
      switch (b.type) {
        case 'text':
          content.push({ type: 'text', text: b.text });
          break;
        case 'thinking':
          content.push({ type: 'thinking', text: b.thinking ?? '', signature: b.signature });
          break;
        case 'redacted_thinking':
          content.push({ type: 'thinking', text: '', signature: b.data, redacted: true });
          break;
        case 'tool_use':
          content.push({ type: 'tool_call', id: b.id, name: b.name, input: b.input });
          break;
        default:
          content.push({ type: 'opaque', provider: 'anthropic', data: b });
      }
    }
    const u = m.usage ?? {};
    return {
      id: m.id,
      model: m.model,
      content,
      stopReason: mapStop(m.stop_reason),
      usage: {
        inputTokens: u.input_tokens ?? 0,
        outputTokens: u.output_tokens ?? 0,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
        reasoningTokens: u.output_tokens_details?.thinking_tokens ?? undefined,
      },
      raw: msg,
    };
  }

  async generate(req: ModelRequest, opts: GenerateOptions = {}): Promise<ModelResponse> {
    try {
      return await this.generateOnce(req, opts);
    } catch (e) {
      // The SDK's message for missing credentials doesn't say which variable to set.
      if (/could not resolve authentication method/i.test((e as Error)?.message ?? '')) {
        throw new Error('No Anthropic API credentials found. Set ANTHROPIC_API_KEY, or name another variable with --api-key-env / model.apiKeyEnv.', { cause: e });
      }
      throw e;
    }
  }

  private async generateOnce(req: ModelRequest, opts: GenerateOptions): Promise<ModelResponse> {
    const client = await this.client();
    const body = this.toBody(req) as any;
    const useBeta = Array.isArray(body.betas) && body.betas.length > 0;
    const api: any = useBeta ? client.beta.messages : client.messages;
    if (!useBeta) delete body.betas;
    const requestOpts = req.signal ? { signal: req.signal } : undefined;

    if (this.opts.stream ?? true) {
      const stream = api.stream(body, requestOpts);
      if (opts.onEvent) {
        stream.on('text', (t: string) => opts.onEvent!({ type: 'text_delta', text: t }));
        stream.on('thinking', (t: string) => opts.onEvent!({ type: 'thinking_delta', text: t }));
      }
      const final = await stream.finalMessage();
      return this.fromMessage(final);
    }
    const final = await api.create(body, requestOpts);
    return this.fromMessage(final);
  }

  async countTokens(req: ModelRequest): Promise<number> {
    const client = await this.client();
    const { max_tokens: _mt, cache_control: _cc, betas: _b, ...body } = this.toBody(req) as any;
    const r = await client.messages.countTokens(body);
    return r.input_tokens;
  }
}
