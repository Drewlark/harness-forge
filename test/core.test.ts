import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session, runAgent, startAgent, fitOutput, validateTranscript } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { fsTools } from '../src/tools/fs.ts';
import { searchTools } from '../src/tools/search.ts';
import { validate, s } from '../src/core/schema.ts';
import { HookBus } from '../src/core/hooks.ts';
import type { AgentEvent, Tool } from '../src/core/types.ts';

test('schema builder + validator', () => {
  const schema = s.object({ path: s.string(), n: s.optional(s.integer(undefined, { minimum: 1 })) });
  assert.deepEqual(validate(schema, { path: 'a' }), []);
  assert.equal(validate(schema, { n: 0 }).length, 2);
  assert.match(validate(schema, { path: 'a', x: 1 })[0].message, /unexpected property/);
});

test('loop: tool call → result → final answer', async () => {
  const env = new MemoryEnvironment({ 'hello.txt': 'hi there\n' });
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'read', input: { path: 'hello.txt' } }] },
    (req) => {
      const last = req.messages[req.messages.length - 1];
      const r = last.content.find((p) => p.type === 'tool_result');
      assert.ok(r && r.type === 'tool_result');
      assert.match(String(r.content), /hi there/);
      return { text: 'The file says hi there.' };
    },
  ]);
  const result = await runAgent({ provider, model: 'test', env, tools: fsTools() }, 'What does hello.txt say?');
  assert.equal(result.status, 'completed');
  assert.equal(result.finalText, 'The file says hi there.');
  assert.equal(result.turns, 2);
  assert.equal(result.usage.toolCalls, 1);
});

test('edit requires read first and detects ambiguity', async () => {
  const env = new MemoryEnvironment({ 'a.ts': 'x = 1\nx = 1\n' });
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'edit', input: { path: 'a.ts', old_string: 'x = 1', new_string: 'x = 2' } }] },
    { toolCalls: [{ name: 'read', input: { path: 'a.ts' } }] },
    { toolCalls: [{ name: 'edit', input: { path: 'a.ts', old_string: 'x = 1', new_string: 'x = 2' } }] },
    { toolCalls: [{ name: 'edit', input: { path: 'a.ts', old_string: 'x = 1', new_string: 'x = 2', replace_all: true } }] },
    { text: 'done' },
  ]);
  const ends: AgentEvent[] = [];
  const result = await runAgent({ provider, model: 't', env, tools: fsTools(), sinks: [(e) => e.type === 'tool.end' && ends.push(e)] }, 'go');
  assert.equal(result.status, 'completed');
  const msgs = ends.map((e) => (e.type === 'tool.end' ? String(e.result.content) : ''));
  assert.match(msgs[0], /must read/);
  assert.match(msgs[2], /matches 2 locations/);
  assert.match(msgs[3], /2 replacements/);
  assert.equal(await env.readFile('a.ts'), 'x = 2\nx = 2\n');
});

test('invalid tool input is returned as a correctable error', async () => {
  const env = new MemoryEnvironment();
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'read', input: { file: 'x' } }] }, { text: 'ok' }]);
  const session = new Session({ provider, model: 't', env, tools: fsTools() });
  await session.run('go');
  const tr = session.messages()[2].content[0];
  assert.equal(tr.type, 'tool_result');
  assert.match(String((tr as any).content), /missing required property "path"/);
});

test('stop hook can block stopping and feed back a reason', async () => {
  const env = new MemoryEnvironment();
  const provider = new ScriptedProvider([{ text: 'I am done' }, { text: 'Now really done' }]);
  let blocks = 0;
  const result = await runAgent(
    {
      provider,
      model: 't',
      env,
      hooks: [
        {
          event: 'stop',
          handler: () => {
            if (blocks++ === 0) return { decision: 'block', reason: 'tests are failing' };
          },
        },
      ],
    },
    'go',
  );
  assert.equal(result.status, 'completed');
  assert.equal(result.finalText, 'Now really done');
  const second = provider.requests[1].messages;
  const fb = second[second.length - 1];
  assert.match(JSON.stringify(fb.content), /tests are failing/);
});

test('tool.call deny short-circuits and ask routes to permission resolver', async () => {
  const env = new MemoryEnvironment({ 'f.txt': 'x' });
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'read', input: { path: 'f.txt' } }, { name: 'write', input: { path: 'g.txt', content: 'y' } }] },
    { text: 'end' },
  ]);
  const asked: string[] = [];
  const result = await runAgent(
    {
      provider,
      model: 't',
      env,
      tools: fsTools(),
      hooks: [
        { event: 'tool.call', matcher: 'write', handler: () => ({ decision: 'ask', reason: 'writes need approval' }) },
        { event: 'tool.call', matcher: 'read', handler: () => ({ decision: 'deny', reason: 'no reading today' }) },
      ],
      permissions: async (call) => {
        asked.push(call.name);
        return { decision: 'allow' };
      },
    },
    'go',
  );
  assert.equal(result.status, 'completed');
  assert.deepEqual(asked, ['write']);
  assert.equal(await env.readFile('g.txt'), 'y');
  const results = provider.requests[1].messages.at(-1)!.content;
  assert.match(JSON.stringify(results[0]), /no reading today/);
});

test('hook bus ordering, mutation chaining, and failMode', async () => {
  const bus = new HookBus();
  const order: string[] = [];
  bus.on('tool.call', () => { order.push('b'); return { updatedInput: { v: 2 } }; }, { priority: 20 });
  bus.on('tool.call', (e) => { order.push('a'); assert.deepEqual(e.payload.call.input, { v: 1 }); }, { priority: 10 });
  bus.on('tool.call', (e) => { order.push('c'); assert.deepEqual(e.payload.call.input, { v: 2 }); throw new Error('boom'); }, { priority: 30, failMode: 'closed' });
  bus.on('tool.call', () => { order.push('d'); }, { priority: 40 });
  const r = await bus.run('tool.call', { call: { id: '1', name: 'x', input: { v: 1 } } }, {} as any);
  assert.deepEqual(order, ['a', 'b', 'c']);
  assert.equal(r.decision, 'deny');
});

test('parallel-safe tools run concurrently, results keep order', async () => {
  const env = new MemoryEnvironment({ 'a.txt': 'A', 'b.txt': 'B', 'c.txt': 'C' });
  const provider = new ScriptedProvider([
    { toolCalls: ['a', 'b', 'c'].map((f) => ({ name: 'read', input: { path: `${f}.txt` } })) },
    { text: 'ok' },
  ]);
  await runAgent({ provider, model: 't', env, tools: fsTools() }, 'go');
  const parts = provider.requests[1].messages.at(-1)!.content;
  assert.equal(parts.length, 3);
  assert.deepEqual(parts.map((p) => /\t(\w)/.exec(String((p as any).content))![1]), ['A', 'B', 'C']);
});

test('steer messages are delivered at the next boundary', async () => {
  const env = new MemoryEnvironment({ 'a.txt': 'A' });
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'read', input: { path: 'a.txt' } }] }, { text: 'fin' }]);
  const h = startAgent({ provider, model: 't', env, tools: fsTools() }, 'go');
  h.session.steer('also check b.txt');
  const res = await h.result;
  assert.equal(res.status, 'completed');
  assert.match(JSON.stringify(provider.requests[0].messages), /also check b.txt/);
});

test('glob and grep fallback work in memory env', async () => {
  const env = new MemoryEnvironment({ 'src/a.ts': 'export const foo = 1\n', 'src/b.js': 'foo()\n', 'README.md': 'nothing' });
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'glob', input: { pattern: '**/*.ts' } }, { name: 'grep', input: { pattern: 'foo', files_only: true } }] },
    { text: 'ok' },
  ]);
  await runAgent({ provider, model: 't', env, tools: searchTools() }, 'go');
  const parts = provider.requests[1].messages.at(-1)!.content as any[];
  assert.equal(parts[0].content, 'src/a.ts');
  assert.deepEqual(parts[1].content.split('\n').sort(), ['src/a.ts', 'src/b.js']);
});

test('max turns and structured output enforcement', async () => {
  const env = new MemoryEnvironment();
  const provider = new ScriptedProvider([{ text: 'not json' }, { text: '```json\n{"answer": 42}\n```' }]);
  const r = await runAgent({ provider, model: 't', env, outputSchema: s.object({ answer: s.integer() }) }, 'q');
  assert.equal(r.status, 'completed');
  assert.deepEqual(r.output, { answer: 42 });

  const loop = new ScriptedProvider([{ toolCalls: [{ name: 'ls', input: {} }] }], { onExhausted: 'repeat-last' });
  const r2 = await runAgent({ provider: loop, model: 't', env: new MemoryEnvironment({ x: '1' }), tools: fsTools(), maxTurns: 3 }, 'q');
  assert.equal(r2.status, 'max_turns');
});

test('fitOutput lowers max tokens to what fits in a small window and leaves large windows alone', () => {
  const req = { model: 'm', system: [], messages: [], tools: [] };
  assert.equal(fitOutput(req, { contextWindow: 16_384, maxOutputTokens: 16_000 }, 10_000).maxTokens, 16_384 - 10_000 - 820);
  assert.equal(fitOutput(req, { contextWindow: 16_384, maxOutputTokens: 16_000 }, 16_300).maxTokens, 256);
  assert.equal(fitOutput(req, { contextWindow: 1_000_000, maxOutputTokens: 128_000 }, 900_000).maxTokens, undefined);
  assert.equal(fitOutput({ ...req, maxTokens: 500 }, { contextWindow: 16_384, maxOutputTokens: 16_000 }, 10_000).maxTokens, 500);
});

test('a nearly full small window forces an epoch transition before the call, and the request carries the room left', async () => {
  const forced: Array<string | undefined> = [];
  const context = {
    name: 'test-reset',
    async maybeTransition(state: { force?: string }) {
      forced.push(state.force);
      return state.force ? { seed: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Continue the task.' }] }], reason: 'test' } : null;
    },
  };
  const provider = new ScriptedProvider([{ text: 'done' }], { capabilities: { contextWindow: 4096, maxOutputTokens: 4096 } });
  const result = await runAgent({ provider, model: 'local', env: new MemoryEnvironment({}), tools: [], context }, 'word '.repeat(2600));
  assert.equal(result.status, 'completed');
  assert.ok(forced.includes('output_room'), `forced: ${forced}`);
  const sent = provider.requests[0];
  assert.equal(JSON.stringify(sent.messages).includes('word word'), false);
  assert.ok(sent.maxTokens !== undefined && sent.maxTokens > 3000 && sent.maxTokens < 4096, `maxTokens ${sent.maxTokens}`);
});

const recTool = (name: string, ran: string[]): Tool => ({ name, description: name, inputSchema: { type: 'object', properties: {} }, async execute() { ran.push(name); return 'ok'; } });

test('tool.call deny + stopSession denies the call and stops', async () => {
  const ran: string[] = [];
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'rm', input: {} }] }, { text: 'done' }]);
  const r = await runAgent({
    provider, model: 't', env: new MemoryEnvironment(), tools: [recTool('rm', ran)],
    hooks: [{ event: 'tool.call', tier: 'policy', handler: () => ({ decision: 'deny', reason: 'dangerous', stopSession: { reason: 'kill switch' } }) }],
  }, 'go');
  assert.deepEqual(ran, []);
  assert.equal(r.status, 'stopped');
});

test('stopSession from a model.response hook answers that response\'s tool calls without running them', async () => {
  const ran: string[] = [];
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'deploy', input: {} }] }, { text: 'done' }]);
  const s = new Session({
    provider, model: 't', env: new MemoryEnvironment(), tools: [recTool('deploy', ran)],
    hooks: [{ event: 'model.response', handler: () => ({ stopSession: { reason: 'budget exhausted', status: 'budget_exceeded' } }) }],
  });
  const r = await s.run('go');
  assert.deepEqual(ran, []);
  assert.equal(r.status, 'budget_exceeded');
  assert.equal(s.messages().at(-1)!.role, 'user');
  assert.deepEqual(validateTranscript(s.messages()), []);
});

test('max_tokens continuations accumulate final text and structured output', async () => {
  const provider = new ScriptedProvider([{ text: '{"items": [1, 2,', stopReason: 'max_tokens' }, { text: ' 3]}' }]);
  const r = await runAgent({ provider, model: 't', env: new MemoryEnvironment(), outputSchema: s.object({ items: s.array(s.integer()) }) }, 'json');
  assert.equal(r.finalText, '{"items": [1, 2, 3]}');
  assert.deepEqual(r.output, { items: [1, 2, 3] });
});

test('output-schema retries do not count as stop attempts; exhausting them is an error', async () => {
  const seen: number[] = [];
  const schema = s.object({ ok: s.boolean() });
  const provider = new ScriptedProvider([{ text: 'prose' }, { text: '{"ok": true}' }]);
  await runAgent({ provider, model: 't', env: new MemoryEnvironment(), outputSchema: schema, hooks: [{ event: 'stop', handler: ({ payload }) => void seen.push(payload.stopAttempts) }] }, 'go');
  assert.deepEqual(seen, [1]);

  const never = new ScriptedProvider([{ text: 'never json' }], { onExhausted: 'repeat-last' });
  const r = await runAgent({ provider: never, model: 't', env: new MemoryEnvironment(), outputSchema: schema }, 'go');
  assert.equal(r.status, 'error');
  assert.match(r.reason ?? '', /outputSchema/);
});

test('an empty context_overflow response starts a new epoch instead of counting as empty', async () => {
  const overflow = { content: [], stopReason: 'context_overflow' as const, model: 't', usage: { inputTokens: 0, outputTokens: 0 } };
  const provider = new ScriptedProvider([overflow, overflow, { text: 'done' }]);
  const context = { name: 'reset', async maybeTransition(st: { force?: string }) { return st.force ? { seed: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'go on' }] }], reason: 'r' } : null; } };
  const r = await runAgent({ provider, model: 't', env: new MemoryEnvironment(), context }, 'go');
  assert.equal(r.status, 'completed');
  assert.equal(r.epochs, 3);
});

test('Message[] input: the first plain-text user message is the task', async () => {
  const s = new Session({ provider: new ScriptedProvider([{ text: 'done' }]), model: 't', env: new MemoryEnvironment() });
  await s.run([{ role: 'user', content: [{ type: 'text', text: 'THE TASK' }] }]);
  assert.equal(s.messages()[0].meta?.kind, 'prompt');
  assert.deepEqual(s.state.get('context.userMessages'), ['THE TASK']);
});

test('the token estimate after an empty response counts the next appended message', async () => {
  const tokens: number[] = [];
  const provider = new ScriptedProvider([{ content: [], stopReason: 'end_turn', model: 't', usage: { inputTokens: 100, outputTokens: 0 } }, { text: 'done' }]);
  const s = new Session({
    provider, model: 't', env: new MemoryEnvironment(),
    hooks: [
      { event: 'model.response', handler: ({ session }) => void (session.turn === 1 && session.steer('x'.repeat(35_000))) },
      { event: 'model.request', handler: ({ session }) => void tokens.push(session.contextUsage().tokens) },
    ],
  });
  await s.run('go');
  assert.ok(tokens[1] > 10_000, `estimate ${tokens[1]}`);
});
test('max_tokens with only reasoning gets an act-now nudge, not "continue where you left off"', async () => {
  const env = new MemoryEnvironment();
  const seen: string[] = [];
  const provider = new ScriptedProvider([
    () => ({ content: [{ type: 'thinking', text: 'deliberating…' }], stopReason: 'max_tokens', usage: { inputTokens: 1, outputTokens: 1 } }) as any,
    (r) => {
      seen.push(JSON.stringify(r.messages.at(-1)));
      return { text: 'partial answ', stopReason: 'max_tokens' };
    },
    (r) => {
      seen.push(JSON.stringify(r.messages.at(-1)));
      return { text: 'er' };
    },
  ]);
  const result = await runAgent({ provider, model: 't', env, tools: fsTools() }, 'go');
  assert.equal(result.status, 'completed');
  assert.match(seen[0], /used the whole output limit on reasoning/);
  assert.doesNotMatch(seen[0], /Continue exactly where you left off/);
  assert.match(seen[1], /Continue exactly where you left off/, 'visible partial text still gets the plain continuation');
});

test('follow-up run() on the same session: transcript continues, setup once, maxTurns per run', async () => {
  let setups = 0;
  const starts: AgentEvent[] = [];
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'ls', input: {} }] },
    { text: 'first' },
    { toolCalls: [{ name: 'ls', input: {} }] },
    { text: 'second' },
  ]);
  const session = new Session({ provider, model: 't', env: new MemoryEnvironment({ 'a.txt': 'x' }), tools: fsTools(), maxTurns: 2, plugins: [{ name: 'count', setup() { setups++; } }], sinks: [(e) => e.type === 'session.start' && starts.push(e)] });
  const r1 = await session.run('one');
  const r2 = await session.run('two');
  assert.equal(r1.status, 'completed');
  assert.equal(r2.status, 'completed', 'the second run has its own maxTurns allowance');
  assert.equal(r2.finalText, 'second');
  assert.equal(setups, 1);
  assert.equal(starts.length, 1);
  const texts = provider.requests.at(-1)!.messages.flatMap((m) => m.content.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text));
  assert.ok(texts.includes('one') && texts.includes('first') && texts.includes('two'));
});

test('abort() interrupts the current run only: a follow-up run continues the conversation', async () => {
  let session!: Session;
  const provider = new ScriptedProvider([
    () => {
      session.abort('user interrupt');
      return { toolCalls: [{ name: 'ls', input: {} }] };
    },
    { text: 'continuing' },
  ]);
  session = new Session({ provider, model: 't', env: new MemoryEnvironment({ 'a.txt': 'x' }), tools: fsTools() });
  const r1 = await session.run('start');
  assert.equal(r1.status, 'aborted');
  const r2 = await session.run('go on');
  assert.equal(r2.status, 'completed');
  assert.equal(r2.finalText, 'continuing');
  assert.deepEqual(validateTranscript(provider.requests.at(-1)!.messages), [], 'the interrupted tool call is paired before the next request');
});
