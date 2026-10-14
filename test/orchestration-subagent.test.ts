import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session, runAgent } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { fsTools } from '../src/tools/fs.ts';
import { BudgetPool, budgetGovernor } from '../src/autonomy/budget.ts';
import { s } from '../src/core/schema.ts';
import { CarvedBudgetPool, Semaphore, carvePool, isSubagentTool, spawnSubagent, subagentTool, subagentToolsPerAgent, type SubagentDefinition } from '../src/orchestration/index.ts';
import type { AgentEvent, ModelRequest, ToolResultPart } from '../src/core/types.ts';

function lastToolResult(req: ModelRequest): ToolResultPart {
  const last = req.messages[req.messages.length - 1];
  const r = last.content.find((p) => p.type === 'tool_result');
  assert.ok(r && r.type === 'tool_result', 'expected a tool_result in the last message');
  return r;
}

test('subagent: condensed result with full text spilled to .harness/subagents', async () => {
  const env = new MemoryEnvironment();
  const longReport = 'FINDING '.repeat(3000); // 24k chars ≫ 2000 tokens
  const child = new ScriptedProvider([{ text: longReport }]);
  const def: SubagentDefinition = { name: 'researcher', description: 'Reads things', system: 'You research.', tools: fsTools(), readOnly: true, provider: child };
  let seen = '';
  const parent = new ScriptedProvider([
    { toolCalls: [{ name: 'task', input: { agent: 'researcher', task: 'Survey the repo and report findings.' } }] },
    (req) => {
      seen = String(lastToolResult(req).content);
      return { text: 'done' };
    },
  ]);
  const events: AgentEvent[] = [];
  const result = await runAgent({ name: 'lead', provider: parent, model: 'm', env, tools: [subagentTool([def])], sinks: [(e) => events.push(e)] }, 'go');
  assert.equal(result.status, 'completed');
  assert.ok(seen.length < 8000, `condensed result should be capped, got ${seen.length}`);
  const m = seen.match(/\.harness\/subagents\/[\w-]+\.md/);
  assert.ok(m, 'spill path is reported to the parent');
  const spilled = await env.readFile(m![0]);
  assert.ok(spilled.includes(longReport), 'full report is spilled');
  assert.match(spilled, /Survey the repo/);
  // The child saw only its brief (fresh context) plus the framing block.
  assert.equal(child.requests[0].messages.length, 1);
  assert.match(JSON.stringify(child.requests[0].messages[0].content), /Survey the repo/);
  assert.match(child.requests[0].system.map((b) => b.text).join('\n'), /You are a subagent/);
  // Events: custom start/end on the parent + child events bubbled with the child agentPath.
  const start = events.find((e) => e.type === 'custom' && e.name === 'subagent.start');
  const end = events.find((e) => e.type === 'custom' && e.name === 'subagent.end');
  assert.ok(start && end);
  const childEvent = events.find((e) => e.type === 'model.response' && e.agentPath.length === 2);
  assert.ok(childEvent, 'child model.response bubbled to parent sinks');
  assert.deepEqual(childEvent!.agentPath, ['lead', 'researcher#1']);
});

test('subagent: read-only filtering and parallel-safety annotation', async () => {
  const env = new MemoryEnvironment({ 'a.txt': 'hello' });
  const child = new ScriptedProvider([{ text: 'ok' }]);
  const ro: SubagentDefinition = { name: 'explorer', description: 'x', system: 'x', tools: fsTools(), readOnly: true, provider: child };
  const rw: SubagentDefinition = { name: 'writer', description: 'y', system: 'y', tools: fsTools(), provider: child };
  const roTool = subagentTool([ro]);
  const mixedTool = subagentTool([ro, rw]);
  assert.equal(roTool.annotations?.parallelSafe, true);
  assert.equal(mixedTool.annotations?.parallelSafe, false);
  assert.ok(isSubagentTool(roTool));
  const perAgent = subagentToolsPerAgent([ro, rw]);
  assert.deepEqual(perAgent.map((t) => [t.name, t.annotations?.parallelSafe]), [
    ['task_explorer', true],
    ['task_writer', false],
  ]);

  const root = new Session({ name: 'root', provider: new ScriptedProvider([]), model: 'm', env });
  const r = await spawnSubagent(root, ro, 'look around');
  assert.equal(r.status, 'completed');
  const names = child.requests[0].tools.map((t) => t.name).sort();
  assert.deepEqual(names, ['ls', 'read']);
  assert.deepEqual(r.agentPath, ['root', 'explorer#1']);
});

test('subagent: depth limit refuses spawning and hides delegation at the limit', async () => {
  const env = new MemoryEnvironment();
  const child = new ScriptedProvider([{ text: 'child done' }]);
  const defs: SubagentDefinition[] = [{ name: 'helper', description: 'h', system: 'h', tools: [], provider: child }];
  const tool = subagentTool(defs, { maxDepth: 1 });
  defs[0].tools = [tool]; // the child could delegate further
  const root = new Session({ name: 'root', provider: new ScriptedProvider([]), model: 'm', env, tools: [tool] });

  const ok = await spawnSubagent(root, defs[0], 'do it', { maxDepth: 1 });
  assert.equal(ok.started, true);
  assert.equal(child.requests[0].tools.length, 0, 'task tool hidden from a child at the depth limit');

  const depth1 = new Session({ name: 'mid', provider: new ScriptedProvider([]), model: 'm', env, parent: { session: root, name: 'mid' } });
  assert.equal(depth1.depth, 1);
  const refused = await spawnSubagent(depth1, defs[0], 'deeper', { maxDepth: 1 });
  assert.equal(refused.started, false);
  assert.equal(refused.status, 'error');
  assert.match(refused.reason ?? '', /depth limit/);

  // Through the tool: the error goes back to the model.
  let content = '';
  const midProvider = new ScriptedProvider([
    { toolCalls: [{ name: 'task', input: { task: 'x' } }] },
    (req) => {
      const r = lastToolResult(req);
      content = String(r.content);
      assert.equal(r.isError, true);
      return { text: 'fine' };
    },
  ]);
  await new Session({ name: 'mid2', provider: midProvider, model: 'm', env, tools: [tool], parent: { session: root, name: 'mid2' } }).run('go');
  assert.match(content, /depth limit/i);
});

test('subagent: shares the parent BudgetPool, carves when asked, and refuses when exhausted', async () => {
  const env = new MemoryEnvironment();
  const pool = new BudgetPool({ maxTurns: 100 });
  const child = new ScriptedProvider([{ text: 'a' }, { text: 'b' }]);
  const shared: SubagentDefinition = { name: 'shared', description: 's', system: 's', tools: [], provider: child };
  const carved: SubagentDefinition = { name: 'carved', description: 'c', system: 'c', tools: [], provider: child, budget: { fraction: 0.5 } };
  const parent = new ScriptedProvider([
    { toolCalls: [{ name: 'task', input: { agent: 'shared', task: 'one' } }] },
    { toolCalls: [{ name: 'task', input: { agent: 'carved', task: 'two' } }] },
    { text: 'done' },
  ]);
  const poolsSeen: unknown[] = [];
  const result = await runAgent(
    {
      name: 'lead',
      provider: parent,
      model: 'm',
      env,
      tools: [subagentTool([shared, carved])],
      plugins: [budgetGovernor({ pool })],
      sinks: [(e) => e.type === 'custom' && e.name === 'subagent.start' && poolsSeen.push(e.data)],
    },
    'go',
  );
  assert.equal(result.status, 'completed');
  // 3 parent model calls + 2 child model calls, all on one pool.
  assert.equal(pool.turns, 5);
  assert.equal(poolsSeen.length, 2);

  const c = carvePool(new BudgetPool({ maxTurns: 10, maxCostUsd: 2 }), { fraction: 0.5, limits: { maxTurns: 3 } });
  assert.ok(c instanceof CarvedBudgetPool);
  assert.equal(c.limits.maxTurns, 3);
  assert.equal(c.limits.maxCostUsd, 1);
  c.recordModel({ inputTokens: 1, outputTokens: 1 }, 0);
  assert.equal(c.parent.turns, 1, 'carved spend rolls up');

  const exhausted = new BudgetPool({ maxTurns: 1 });
  exhausted.turns = 1;
  const root = new Session({ name: 'root', provider: new ScriptedProvider([]), model: 'm', env, state: { 'budget.pool': exhausted } });
  const r = await spawnSubagent(root, shared, 'x');
  assert.equal(r.started, false);
  assert.equal(r.status, 'budget_exceeded');
});

test('subagent: parent abort propagates to the child', async () => {
  const env = new MemoryEnvironment({ 'x.txt': 'x' });
  const ac = new AbortController();
  let childSawAbort = false;
  const child = new ScriptedProvider([
    (req) => {
      ac.abort('user cancelled');
      childSawAbort = req.signal?.aborted === true;
      return { toolCalls: [{ name: 'read', input: { path: 'x.txt' } }] };
    },
    { text: 'should never get here' },
  ]);
  const def: SubagentDefinition = { name: 'worker', description: 'w', system: 'w', tools: fsTools(), readOnly: true, provider: child };
  let resolveEnd: (v: unknown) => void;
  const ended = new Promise((r) => (resolveEnd = r));
  const parent = new ScriptedProvider([{ toolCalls: [{ name: 'task', input: { task: 'long job' } }] }, { text: 'unreachable' }]);
  const result = await runAgent(
    { name: 'lead', provider: parent, model: 'm', env, tools: [subagentTool([def])], signal: ac.signal, sinks: [(e) => e.type === 'custom' && e.name === 'subagent.end' && resolveEnd(e.data)] },
    'go',
  );
  assert.equal(result.status, 'aborted');
  const endData = (await ended) as { status: string };
  assert.equal(childSawAbort, true);
  assert.equal(endData.status, 'aborted');
  assert.equal(child.callCount, 1);
});

test('subagent: fork isolation, structured output, and fork refusal for writers without fork support', async () => {
  const env = new MemoryEnvironment({ 'app.ts': 'v1' });
  const child = new ScriptedProvider([{ toolCalls: [{ name: 'write', input: { path: 'new.ts', content: 'created in fork' } }] }, { text: '{"files": ["new.ts"], "ok": true}' }]);
  const def: SubagentDefinition = {
    name: 'implementer',
    description: 'writes code',
    system: 'impl',
    tools: fsTools(),
    provider: child,
    isolation: 'fork',
    outputSchema: s.object({ files: s.array(s.string()), ok: s.boolean() }),
  };
  const root = new Session({ name: 'root', provider: new ScriptedProvider([]), model: 'm', env });
  const r = await spawnSubagent(root, def, 'create new.ts');
  assert.equal(r.status, 'completed');
  assert.deepEqual(JSON.parse(r.condensed), { files: ['new.ts'], ok: true });
  assert.ok(r.fork && r.forkEnv);
  assert.equal(await env.exists('new.ts'), false, 'parent workspace untouched');
  assert.equal(await r.forkEnv!.readFile('new.ts'), 'created in fork');

  const noFork = Object.assign(new MemoryEnvironment(), { fork: undefined });
  const root2 = new Session({ name: 'root', provider: new ScriptedProvider([]), model: 'm', env: noFork });
  const refused = await spawnSubagent(root2, def, 'x');
  assert.equal(refused.started, false);
  assert.match(refused.reason ?? '', /cannot fork/);
});

test('subagent: invalid structured output is reported as an error, concurrency is bounded', async () => {
  const env = new MemoryEnvironment();
  const child = new ScriptedProvider([{ text: 'not json' }], { onExhausted: 'repeat-last' });
  const def: SubagentDefinition = { name: 'j', description: 'j', system: 'j', tools: [], provider: child, maxTurns: 3, outputSchema: s.object({ a: s.number() }) };
  const root = new Session({ name: 'root', provider: new ScriptedProvider([]), model: 'm', env });
  const r = await spawnSubagent(root, def, 'x');
  assert.notEqual(r.status, 'completed');

  // Four parallel read-only delegations with maxConcurrency 2: never more than 2 children in flight.
  let active = 0;
  let peak = 0;
  const worker = new ScriptedProvider(
    [
      async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((res) => setTimeout(res, 10));
        active--;
        return { text: 'report' };
      },
    ],
    { onExhausted: 'repeat-last' },
  );
  const ro: SubagentDefinition = { name: 'scout', description: 's', system: 's', tools: [], readOnly: true, provider: worker };
  const lead = new ScriptedProvider([{ toolCalls: [1, 2, 3, 4].map((i) => ({ name: 'task', input: { task: `q${i}` } })) }, { text: 'done' }]);
  const res = await runAgent({ name: 'lead', provider: lead, model: 'm', env, tools: [subagentTool([ro], { maxConcurrency: 2 })] }, 'go');
  assert.equal(res.status, 'completed');
  assert.equal(worker.callCount, 4);
  assert.equal(peak, 2);

  const sem = new Semaphore(1);
  const release = await sem.acquire();
  const ac = new AbortController();
  const waiting = sem.acquire(ac.signal);
  ac.abort(new Error('stop'));
  await assert.rejects(waiting, /stop/);
  release();
  assert.equal(sem.inUse, 0);
});

test('spawnSubagent: explicit budget limits apply when the parent has no budget pool', async () => {
  const env = new MemoryEnvironment({ 'a.txt': 'x' });
  const steps = Array.from({ length: 5 }, () => ({ toolCalls: [{ name: 'ls', input: { path: '.' } }] }));
  const child = new ScriptedProvider([...steps, { text: 'done' }]);
  const def: SubagentDefinition = { name: 'w', description: 'd', system: 's', tools: fsTools(), readOnly: true, provider: child, budget: { limits: { maxTurns: 1 } } };
  const root = new Session({ name: 'root', provider: new ScriptedProvider([]), model: 'm', env });
  const r = await spawnSubagent(root, def, 'go');
  assert.equal(r.status, 'budget_exceeded');
  assert.ok(child.requests.length <= 2, `child made ${child.requests.length} model calls`);
});
test('subagent effort: definition default, per-call choice from the task tool, maxEffort cap', async () => {
  const { resolveSubagentEffort } = await import('../src/orchestration/subagent.ts');
  assert.equal(resolveSubagentEffort({}), undefined, 'unset: provider default, not inherited');
  assert.equal(resolveSubagentEffort({ effort: 'low' }), 'low');
  assert.equal(resolveSubagentEffort({ config: { reasoning: { effort: 'medium' } } }), 'medium');
  assert.equal(resolveSubagentEffort({ effort: 'low' }, 'high'), 'high', 'per-call choice wins');
  assert.equal(resolveSubagentEffort({ effort: 'low', maxEffort: 'medium' }, 'max'), 'medium', 'capped');

  const env = new MemoryEnvironment();
  const childEfforts: unknown[] = [];
  const child = new ScriptedProvider([(req) => (childEfforts.push(req.reasoning?.effort), { text: 'done' })], { onExhausted: 'repeat-last' });
  const def: SubagentDefinition = { name: 'searcher', description: 'Finds things', system: 'You search.', tools: fsTools(), readOnly: true, provider: child, effort: 'low', maxEffort: 'medium' };
  const tool = subagentTool([def], { chooseEffort: true });
  assert.deepEqual((tool.inputSchema as any).properties.effort.enum, ['low', 'medium', 'high']);
  assert.equal((subagentTool([def]).inputSchema as any).properties.effort, undefined, 'not offered unless enabled');
  const starts: any[] = [];
  const parent = new ScriptedProvider([
    { toolCalls: [{ name: 'task', input: { task: 'find a', effort: 'high' } }] },
    { toolCalls: [{ name: 'task', input: { task: 'find b' } }] },
    { text: 'ok' },
  ]);
  await runAgent({ name: 'lead', provider: parent, model: 'm', env, tools: [tool], sinks: [(e) => e.type === 'custom' && (e as any).name === 'subagent.start' && starts.push((e as any).data)] }, 'go');
  assert.deepEqual(childEfforts, ['medium', 'low'], 'high requested → capped to medium; omitted → definition default');
  assert.deepEqual(starts.map((e) => e.effort), ['medium', 'low']);
});
