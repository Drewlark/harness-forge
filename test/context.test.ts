import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session, validateTranscript } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { fsTools } from '../src/tools/fs.ts';
import { maskObservations, summarizeHistory, handoffReset, escalatingContext, slidingWindow, anthropicNativeContext } from '../src/context/strategies.ts';
import { artifactTracker } from '../src/context/artifacts.ts';
import { contextProfile, thresholds } from '../src/context/profiles.ts';
import type { AgentEvent, ModelRequest, Tool } from '../src/core/types.ts';

const big = (n: number) => ('x'.repeat(99) + '\n').repeat(Math.ceil(n / 100));
const lastText = (req: ModelRequest) => JSON.stringify(req.messages[req.messages.length - 1].content);

test('profiles: prefix match and thresholds', () => {
  const p = contextProfile('claude-opus-5');
  assert.equal(p.window, 1_000_000);
  const t = thresholds(p);
  assert.ok(t.mask < t.compact && t.compact < t.hard);
  const unknown = contextProfile('mystery-model', 100_000);
  assert.ok(unknown.preRotTokens <= 85_000);
});

test('maskObservations starts a new epoch with cleared, offloaded tool results and no thinking', async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 8; i++) files[`f${i}.txt`] = big(4000);
  const env = new MemoryEnvironment(files);
  let call = 0;
  const provider = new ScriptedProvider(
    [
      (req) => {
        call++;
        if (call <= 8) return { content: [{ type: 'thinking', text: 'hmm', signature: 'sig' }, { type: 'tool_call', id: `c${call}`, name: 'read', input: { path: `f${call - 1}.txt` } }], stopReason: 'tool_use', model: 't', usage: { inputTokens: 0, outputTokens: 1 } };
        return { text: 'done' };
      },
    ],
    { onExhausted: 'repeat-last' },
  );
  const events: AgentEvent[] = [];
  const session = new Session({
    provider,
    model: 't',
    env,
    tools: fsTools(),
    context: maskObservations({ triggerTokens: 5000, keepRecentResults: 2, minReclaimTokens: 1000 }),
    sinks: [(e) => events.push(e)],
  });
  const r = await session.run('read all files');
  assert.equal(r.status, 'completed');
  assert.ok(r.epochs >= 2, `epochs=${r.epochs}`);
  const compact = events.find((e) => e.type === 'compact');
  assert.ok(compact);
  const lastReq = provider.requests[provider.requests.length - 1];
  const serialized = JSON.stringify(lastReq.messages);
  assert.match(serialized, /\[cleared to save context: read/);
  assert.ok(![...lastReq.messages.slice(0, -2)].some((m) => m.content.some((p) => p.type === 'thinking')), 'carried-over thinking stripped');
  assert.ok([...env.files.keys()].some((k) => k.includes('.harness/offload/')));
});

test('summarizeHistory seeds new epoch with task, summary, artifacts; edits then require a fresh read', async () => {
  const env = new MemoryEnvironment({ 'a.ts': 'const a = 1;\n' });
  let phase = 0;
  const provider = new ScriptedProvider(
    [
      (req) => {
        if (lastText(req).includes('Summarize the work so far')) return { text: '<summary>Edited a.ts to set a = 2. Next: verify.</summary>' };
        phase++;
        if (phase === 1) return { toolCalls: [{ name: 'read', input: { path: 'a.ts' } }] };
        if (phase === 2) return { toolCalls: [{ name: 'edit', input: { path: 'a.ts', old_string: 'a = 1', new_string: 'a = 2' } }] };
        if (phase === 3) return { toolCalls: [{ name: 'write', input: { path: 'notes.txt', content: big(20000) } }] };
        if (phase === 4) {
          // First request of the new epoch: seed must carry the task and summary.
          const seed = JSON.stringify(req.messages[0].content);
          assert.match(seed, /original-task/);
          assert.match(seed, /change a to 2/);
          assert.match(seed, /Edited a.ts to set a = 2/);
          assert.match(seed, /a\.ts/);
          return { toolCalls: [{ name: 'edit', input: { path: 'notes.txt', old_string: 'xxxx', new_string: 'y' } }] };
        }
        return { text: 'finished' };
      },
    ],
    { onExhausted: 'repeat-last' },
  );
  const results: string[] = [];
  const session = new Session({
    provider,
    model: 't',
    env,
    tools: fsTools(),
    plugins: [artifactTracker()],
    context: summarizeHistory({ triggerTokens: 4000, rehydrateFiles: 1, maxFileTokens: 100 }),
    sinks: [(e) => e.type === 'tool.end' && results.push(String(e.result.content))],
  });
  const r = await session.run('change a to 2');
  assert.equal(r.status, 'completed');
  assert.equal(r.epochs, 2);
  // notes.txt was too large to rehydrate, so the edit after the reset must be refused until re-read.
  assert.match(results[3], /must read notes.txt/);
});

test('handoffReset: agent is warned, writes the note, next epoch is seeded from it', async () => {
  const env = new MemoryEnvironment({ 'big.txt': big(12000) });
  let n = 0;
  const provider = new ScriptedProvider(
    [
      (req) => {
        const txt = lastText(req);
        if (txt.includes('Write a handoff note now')) return { toolCalls: [{ name: 'write', input: { path: '.harness/HANDOFF.md', content: 'HANDOFF: read big.txt, next step is X' } }] };
        if (JSON.stringify(req.messages[0].content).includes('handoff-note')) return { text: 'resumed from handoff' };
        n++;
        return { toolCalls: [{ name: 'read', input: { path: 'big.txt', offset: n } }] };
      },
    ],
    { onExhausted: 'repeat-last' },
  );
  const h = handoffReset({ triggerTokens: 6000, warnAt: 0.5 });
  const session = new Session({ provider, model: 't', env, tools: fsTools(), context: h.strategy, plugins: [h.plugin], maxTurns: 30 });
  const r = await session.run('process big file');
  assert.equal(r.finalText, 'resumed from handoff');
  assert.equal(r.epochs, 2);
});

test('escalatingContext masks first, then summarizes when masking is insufficient', async () => {
  const env = new MemoryEnvironment({ 'f.txt': big(9000) });
  const reasons: string[] = [];
  let turn = 0;
  const provider = new ScriptedProvider(
    [
      (req) => {
        if (lastText(req).includes('Summarize the work so far')) return { text: '<summary>long summary of reading f.txt many times</summary>' };
        turn++;
        if (turn > 14) return { text: 'ok' };
        return { toolCalls: [{ name: 'read', input: { path: 'f.txt', offset: turn } }] };
      },
    ],
    { onExhausted: 'repeat-last' },
  );
  const esc = escalatingContext({ profile: { window: 60_000, preRotTokens: 16_000, maskAt: 0.5, compactAt: 1, hardAt: 0.9 }, mask: { keepRecentResults: 1, minReclaimTokens: 1000 }, handoff: false });
  const session = new Session({ provider, model: 'x', env, tools: fsTools(), context: esc.strategy, plugins: esc.plugins, sinks: [(e) => e.type === 'compact' && reasons.push(e.reason)] });
  const r = await session.run('read repeatedly');
  assert.equal(r.status, 'completed');
  assert.ok(reasons.some((x) => x.startsWith('masked')), reasons.join(' | '));
});

test('slidingWindow keeps the task and recent turns without orphan tool results', async () => {
  const env = new MemoryEnvironment({ 'f.txt': big(3000) });
  let t = 0;
  const provider = new ScriptedProvider([(req) => (++t < 12 ? { toolCalls: [{ name: 'read', input: { path: 'f.txt' } }] } : { text: 'end' })], { onExhausted: 'repeat-last' });
  const session = new Session({ provider, model: 'x', env, tools: fsTools(), context: slidingWindow({ profile: { window: 20_000, preRotTokens: 8000, maskAt: 0.5, compactAt: 1, hardAt: 0.5 }, keepTokens: 3000 }) });
  const r = await session.run('loop');
  assert.equal(r.status, 'completed');
  assert.ok(r.epochs >= 2);
  const req = provider.requests.at(-1)!;
  assert.equal(req.messages[0].role, 'user');
  assert.match(JSON.stringify(req.messages[0].content), /original-task/);
});

test('anthropicNativeContext builds provider options', () => {
  const o = anthropicNativeContext({ compactTriggerTokens: 120_000, clearToolUses: { keep: 4 } }).providerOptions as any;
  assert.deepEqual(o.betas.sort(), ['compact-2026-01-12', 'context-management-2025-06-27']);
  assert.equal(o.context_management.edits.length, 2);
  assert.equal(o.context_management.edits[1].trigger.value, 120_000);
});

const resetTool = (): Tool => ({ name: 'reset', description: 'reset', inputSchema: { type: 'object', properties: {} }, async execute(_i, ctx) { ctx.session.requestContextReset('test'); return 'ok'; } });

test('steers queued during a tool round survive summarization verbatim', async () => {
  let n = 0;
  const provider = new ScriptedProvider([(req) => {
    if (lastText(req).includes('<summary>')) return { text: '<summary>did some work so far</summary>' };
    return ++n === 1 ? { toolCalls: [{ name: 'reset', input: {} }] } : { text: 'finished' };
  }], { onExhausted: 'repeat-last' });
  const steerTool: Tool = { ...resetTool(), async execute(_i, ctx) { ctx.session.steer('USE POSTGRES'); ctx.session.requestContextReset('test'); return 'ok'; } };
  const s = new Session({ provider, model: 't', env: new MemoryEnvironment(), context: summarizeHistory({ triggerTokens: 1e9 }), tools: [steerTool] });
  const r = await s.run('ORIGINAL TASK');
  assert.equal(r.epochs, 2);
  assert.match(JSON.stringify(provider.requests.at(-1)!.messages[0].content), /original-task>\\nORIGINAL TASK[\s\S]*later-user-messages[\s\S]*USE POSTGRES/);
});

test('slidingWindow keeps recent turns of a pure tool loop', async () => {
  let n = 0;
  const provider = new ScriptedProvider([() => (++n <= 10 ? { toolCalls: [{ name: n === 10 ? 'reset' : 'step', input: {} }] } : { text: 'done' })], { onExhausted: 'repeat-last' });
  const step: Tool = { name: 'step', description: 'step', inputSchema: { type: 'object', properties: {} }, async execute() { return big(2000); } };
  const s = new Session({ provider, model: 't', env: new MemoryEnvironment(), context: slidingWindow({ keepTokens: 3000 }), tools: [step, resetTool()] });
  const r = await s.run('task');
  assert.equal(r.epochs, 2);
  const msgs = provider.requests[10].messages;
  assert.ok(msgs.length > 1, `kept ${msgs.length} messages`);
  assert.equal(msgs[1].role, 'assistant');
  assert.deepEqual(validateTranscript(msgs), []);
});

test('abort during the summarizer call ends the run aborted without a fallback transition', async () => {
  let s: Session;
  const compacts: AgentEvent[] = [];
  const provider = new ScriptedProvider([(req) => {
    if (lastText(req).includes('<summary>')) { s.abort('user cancelled'); throw new DOMException('aborted', 'AbortError'); }
    return { toolCalls: [{ name: 'reset', input: {} }] };
  }], { onExhausted: 'repeat-last' });
  s = new Session({ provider, model: 't', env: new MemoryEnvironment(), context: summarizeHistory({ triggerTokens: 1e9 }), tools: [resetTool()], sinks: [(e) => e.type === 'compact' && compacts.push(e)] });
  const r = await s.run('task');
  assert.equal(r.status, 'aborted');
  assert.equal(compacts.length, 0);
});

test('Message[] input keeps its task across a summarized epoch', async () => {
  let n = 0;
  const provider = new ScriptedProvider([(req) => {
    if (lastText(req).includes('<summary>')) return { text: '<summary>made progress on things</summary>' };
    return ++n === 1 ? { toolCalls: [{ name: 'reset', input: {} }] } : { text: 'done' };
  }], { onExhausted: 'repeat-last' });
  const s = new Session({ provider, model: 't', env: new MemoryEnvironment(), context: summarizeHistory({ triggerTokens: 1e9 }), tools: [resetTool()] });
  await s.run([{ role: 'user', content: [{ type: 'text', text: 'THE REAL TASK' }] }]);
  assert.match(JSON.stringify(provider.requests.at(-1)!.messages[0].content), /THE REAL TASK/);
});

test('a context_overflow response with tool calls answers them before transitioning', async () => {
  const reqs: ModelRequest[] = [];
  let n = 0;
  const overflow = { content: [{ type: 'text', text: 'I will run' }, { type: 'tool_call', id: 'cx', name: 'step', input: {} }], stopReason: 'context_overflow', model: 't', usage: { inputTokens: 0, outputTokens: 0 } } as const;
  const provider = new ScriptedProvider([(req) => {
    reqs.push(req);
    if (lastText(req).includes('<summary>')) return { text: '<summary>progress so far is fine</summary>' };
    return ++n === 1 ? (overflow as any) : { text: 'done' };
  }], { onExhausted: 'repeat-last' });
  const step: Tool = { name: 'step', description: 'step', inputSchema: { type: 'object', properties: {} }, async execute() { return 'ok'; } };
  const r = await new Session({ provider, model: 't', env: new MemoryEnvironment(), context: summarizeHistory({ triggerTokens: 1e9 }), tools: [step] }).run('task');
  assert.equal(r.status, 'completed');
  const summaryReq = reqs.find((q) => lastText(q).includes('<summary>'))!;
  assert.deepEqual(validateTranscript(summaryReq.messages), []);
  assert.match(JSON.stringify(summaryReq.messages.at(-2)!.content), /not executed/);
});
