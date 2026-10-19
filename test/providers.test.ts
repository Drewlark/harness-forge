import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AnthropicProvider } from '../src/providers/anthropic.ts';
import { OpenAICompatibleProvider } from '../src/providers/openai-compatible.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { retry, fallback, recorder, responseCache, router, isRetryable, callTimeout } from '../src/providers/middleware.ts';
import type { ModelRequest, Message } from '../src/core/types.ts';

const convo: Message[] = [
  { role: 'user', content: [{ type: 'text', text: 'hi' }] },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', text: 'plan', signature: 'SIG' },
      { type: 'text', text: 'reading' },
      { type: 'tool_call', id: 't1', name: 'read', input: { path: 'a' } },
      { type: 'opaque', provider: 'anthropic', data: { type: 'compaction', content: 'summary' } },
    ],
  },
  { role: 'user', content: [{ type: 'tool_result', callId: 't1', content: 'data', isError: true }, { type: 'text', text: '<system-reminder>x</system-reminder>' }] },
  { role: 'system', content: [{ type: 'text', text: 'mode switch' }] },
];

const req = (over: Partial<ModelRequest> = {}): ModelRequest => ({
  model: 'claude-opus-5',
  system: [{ text: 'stable' }, { text: 'sections', cache: true }],
  messages: convo,
  tools: [{ name: 'read', description: 'd', inputSchema: { type: 'object' } }],
  ...over,
});

test('Anthropic toBody: cache layout, thinking/opaque replay, tool results, system messages, effort', () => {
  const p = new AnthropicProvider({ nativeSystemMessages: false });
  const body: any = p.toBody(req({ reasoning: { effort: 'high' }, toolChoice: 'required', providerOptions: { betas: ['x-beta'], context_management: { edits: [] } } }));
  assert.deepEqual(body.cache_control, { type: 'ephemeral' });
  assert.equal(body.system[1].cache_control.type, 'ephemeral');
  assert.equal(body.system[0].cache_control, undefined);
  const asst = body.messages[1].content;
  assert.deepEqual(asst[0], { type: 'thinking', thinking: 'plan', signature: 'SIG' });
  assert.deepEqual(asst[2], { type: 'tool_use', id: 't1', name: 'read', input: { path: 'a' } });
  assert.deepEqual(asst[3], { type: 'compaction', content: 'summary' });
  assert.deepEqual(body.messages[2].content[0], { type: 'tool_result', tool_use_id: 't1', content: 'data', is_error: true });
  assert.equal(body.messages[3].role, 'user'); // system message downgraded to reminder text when not native
  assert.match(body.messages[3].content[0].text, /system-reminder/);
  assert.deepEqual(body.tool_choice, { type: 'any' });
  assert.equal(body.output_config.effort, 'high');
  assert.deepEqual(body.betas, ['x-beta', 'server-side-fallback-2026-07-01']);
  assert.equal(body.fallbacks, 'default', 'server-side refusal fallbacks on by default for claude-opus-5');
  assert.ok(body.context_management);
  const noFb: any = new AnthropicProvider({ serverFallbacks: false }).toBody(req());
  assert.equal(noFb.fallbacks, undefined);

  const native: any = new AnthropicProvider({ nativeSystemMessages: true }).toBody(req());
  assert.equal(native.messages[3].role, 'system');
  const haiku: any = new AnthropicProvider().toBody(req({ model: 'claude-haiku-4-5', maxTokens: 8000, reasoning: { enabled: true, effort: 'high' } }));
  assert.equal(haiku.thinking.type, 'enabled');
  assert.equal(haiku.output_config, undefined, 'no effort on Haiku 4.5');
});

test('Anthropic fromMessage maps blocks, stop reasons and usage', () => {
  const r = new AnthropicProvider().fromMessage({
    id: 'm1',
    model: 'claude-opus-5',
    stop_reason: 'model_context_window_exceeded',
    content: [
      { type: 'thinking', thinking: 't', signature: 's' },
      { type: 'redacted_thinking', data: 'enc' },
      { type: 'text', text: 'hello' },
      { type: 'tool_use', id: 'u1', name: 'bash', input: { command: 'ls' } },
      { type: 'server_tool_use', id: 'x', name: 'web_search', input: {} },
    ],
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 7, output_tokens_details: { thinking_tokens: 3 } },
  });
  assert.equal(r.stopReason, 'context_overflow');
  assert.equal(r.content[1].type, 'thinking');
  assert.equal((r.content[1] as any).redacted, true);
  assert.equal(r.content[4].type, 'opaque');
  assert.deepEqual(r.usage, { inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 7, reasoningTokens: 3 });
});

test('Anthropic generate uses an injected client (stream path)', async () => {
  let captured: any;
  const fake: any = {
    messages: {
      stream: (body: any) => {
        captured = body;
        const handlers: Record<string, (x: string) => void> = {};
        return {
          on: (ev: string, fn: (x: string) => void) => (handlers[ev] = fn),
          finalMessage: async () => {
            handlers.text?.('he');
            return { id: 'm', model: body.model, stop_reason: 'end_turn', content: [{ type: 'text', text: 'hello' }], usage: { input_tokens: 1, output_tokens: 1 } };
          },
        };
      },
    },
  };
  const deltas: string[] = [];
  const r = await new AnthropicProvider({ client: fake, serverFallbacks: false }).generate(req({ messages: [convo[0]] }), { onEvent: (e) => e.type === 'text_delta' && deltas.push(e.text) });
  assert.equal(r.stopReason, 'end_turn');
  assert.deepEqual(deltas, ['he']);
  assert.equal(captured.betas, undefined);
});

test('OpenAI-compatible toBody: tool calls, role=tool results, reminders, schema', () => {
  const body: any = new OpenAICompatibleProvider().toBody(req({ model: 'gpt-5', reasoning: { effort: 'xhigh' } }));
  assert.equal(body.messages[0].role, 'system');
  const asst = body.messages.find((m: any) => m.role === 'assistant');
  assert.equal(asst.tool_calls[0].function.name, 'read');
  assert.equal(JSON.parse(asst.tool_calls[0].function.arguments).path, 'a');
  const tool = body.messages.find((m: any) => m.role === 'tool');
  assert.match(tool.content, /^ERROR: data/);
  assert.equal(body.reasoning_effort, 'high');
  assert.equal(body.tools[0].type, 'function');
});

test('OpenAI-compatible generate parses tool calls from an injected client', async () => {
  const fake = { chat: { completions: { create: async () => ({ id: 'c', model: 'gpt-5', choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 'k', function: { name: 'bash', arguments: '{"command":"ls"}' } }] } }], usage: { prompt_tokens: 50, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 40 } } }) } } };
  const r = await new OpenAICompatibleProvider({ client: fake }).generate(req({ model: 'gpt-5' }));
  assert.equal(r.stopReason, 'tool_use');
  assert.deepEqual(r.content[0], { type: 'tool_call', id: 'k', name: 'bash', input: { command: 'ls' } });
  assert.equal(r.usage.inputTokens, 10);
  assert.equal(r.usage.cacheReadTokens, 40);
});

test('middleware: retry on 529, no retry on 400, fallback, recorder, cache, router', async () => {
  assert.ok(isRetryable({ status: 529 }));
  assert.ok(!isRetryable({ status: 400 }));
  let attempts = 0;
  const flaky = async () => {
    attempts++;
    if (attempts < 3) throw Object.assign(new Error('overloaded'), { status: 529 });
    return { model: 'm', content: [], stopReason: 'end_turn' as const, usage: { inputTokens: 0, outputTokens: 0 } };
  };
  await retry({ baseDelayMs: 1, maxDelayMs: 2 })(req(), flaky);
  assert.equal(attempts, 3);
  await assert.rejects(retry({ baseDelayMs: 1 })(req(), async () => { throw Object.assign(new Error('bad'), { status: 400 }); }));

  const backup = new ScriptedProvider([{ text: 'from backup' }]);
  const r = await fallback([{ provider: backup, model: 'b' }])(req(), async () => { throw Object.assign(new Error('down'), { status: 500 }); });
  assert.equal((r.content[0] as any).text, 'from backup');

  const log: any[] = [];
  const p = new ScriptedProvider([{ text: 'x' }], { onExhausted: 'repeat-last' });
  await recorder((e) => log.push(e))(req(), (q) => p.generate(q));
  assert.equal(log.length, 1);

  const store = new Map();
  const mw = responseCache(store);
  await mw(req(), (q) => p.generate(q));
  await mw(req(), (q) => p.generate(q));
  assert.equal(p.callCount, 2, 'second identical call served from cache');

  const cheap = new ScriptedProvider([{ text: 'cheap' }]);
  const rr = await router((q) => (q.messages.length === 1 ? { provider: cheap, model: 'small' } : null))(req({ messages: [convo[0]] }), (q) => p.generate(q));
  assert.equal((rr.content[0] as any).text, 'cheap');
});

test('OpenAI-compatible generate reads Ollama-style reasoning and treats cut-off tool calls as max_tokens', async () => {
  const reply = (message: any, finish_reason: string) => ({ chat: { completions: { create: async () => ({ id: 'c', model: 'qwen', choices: [{ finish_reason, message }], usage: { prompt_tokens: 5, completion_tokens: 5 } }) } } });
  const thought = await new OpenAICompatibleProvider({ client: reply({ content: 'Four', reasoning: 'two plus two' }, 'stop') }).generate(req({ model: 'qwen' }));
  assert.deepEqual(thought.content[0], { type: 'thinking', text: 'two plus two' });
  assert.equal(thought.stopReason, 'end_turn');
  const cut = await new OpenAICompatibleProvider({ client: reply({ content: null, tool_calls: [{ id: 'k', function: { name: 'write', arguments: '{"path":"a.js","content":"fun' } }] }, 'length') }).generate(req({ model: 'qwen' }));
  assert.equal(cut.stopReason, 'max_tokens');
});

test('callTimeout names the timeout even when the SDK reports a generic abort', async () => {
  const sdkLike = (r: { signal?: AbortSignal }) =>
    new Promise<never>((_, reject) => r.signal?.addEventListener('abort', () => reject(new Error('Request was aborted.')), { once: true }));
  await assert.rejects(callTimeout(20)(req(), sdkLike as any), /model call timed out after 20ms/);
  assert.ok(isRetryable(new Error('model call timed out after 20ms')));
  // An abort from the caller (session stop) still surfaces as the caller's abort.
  const outer = new AbortController();
  const p = callTimeout(5_000)({ ...req(), signal: outer.signal }, sdkLike as any);
  outer.abort('stop');
  await assert.rejects(p, /Request was aborted/);
});

test('retry() honors retry-after / retry-after-ms from SDK errors (fetch Headers), capped by maxDelayMs', async () => {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const rateLimited = (h: Record<string, string>) => new Anthropic.RateLimitError(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }, 'slow down', new Headers(h));
  const delayFor = async (err: unknown, maxDelayMs?: number) => {
    const delays: number[] = [];
    // Abort in onRetry (before the sleep) so the test doesn't actually wait out the delay.
    const ac = new AbortController();
    const mw = retry({ maxAttempts: 2, baseDelayMs: 1, maxDelayMs, onRetry: (_e, _a, d) => (delays.push(d), ac.abort()) });
    await mw(req({ signal: ac.signal }), async () => {
      throw err;
    }).catch(() => {});
    return delays[0];
  };
  assert.equal(await delayFor(rateLimited({ 'retry-after': '30' })), 30_000);
  assert.equal(await delayFor(rateLimited({ 'retry-after-ms': '1500', 'retry-after': '2' })), 1500);
  assert.equal(await delayFor(rateLimited({ 'retry-after': '600' }), 5_000), 5_000, 'capped by maxDelayMs');
  assert.equal(await delayFor(Object.assign(new Error('x'), { status: 429, headers: { 'retry-after': '7' } })), 7_000, 'plain-record headers still work');
});

test('Anthropic: display "updates" carries its beta (routed to the beta endpoint)', () => {
  const body: any = new AnthropicProvider({ serverFallbacks: false }).toBody(req({ model: 'claude-opus-5-5', reasoning: { display: 'updates' } }));
  assert.deepEqual(body.thinking, { type: 'adaptive', display: 'updates' });
  assert.deepEqual(body.betas, ['thinking-display-updates-2026-08-18']);
  const summarized: any = new AnthropicProvider({ serverFallbacks: false }).toBody(req({ model: 'claude-opus-5-5', reasoning: { display: 'summarized' } }));
  assert.equal(summarized.betas, undefined);
});

test('Anthropic capabilities: Haiku 5.5 and legacy 4.x limits; effort only where supported', () => {
  const p = new AnthropicProvider({ serverFallbacks: false });
  const haiku55 = p.capabilities('claude-haiku-5-5');
  assert.equal(haiku55.contextWindow, 1_000_000);
  assert.equal(haiku55.maxOutputTokens, 128_000);
  assert.equal(haiku55.reasoning, true);
  const hb: any = p.toBody(req({ model: 'claude-haiku-5-5', temperature: 0.2, reasoning: { effort: 'low' } }));
  assert.equal(hb.temperature, undefined, 'non-default sampling params 400 on Haiku 5.5');
  assert.equal(hb.output_config.effort, 'low');
  assert.equal(p.capabilities('claude-opus-4-5').contextWindow, 200_000);
  assert.equal(p.capabilities('claude-sonnet-4-5-20250929').maxOutputTokens, 64_000);
  assert.equal(p.capabilities('claude-opus-4-1').contextWindow, 200_000);
  assert.equal(p.capabilities('claude-opus-4-6').contextWindow, 1_000_000);
  assert.equal(p.capabilities('claude-sonnet-4-6').contextWindow, 1_000_000);
  for (const model of ['claude-sonnet-4-5', 'claude-opus-4-1', 'some-proxy-model']) {
    const b: any = p.toBody(req({ model, reasoning: { effort: 'high' } }));
    assert.equal(b.output_config?.effort, undefined, `effort must not be sent to ${model}`);
  }
  for (const model of ['claude-opus-4-5', 'claude-sonnet-4-6', 'claude-opus-5-5']) {
    const b: any = p.toBody(req({ model, reasoning: { effort: 'high' } }));
    assert.equal(b.output_config.effort, 'high', model);
  }
});

test('Anthropic nativeSystemMessages: reminders become role:system only where placement allows', () => {
  const p = new AnthropicProvider({ nativeSystemMessages: true, serverFallbacks: false });
  const roles = (messages: Message[], model = 'claude-opus-5') => (p.toBody(req({ model, messages })).messages as any[]).map((m) => m.role);
  const u = (text: string, meta?: Message['meta']): Message => ({ role: 'user', content: [{ type: 'text', text }], ...(meta ? { meta } : {}) });
  const a: Message = { role: 'assistant', content: [{ type: 'text', text: 'ok' }] };
  const reminder = u('budget at 80%', { kind: 'reminder' });
  // After a user turn, last → native system message.
  assert.deepEqual(roles([u('task'), a, u('go on'), reminder]), ['user', 'assistant', 'user', 'system']);
  const body: any = p.toBody(req({ messages: [u('task'), a, u('go on'), reminder] }));
  assert.equal(body.messages[3].content, 'budget at 80%');
  // Directly after an assistant turn (not allowed) or followed by a user turn (not allowed) → stays a user message.
  assert.deepEqual(roles([u('task'), a, reminder]), ['user', 'assistant', 'user']);
  assert.deepEqual(roles([u('task'), reminder, u('more')]), ['user', 'user', 'user']);
  // Followed by an assistant turn → allowed.
  assert.deepEqual(roles([u('task'), reminder, a]), ['user', 'system', 'assistant']);
  // Never messages[0]; a role:system message that can't be placed falls back to <system-reminder> text.
  const sys: Message = { role: 'system', content: [{ type: 'text', text: 'mode' }] };
  const fb: any = p.toBody(req({ messages: [u('task'), a, sys] }));
  assert.equal(fb.messages[2].role, 'user');
  assert.match(fb.messages[2].content[0].text, /system-reminder/);
  assert.deepEqual(roles([reminder, a]), ['user', 'assistant']);
  // Unsupported model (Sonnet 5) → no native system messages.
  assert.deepEqual(roles([u('task'), a, u('go on'), reminder], 'claude-sonnet-5'), ['user', 'assistant', 'user', 'user']);
});

test('Anthropic countTokens keeps beta-gated fields on the beta endpoint and drops fallbacks', async () => {
  const calls: Array<{ api: string; body: any }> = [];
  const client: any = {
    messages: { countTokens: async (body: any) => (calls.push({ api: 'messages', body }), { input_tokens: 1 }) },
    beta: { messages: { countTokens: async (body: any) => (calls.push({ api: 'beta', body }), { input_tokens: 2 }) } },
  };
  const p = new AnthropicProvider({ client });
  assert.equal(await p.countTokens(req({ messages: [convo[0]] })), 1, 'fallbacks-only → stable endpoint');
  assert.equal(calls[0].body.fallbacks, undefined);
  assert.equal(calls[0].body.betas, undefined);
  assert.equal(await p.countTokens(req({ messages: [convo[0]], providerOptions: { betas: ['context-management-2025-06-27'], context_management: { edits: [] } } })), 2);
  assert.deepEqual(calls[1].body.betas, ['context-management-2025-06-27']);
  assert.ok(calls[1].body.context_management);
  assert.equal(calls[1].body.fallbacks, undefined);
});

test('OpenAI-compatible: a reasoning-only assistant turn is sent with content "" (null needs tool_calls)', () => {
  const body: any = new OpenAICompatibleProvider().toBody({ model: 'gpt-5', system: [], tools: [], messages: [
    { role: 'user', content: [{ type: 'text', text: 'q' }] },
    { role: 'assistant', content: [{ type: 'thinking', text: 'long reasoning cut by max_tokens' }] },
    { role: 'user', content: [{ type: 'text', text: 'continue' }] },
  ] });
  assert.deepEqual(body.messages[1], { role: 'assistant', content: '' });
  const withTools: any = new OpenAICompatibleProvider().toBody(req({ model: 'gpt-5' }));
  assert.equal(withTools.messages.find((m: any) => m.role === 'assistant').content, 'reading');
});
test('OpenAI-compatible toBody: a reasoning-only assistant turn is sent with empty content, not null', () => {
  // Gemma via Ollama hit max_tokens while thinking; content: null with no tool_calls → 400 "invalid message content type: <nil>".
  const body: any = new OpenAICompatibleProvider().toBody(
    req({
      model: 'gemma',
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'go' }] },
        { role: 'assistant', content: [{ type: 'thinking', text: 'long deliberation…' }] },
        { role: 'user', content: [{ type: 'text', text: 'continue' }] },
      ],
    }),
  );
  const asst = body.messages.find((m: any) => m.role === 'assistant');
  assert.equal(asst.content, '');
  assert.equal(asst.tool_calls, undefined);
  // With tool calls, null stays (the documented OpenAI shape).
  const withCalls: any = new OpenAICompatibleProvider().toBody(
    req({ model: 'gpt-5', messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }, { role: 'assistant', content: [{ type: 'thinking', text: 'x' }, { type: 'tool_call', id: 'k', name: 'read', input: {} }] }] }),
  );
  assert.equal(withCalls.messages.find((m: any) => m.role === 'assistant').content, null);
});
test('OpenAI-compatible: an undici headers timeout is reported with its cause and the fix', async () => {
  const cause = Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' });
  const fake = { chat: { completions: { create: async () => { throw Object.assign(new Error('Connection error.'), { cause: Object.assign(new TypeError('fetch failed'), { cause }) }); } } } };
  await assert.rejects(new OpenAICompatibleProvider({ client: fake }).generate(req({ model: 'qwen' })), (e: any) => {
    assert.match(e.message, /300 s fetch headersTimeout/);
    assert.match(e.message, /model\.stream: true/);
    assert.equal(e.code, 'UND_ERR_HEADERS_TIMEOUT');
    return true;
  });
  // Other errors pass through untouched.
  const other = new Error('boom');
  await assert.rejects(new OpenAICompatibleProvider({ client: { chat: { completions: { create: async () => { throw other; } } } } }).generate(req({ model: 'q' })), (e) => e === other);
});
