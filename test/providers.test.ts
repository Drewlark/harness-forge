import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AnthropicProvider } from '../src/providers/anthropic.ts';
import { OpenAICompatibleProvider } from '../src/providers/openai-compatible.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { retry, fallback, recorder, responseCache, router, isRetryable } from '../src/providers/middleware.ts';
import type { ModelRequest, Message } from '../src/core/types.ts';
import { costOf } from '../src/core/util.ts';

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

test('Anthropic toBody follows each model\'s rules for disabling thinking and forcing tools', () => {
  const p = new AnthropicProvider();
  const body = (model: string, over: Partial<ModelRequest> = {}): any => p.toBody(req({ model, ...over }));
  const off = (effort?: 'low' | 'high' | 'max') => ({ reasoning: { enabled: false, ...(effort ? { effort } : {}) } });

  assert.deepEqual(body('claude-opus-5', off('high')).thinking, { type: 'disabled' });
  assert.equal(body('claude-opus-5', off('max')).thinking, undefined, 'Opus 5 rejects disabled thinking above high effort');
  assert.equal(body('claude-opus-5-5', off('low')).thinking, undefined, 'Opus 5.5 thinking cannot be disabled');
  assert.equal(body('claude-fable-5-1', off()).thinking, undefined);
  assert.deepEqual(body('claude-sonnet-5-5', off('low')).thinking, { type: 'between_tools' });
  assert.equal(body('claude-sonnet-5-5', off('max')).thinking, undefined);
  assert.deepEqual(body('claude-sonnet-4-6', off()).thinking, { type: 'disabled' });

  assert.deepEqual(body('claude-opus-5', { toolChoice: 'required' }).tool_choice, { type: 'any' });
  for (const m of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1']) {
    assert.deepEqual(body(m, { toolChoice: 'required' }).tool_choice, { type: 'auto' }, `${m} rejects forced tool choice`);
    assert.deepEqual(body(m, { toolChoice: { name: 'read' } }).tool_choice, { type: 'auto' });
    assert.deepEqual(body(m, { toolChoice: 'none' }).tool_choice, { type: 'none' });
  }
  assert.equal(body('claude-opus-5-5').fallbacks, 'default');
  assert.equal(body('claude-haiku-5-5').fallbacks, undefined);
  assert.equal(p.capabilities('claude-haiku-5-5').contextWindow, 1_000_000);
  assert.equal(p.capabilities('claude-sonnet-5-5').midConversationSystem, true);
  assert.equal(p.capabilities('claude-sonnet-5').midConversationSystem, undefined);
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

test('OpenAI-compatible: OpenRouter cost passes through and reasoning_details round-trip', async () => {
  const details = [{ type: 'reasoning.encrypted', data: 'opaque-blob' }];
  const fake = { chat: { completions: { create: async () => ({ id: 'c', model: 'anthropic/claude-haiku-5.5', choices: [{ finish_reason: 'tool_calls', message: { content: null, reasoning: 'plan', reasoning_details: details, tool_calls: [{ id: 'k', function: { name: 'bash', arguments: '{}' } }] } }], usage: { prompt_tokens: 100, completion_tokens: 10, cost: 0.00042 } }) } } };
  const p = new OpenAICompatibleProvider({ client: fake });
  const r = await p.generate(req({ model: 'anthropic/claude-haiku-5.5' }));
  assert.equal(r.usage.costUsd, 0.00042);
  assert.equal(costOf('anthropic/claude-haiku-5.5', r.usage), 0.00042, 'reported cost beats the price table (which has no entry for this id)');
  assert.deepEqual(r.content[0], { type: 'thinking', text: 'plan' });
  const body: any = p.toBody(req({ messages: [{ role: 'user', content: [{ type: 'text', text: 'go' }] }, { role: 'assistant', content: r.content }] }));
  assert.deepEqual(body.messages.at(-1).reasoning_details, details);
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

test('OpenAI-compatible: a generation reported as failed (finish_reason "error") is a retryable error, not an empty answer', async () => {
  let calls = 0;
  const fake = {
    chat: {
      completions: {
        create: async () =>
          ++calls === 1
            ? { id: 'e', model: 'm', choices: [{ finish_reason: 'error', error: { message: 'upstream 502' }, message: { content: '', reasoning: 'We need' } }], usage: { prompt_tokens: 900, completion_tokens: 4, cost: 0 } }
            : { id: 'c', model: 'm', choices: [{ finish_reason: 'stop', message: { content: 'hello' } }], usage: { prompt_tokens: 900, completion_tokens: 2, cost: 0.0001 } },
      },
    },
  };
  const p = new OpenAICompatibleProvider({ client: fake });
  await assert.rejects(p.generate(req({ model: 'm' })), (e: any) => e.status === 502 && /failed generation.*upstream 502/.test(e.message) && isRetryable(e));
  const r = await retry({ baseDelayMs: 1 })(req({ model: 'm' }), (q) => p.generate(q));
  assert.equal(r.content.find((c) => c.type === 'text')?.text, 'hello');
});

