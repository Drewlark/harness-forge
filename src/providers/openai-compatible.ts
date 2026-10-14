/**
 * OpenAI-compatible Chat Completions provider (official `openai` SDK, loaded lazily).
 *
 * Covers OpenAI, OpenRouter, Together, Groq, Fireworks, vLLM, Ollama, LM Studio,
 * and Gemini's OpenAI-compatible endpoint via `baseURL`.
 */
import type {
  ContentPart,
  GenerateOptions,
  ModelCapabilities,
  ModelProvider,
  ModelRequest,
  ModelResponse,
  StopReason,
} from '../core/types.ts';

export interface OpenAICompatibleOptions {
  apiKey?: string;
  baseURL?: string;
  /** Display name, e.g. "openrouter". */
  name?: string;
  maxRetries?: number;
  timeoutMs?: number;
  stream?: boolean;
  defaultHeaders?: Record<string, string>;
  capabilities?: Partial<ModelCapabilities>;
  /** Use `max_completion_tokens` (OpenAI reasoning models) instead of `max_tokens`. */
  useMaxCompletionTokens?: boolean;
  client?: unknown;
}

function mapFinish(r: string | null | undefined): StopReason {
  switch (r) {
    case 'stop':
      return 'end_turn';
    case 'length':
      return 'max_tokens';
    case 'tool_calls':
    case 'function_call':
      return 'tool_use';
    case 'content_filter':
      return 'refusal';
    default:
      return 'other';
  }
}

export class OpenAICompatibleProvider implements ModelProvider {
  readonly name: string;
  private opts: OpenAICompatibleOptions;
  private clientPromise?: Promise<any>;

  constructor(opts: OpenAICompatibleOptions = {}) {
    this.opts = opts;
    this.name = opts.name ?? 'openai';
  }

  private client(): Promise<any> {
    if (this.opts.client) return Promise.resolve(this.opts.client);
    this.clientPromise ??= import('openai').then(
      ({ default: OpenAI }) =>
        new OpenAI({
          ...(this.opts.apiKey ? { apiKey: this.opts.apiKey } : {}),
          ...(this.opts.baseURL ? { baseURL: this.opts.baseURL } : {}),
          maxRetries: this.opts.maxRetries ?? 2,
          ...(this.opts.timeoutMs ? { timeout: this.opts.timeoutMs } : {}),
          ...(this.opts.defaultHeaders ? { defaultHeaders: this.opts.defaultHeaders } : {}),
        }),
      (e) => {
        throw new Error(`OpenAICompatibleProvider requires the openai package (npm i openai): ${e?.message ?? e}`);
      },
    );
    return this.clientPromise;
  }

  capabilities(_model: string): ModelCapabilities {
    return { contextWindow: 128_000, maxOutputTokens: 16_000, parallelToolCalls: true, ...this.opts.capabilities };
  }

  toBody(req: ModelRequest): Record<string, any> {
    const messages: any[] = [];
    const sys = req.system.map((b) => b.text).join('\n\n');
    if (sys) messages.push({ role: 'system', content: sys });

    for (const m of req.messages) {
      if (m.role === 'assistant') {
        const text = m.content.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('');
        const toolCalls = m.content
          .filter((p) => p.type === 'tool_call')
          .map((p) => {
            const c = p as Extract<ContentPart, { type: 'tool_call' }>;
            return { id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } };
          });
        // content may be null only alongside tool_calls (e.g. a reasoning-only turn has neither).
        // null content is only valid alongside tool calls; a reasoning-only turn (thinking parts are not
        // replayed here) would otherwise be rejected (Ollama: "invalid message content type: <nil>").
        messages.push({ role: 'assistant', content: text || (toolCalls.length ? null : ''), ...(toolCalls.length ? { tool_calls: toolCalls } : {}) });
        continue;
      }
      if (m.role === 'system') {
        const text = m.content.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join('\n');
        messages.push({ role: 'system', content: text });
        continue;
      }
      // user: tool results become role=tool messages; remaining parts a user message.
      const userParts: any[] = [];
      for (const p of m.content) {
        if (p.type === 'tool_result') {
          const content = typeof p.content === 'string' ? p.content : p.content.map((c) => (c.type === 'text' ? c.text : '[image]')).join('\n');
          messages.push({ role: 'tool', tool_call_id: p.callId, content: p.isError ? `ERROR: ${content}` : content });
        } else if (p.type === 'text') {
          userParts.push({ type: 'text', text: p.text });
        } else if (p.type === 'image') {
          userParts.push({ type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.data}` } });
        }
      }
      if (userParts.length) {
        messages.push({ role: 'user', content: userParts.every((u) => u.type === 'text') ? userParts.map((u) => u.text).join('\n') : userParts });
      }
    }

    const body: Record<string, any> = { model: req.model, messages };
    const max = req.maxTokens;
    if (max) body[this.opts.useMaxCompletionTokens ? 'max_completion_tokens' : 'max_tokens'] = max;
    if (req.tools.length) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.inputSchema, ...(t.strict ? { strict: true } : {}) },
      }));
    }
    if (req.toolChoice) {
      const tc = req.toolChoice;
      body.tool_choice = typeof tc === 'string' ? tc : { type: 'function', function: { name: tc.name } };
    }
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.stopSequences?.length) body.stop = req.stopSequences;
    if (req.reasoning?.effort) body.reasoning_effort = req.reasoning.effort === 'xhigh' || req.reasoning.effort === 'max' ? 'high' : req.reasoning.effort;
    if (req.outputSchema && !req.tools.length) body.response_format = { type: 'json_schema', json_schema: { name: 'output', schema: req.outputSchema } };
    Object.assign(body, req.providerOptions ?? {});
    return body;
  }

  async generate(req: ModelRequest, opts: GenerateOptions = {}): Promise<ModelResponse> {
    try {
      return await this.generateOnce(req, opts);
    } catch (e) {
      throw explainHeadersTimeout(e, this.opts.stream ?? false);
    }
  }

  private async generateOnce(req: ModelRequest, opts: GenerateOptions): Promise<ModelResponse> {
    const client = await this.client();
    const body = this.toBody(req);
    const reqOpts = req.signal ? { signal: req.signal } : undefined;
    let choice: any;
    let usage: any;
    let id: string | undefined;
    let model = req.model;

    if (this.opts.stream ?? false) {
      const stream = await client.chat.completions.create({ ...body, stream: true, stream_options: { include_usage: true } }, reqOpts);
      const acc: { content: string; reasoning: string; toolCalls: Record<number, { id: string; name: string; args: string }>; finish?: string } = { content: '', reasoning: '', toolCalls: {} };
      for await (const chunk of stream) {
        id ??= chunk.id;
        model = chunk.model ?? model;
        if (chunk.usage) usage = chunk.usage;
        const d = chunk.choices?.[0]?.delta;
        if (!d) continue;
        const r = d.reasoning_content ?? d.reasoning;
        if (r) {
          acc.reasoning += r;
          opts.onEvent?.({ type: 'thinking_delta', text: r });
        }
        if (d.content) {
          acc.content += d.content;
          opts.onEvent?.({ type: 'text_delta', text: d.content });
        }
        for (const tc of d.tool_calls ?? []) {
          const slot = (acc.toolCalls[tc.index] ??= { id: tc.id ?? '', name: '', args: '' });
          if (tc.id) slot.id = tc.id;
          if (tc.function?.name) {
            slot.name += tc.function.name;
            opts.onEvent?.({ type: 'tool_call_start', id: slot.id, name: slot.name });
          }
          if (tc.function?.arguments) slot.args += tc.function.arguments;
        }
        if (chunk.choices?.[0]?.finish_reason) acc.finish = chunk.choices[0].finish_reason;
      }
      choice = {
        finish_reason: acc.finish,
        message: {
          content: acc.content,
          reasoning_content: acc.reasoning,
          tool_calls: Object.values(acc.toolCalls).map((t) => ({ id: t.id, function: { name: t.name, arguments: t.args } })),
        },
      };
    } else {
      const res = await client.chat.completions.create(body, reqOpts);
      choice = res.choices?.[0];
      usage = res.usage;
      id = res.id;
      model = res.model ?? model;
    }

    const content: ContentPart[] = [];
    const msg = choice?.message ?? {};
    // vLLM, DeepSeek and llama.cpp name it reasoning_content; Ollama and OpenRouter name it reasoning.
    const reasoning = msg.reasoning_content || msg.reasoning;
    if (typeof reasoning === 'string' && reasoning) content.push({ type: 'thinking', text: reasoning });
    if (msg.content) content.push({ type: 'text', text: msg.content });
    for (const tc of msg.tool_calls ?? []) {
      let input: unknown = {};
      try {
        input = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
      } catch {
        input = { __unparseable_arguments: tc.function?.arguments };
      }
      content.push({ type: 'tool_call', id: tc.id, name: tc.function?.name, input });
    }
    const hasTools = content.some((c) => c.type === 'tool_call');
    return {
      id,
      model,
      content,
      // finish_reason=length with tool calls means the arguments were cut off: report max_tokens so the loop doesn't execute them.
      stopReason: hasTools && choice?.finish_reason !== 'length' ? 'tool_use' : mapFinish(choice?.finish_reason),
      usage: {
        inputTokens: (usage?.prompt_tokens ?? 0) - (usage?.prompt_tokens_details?.cached_tokens ?? 0),
        outputTokens: usage?.completion_tokens ?? 0,
        cacheReadTokens: usage?.prompt_tokens_details?.cached_tokens ?? 0,
        reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens,
      },
      raw: choice,
    };
  }
}

/**
 * Node's fetch (undici) aborts a request that has received no response headers after 300 s
 * (UND_ERR_HEADERS_TIMEOUT). A non-streamed call to a slow local model hits this on every long
 * turn; the SDK reports it as a bare connection error and retries from scratch. Name the cause.
 */
function explainHeadersTimeout(e: unknown, streaming: boolean): unknown {
  let cur: any = e;
  for (let depth = 0; cur && depth < 5; depth++, cur = cur.cause) {
    if (cur.code === 'UND_ERR_HEADERS_TIMEOUT') {
      const hint = streaming ? '' : ' (non-streamed call: the server sends headers only when generation ends). Set model.stream: true (OpenAICompatibleProvider({ stream: true })) for slow or local models';
      const err = new Error(`model call failed: no response headers within Node's 300 s fetch headersTimeout${hint}`);
      (err as any).cause = e;
      (err as any).code = 'UND_ERR_HEADERS_TIMEOUT';
      return err;
    }
  }
  return e;
}
