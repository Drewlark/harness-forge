import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session, validateTranscript } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { fsTools } from '../src/tools/fs.ts';
import { maskObservations, summarizeHistory, handoffReset, escalatingContext, slidingWindow, anthropicNativeContext } from '../src/context/strategies.ts';
import { artifactTracker } from '../src/context/artifacts.ts';
import { contextProfile, thresholds } from '../src/context/profiles.ts';
import type { AgentEvent, Message, ModelRequest } from '../src/core/types.ts';
import { estimateMessageTokens } from '../src/core/util.ts';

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

test('slidingWindow keeps recent tool turns in a tool-heavy run and the transcript stays valid', async () => {
  const env = new MemoryEnvironment({ 'f.txt': big(3000) });
  let t = 0;
  const provider = new ScriptedProvider([() => (++t < 12 ? { toolCalls: [{ name: 'read', input: { path: 'f.txt' } }] } : { text: 'end' })], { onExhausted: 'repeat-last' });
  const events: AgentEvent[] = [];
  const session = new Session({ provider, model: 'x', env, tools: fsTools(), transcriptValidation: 'strict', sinks: [(e) => events.push(e)], context: slidingWindow({ profile: { window: 20_000, preRotTokens: 8000, maskAt: 0.5, compactAt: 1, hardAt: 0.5 }, keepTokens: 3000 }) });
  const r = await session.run('loop');
  assert.equal(r.status, 'completed');
  assert.ok(r.epochs >= 2);
  // The first request of every later epoch carries the seed plus recent tool turns, not the seed alone.
  const firstOfEpoch = new Map<number, ModelRequest>();
  let epoch = 0;
  let i = 0;
  for (const e of events) {
    if (e.type === 'compact') epoch = e.epoch;
    if (e.type === 'model.response') {
      if (!firstOfEpoch.has(epoch)) firstOfEpoch.set(epoch, provider.requests[i]);
      i++;
    }
  }
  assert.ok(firstOfEpoch.size >= 2);
  for (const [ep, req] of firstOfEpoch) {
    if (ep === 0) continue;
    assert.equal(req.messages[0].role, 'user');
    assert.match(JSON.stringify(req.messages[0].content), /original-task[\s\S]*most recent turns follow/);
    assert.ok(req.messages.some((m) => m.content.some((p) => p.type === 'tool_call')), `epoch ${ep} kept no tool turns`);
    assert.deepEqual(validateTranscript(req.messages), []);
  }
});

test('slidingWindow tail never starts with orphan tool results', async () => {
  const session = new Session({ provider: new ScriptedProvider([]), model: 'x', env: new MemoryEnvironment() });
  const call = (id: string): Message => ({ role: 'assistant', content: [{ type: 'tool_call', id, name: 'read', input: { path: 'f.txt' } }] });
  const res = (id: string, n: number): Message => ({ role: 'user', content: [{ type: 'tool_result', callId: id, content: big(n) }], meta: { kind: 'tool_results' } });
  const messages: Message[] = [{ role: 'user', content: [{ type: 'text', text: 'the task' }], meta: { kind: 'prompt' } }, call('c1'), res('c1', 4000), call('c2'), res('c2', 4000)];
  const run = async (keepTokens: number) => {
    const t = await slidingWindow({ keepTokens }).maybeTransition({ epoch: 0, messages, estimatedTokens: 0, contextWindow: 200_000, force: 'test' }, session);
    assert.deepEqual(validateTranscript(t!.seed), []);
    return t!.seed;
  };
  const one = estimateMessageTokens([messages[4]]);
  // Budget fits only the newest results: keep them with their call.
  let seed = await run(one + 1);
  assert.deepEqual(seed.slice(1), [messages[3], messages[4]]);
  // Budget reaches back into an older results message: drop it (its call is gone) and start at the next call.
  seed = await run(estimateMessageTokens(messages.slice(2)) - 1);
  assert.deepEqual(seed.slice(1), [messages[3], messages[4]]);
  assert.match(JSON.stringify(seed[0].content), /the task[\s\S]*most recent turns follow/);
});

test('anthropicNativeContext builds provider options', () => {
  const o = anthropicNativeContext({ compactTriggerTokens: 120_000, clearToolUses: { keep: 4 } }).providerOptions as any;
  assert.deepEqual(o.betas.sort(), ['compact-2026-01-12', 'context-management-2025-06-27']);
  assert.equal(o.context_management.edits.length, 2);
  assert.equal(o.context_management.edits[1].trigger.value, 120_000);
});
