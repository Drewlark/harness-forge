import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session, runAgent, startAgent } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { fsTools } from '../src/tools/fs.ts';
import { searchTools } from '../src/tools/search.ts';
import { validate, s } from '../src/core/schema.ts';
import { HookBus } from '../src/core/hooks.ts';
import { costOf } from '../src/core/util.ts';
import type { AgentEvent } from '../src/core/types.ts';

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

test('a reply with only reasoning is not a final answer: the loop nudges, then gives up after repeated empties', async () => {
  const reasoningOnly = { id: 'm', model: 't', content: [{ type: 'thinking' as const, text: "Let's inspect the repository." }], stopReason: 'end_turn' as const, usage: { inputTokens: 10, outputTokens: 5 } };
  const env = new MemoryEnvironment({ 'a.txt': 'hello' });
  const provider = new ScriptedProvider([reasoningOnly, { toolCalls: [{ name: 'read', input: { path: 'a.txt' } }] }, { text: 'It says hello.' }]);
  const r = await runAgent({ provider, model: 't', env, tools: fsTools() }, 'what does a.txt say?');
  assert.equal(r.status, 'completed');
  assert.equal(r.finalText, 'It says hello.');
  assert.match(JSON.stringify(provider.requests[1].messages), /last response was empty/);

  const stubborn = new ScriptedProvider([reasoningOnly], { onExhausted: 'repeat-last' });
  const r2 = await runAgent({ provider: stubborn, model: 't', env, tools: fsTools() }, 'go');
  assert.equal(r2.status, 'error');
  assert.match(r2.reason ?? '', /consecutive empty responses/);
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

test('tool.call block is treated as deny, including on the policy re-check of rewritten input', async () => {
  const env = new MemoryEnvironment();
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'write', input: { path: 'a.txt', content: 'x' } }, { name: 'write', input: { path: 'b.txt', content: 'x' } }] },
    { text: 'end' },
  ]);
  const r = await runAgent(
    {
      provider,
      model: 't',
      env,
      tools: fsTools(),
      hooks: [
        { event: 'tool.call', name: 'test:block-a', tier: 'policy', handler: ({ payload }) => ((payload.call.input as any).path === 'a.txt' ? { decision: 'block', reason: 'a is off limits' } : undefined) },
        // b.txt is rewritten to c.txt; the policy re-check blocks the rewritten input.
        { event: 'tool.call', name: 'test:rewrite', handler: ({ payload }) => ((payload.call.input as any).path === 'b.txt' ? { updatedInput: { path: 'c.txt', content: 'x' } } : undefined) },
        { event: 'tool.call', name: 'test:block-c', tier: 'policy', priority: 200, handler: ({ payload }) => ((payload.call.input as any).path === 'c.txt' ? { decision: 'block', reason: 'c is off limits' } : undefined) },
      ],
    },
    'go',
  );
  assert.equal(r.status, 'completed');
  assert.equal(await env.exists('a.txt'), false);
  assert.equal(await env.exists('c.txt'), false);
  const results = JSON.stringify(provider.requests[1].messages.at(-1)!.content);
  assert.match(results, /Permission denied for write: a is off limits/);
  assert.match(results, /Permission denied for write: c is off limits/);
});

test('a fail-closed policy hook that throws on a loop event stops the session; ordinary returns do not', async () => {
  for (const event of ['session.start', 'turn.start', 'turn.end', 'model.request', 'model.response'] as const) {
    const provider = new ScriptedProvider([{ text: 'done' }]);
    const r = await runAgent(
      { provider, model: 't', env: new MemoryEnvironment(), hooks: [{ event, name: 'test:broken-policy', tier: 'policy', handler: () => { throw new Error('policy store unreachable'); } }] },
      'go',
    );
    assert.equal(r.status, 'error', event);
    assert.match(r.reason ?? '', new RegExp(`${event.replace('.', '\\.')} policy failed: hook test:broken-policy failed closed: policy store unreachable`));
  }
  // An observer that throws (fail-open by tier) and a policy hook that returns 'block' normally do not stop the run.
  const r2 = await runAgent(
    {
      provider: new ScriptedProvider([{ text: 'done' }]),
      model: 't',
      env: new MemoryEnvironment(),
      hooks: [
        { event: 'turn.start', tier: 'observer', handler: () => { throw new Error('ignored'); } },
        { event: 'turn.start', tier: 'policy', handler: () => ({ decision: 'block', reason: 'not a failure' }) },
        { event: 'model.request', tier: 'transform', handler: () => { throw new Error('fail-open transform'); } },
      ],
    },
    'go',
  );
  assert.equal(r2.status, 'completed');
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

test('costOf prices by exact id, then longest prefix, with tiered long-prompt pricing', () => {
  const u = { inputTokens: 1_000_000, outputTokens: 1_000_000 };
  assert.equal(costOf('claude-opus-5', u), 30);
  assert.equal(costOf('claude-opus-5-5', u), 24, 'Opus 5.5 must not fall through to Opus 5 pricing');
  assert.equal(costOf('claude-opus-5-5-preview', u), 24, 'longest prefix wins');
  assert.equal(costOf('claude-haiku-5-5', { inputTokens: 50_000, outputTokens: 0 }), 0.005);
  assert.equal(costOf('claude-haiku-5-5', { inputTokens: 200_000, outputTokens: 0 }), 0.1, 'prompts over 100K tokens cost 5x');
  assert.equal(costOf('unknown-model', u), 0);
});

test('structured output that never validates ends with status error, not completed', async () => {
  const provider = new ScriptedProvider([{ text: 'still not json' }], { onExhausted: 'repeat-last' });
  let stopHookRan = false;
  const r = await runAgent(
    { provider, model: 't', env: new MemoryEnvironment(), outputSchema: s.object({ answer: s.integer() }), hooks: [{ event: 'stop', handler: () => void (stopHookRan = true) }] },
    'q',
  );
  assert.equal(r.status, 'error');
  assert.equal(r.output, undefined);
  assert.match(r.reason ?? '', /outputSchema after 5 corrections/);
  assert.equal(provider.callCount, 6, 'first answer + 5 corrections');
  assert.equal(stopHookRan, false);
});
