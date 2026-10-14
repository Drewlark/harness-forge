import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Session } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { fsTools } from '../src/tools/fs.ts';
import { defineTool } from '../src/tools/define.ts';
import { s } from '../src/core/schema.ts';
import { jsonlJournal } from '../src/autonomy/journal.ts';
import type { AgentEvent, ContextStrategy, RunResult } from '../src/core/types.ts';
import {
  consoleSink,
  MetricsCollector,
  metricsFromEvents,
  genAiSpans,
  otlpTraceRequest,
  otlpHttpExporter,
  otelSink,
  renderRunReport,
  exportTrajectory,
  exportATIF,
  cacheHitRate,
  type OtelSpan,
} from '../src/telemetry/index.ts';

/** A realistic run: tools, a denial, a blocked stop, a stuck event, a compaction and a subagent. */
async function recordRun(): Promise<{ events: AgentEvent[]; result: RunResult }> {
  const events: AgentEvent[] = [];
  const sink = (e: AgentEvent) => void events.push(e);
  const env = new MemoryEnvironment({ 'hello.txt': 'hi there\n' });
  const bash = defineTool<{ command: string }>({ name: 'bash', description: 'shell', inputSchema: s.object({ command: s.string() }), execute: async () => 'ran' });
  const flaky = defineTool<{ x: number }>({ name: 'flaky', description: 'always fails', inputSchema: s.object({ x: s.number() }), execute: async () => ({ content: 'boom: flaky failed', isError: true }) });
  const task = defineTool<{ prompt: string }>({
    name: 'task',
    description: 'run a subagent',
    inputSchema: s.object({ prompt: s.string() }),
    execute: async ({ prompt }, ctx) => {
      const child = new Session({
        provider: new ScriptedProvider([{ toolCalls: [{ name: 'read', input: { path: 'hello.txt' } }] }, { text: 'child says hi' }]),
        model: 'claude-haiku-4-5',
        env: ctx.env,
        tools: fsTools(),
        parent: { session: ctx.session, name: 'researcher#1' },
        sinks: [sink],
      });
      const r = await child.run(prompt);
      return r.finalText;
    },
  });
  const usage = { inputTokens: 100, outputTokens: 20, cacheReadTokens: 800, cacheWriteTokens: 100 };
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'read', input: { path: 'hello.txt' } }], usage },
    { toolCalls: [{ name: 'bash', input: { command: 'rm -rf /' } }, { name: 'write', input: { path: 'out.txt', content: 'hello' } }], usage },
    { toolCalls: [{ name: 'flaky', input: { x: 1 } }, { name: 'task', input: { prompt: 'look around' } }], usage },
    { text: 'Done: wrote out.txt', usage },
    { text: 'Done for real. out.txt contains hello.', usage },
  ]);
  let compacted = false;
  const context: ContextStrategy = {
    name: 'test-compactor',
    async maybeTransition(state) {
      if (compacted || state.messages.length < 6) return null;
      compacted = true;
      return { reason: 'test threshold', seed: [{ role: 'user', content: [{ type: 'text', text: 'Summary: read hello.txt, wrote out.txt.' }], meta: { kind: 'summary' } }] };
    },
  };
  let stopBlocks = 0;
  const session = new Session({
    name: 'main',
    provider,
    model: 'claude-opus-5',
    env,
    tools: [...fsTools(), bash, flaky, task],
    context,
    sinks: [sink],
    hooks: [
      { event: 'tool.call', name: 'policy:no-bash', tier: 'policy', matcher: 'bash', handler: () => ({ decision: 'deny', reason: 'shell disabled in this test' }) },
      { event: 'stop', name: 'stop-gate', handler: () => (stopBlocks++ === 0 ? { decision: 'block', reason: 'tests not run yet' } : undefined) },
      {
        event: 'turn.end',
        name: 'stuck-probe',
        tier: 'observer',
        handler: ({ payload, session: sh }) => {
          if (payload.turn === 3) sh.emit({ type: 'custom', sessionId: sh.id, agentPath: sh.agentPath, ts: Date.now(), name: 'stuck', data: { signal: 'error-streak', detail: 'flaky keeps failing', step: 'nudge', level: 1 } });
        },
      },
    ],
  });
  const result = await session.run('Read hello.txt and write out.txt');
  return { events, result };
}

const shared = recordRun();

test('cacheHitRate = cacheRead / (input + cacheRead + cacheWrite)', () => {
  assert.equal(cacheHitRate({ inputTokens: 100, cacheReadTokens: 800, cacheWriteTokens: 100 }), 0.8);
  assert.equal(cacheHitRate({ inputTokens: 0 }), 0);
  assert.equal(cacheHitRate(undefined), 0);
});

test('MetricsCollector computes per-session metrics from synthetic events', () => {
  const base = { sessionId: 's1', agentPath: ['a'] };
  let ts = 1_000;
  const ev = (e: Record<string, unknown>) => ({ ...base, ts: (ts += 10), ...e }) as AgentEvent;
  const events: AgentEvent[] = [
    ev({ type: 'session.start' }),
    ev({ type: 'turn.start', turn: 1 }),
    ev({ type: 'model.response', turn: 1, model: 'm', usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 800, cacheWriteTokens: 100 }, costUsd: 0.01, latencyMs: 100, stopReason: 'tool_use', text: '' }),
    ev({ type: 'tool.end', call: { id: '1', name: 'read', input: {} }, result: { content: 'ok' }, durationMs: 10 }),
    ev({ type: 'tool.end', call: { id: '2', name: 'read', input: {} }, result: { content: 'ok' }, durationMs: 30 }),
    ev({ type: 'tool.end', call: { id: '3', name: 'bash', input: {} }, result: { content: 'err', isError: true }, durationMs: 5 }),
    ev({ type: 'tool.end', call: { id: '4', name: 'bash', input: {} }, result: { content: 'Permission denied', isError: true }, durationMs: 0, denied: true }),
    ev({ type: 'turn.start', turn: 2 }),
    ev({ type: 'model.response', turn: 2, model: 'm', usage: { inputTokens: 200, outputTokens: 50 }, costUsd: 0.02, latencyMs: 300, stopReason: 'end_turn', text: 'hi' }),
    ev({ type: 'hook', event: 'stop', hook: 'stop-gate', outcome: { decision: 'block', reason: 'no' } }),
    ev({ type: 'hook', event: 'model.response', hook: 'budget:model', outcome: { addContext: 'Budget check: 50%' } }),
    ev({ type: 'custom', name: 'stuck', data: { signal: 'repeat' } }),
    ev({ type: 'compact', epoch: 1, tokensBefore: 1000, tokensAfter: 100, reason: 'x' }),
    ev({ type: 'log', level: 'error', message: 'bad' }),
  ];
  const c = new MetricsCollector();
  events.forEach(c.sink);
  const m = c.session('s1')!;
  assert.equal(m.turns, 2);
  assert.equal(m.modelCalls, 2);
  assert.deepEqual(m.tokens, { input: 300, output: 100, cacheRead: 800, cacheWrite: 100, reasoning: 0, total: 1300 });
  assert.ok(Math.abs(m.cacheHitRate - 800 / 1200) < 1e-12);
  assert.ok(Math.abs(m.costUsd - 0.03) < 1e-12);
  assert.equal(m.toolCalls, 4);
  assert.equal(m.toolErrors, 1);
  assert.equal(m.denials, 1);
  assert.ok(Math.abs(m.toolErrorRate - 1 / 3) < 1e-12);
  assert.equal(m.toolsByName.read.calls, 2);
  assert.equal(m.toolsByName.read.avgMs, 20);
  assert.equal(m.latency.model.p50, 200);
  assert.equal(m.latency.model.max, 300);
  assert.equal(m.stopGateBlocks, 1);
  assert.equal(m.budgetWarnings, 1);
  assert.equal(m.stuckEvents, 1);
  assert.equal(m.compactions, 1);
  assert.equal(m.epochs, 2);
  assert.equal(m.errors, 1);
  const snap = c.snapshot();
  assert.equal(JSON.parse(JSON.stringify(snap)).sessions.length, 1);
  assert.equal(snap.totals.sessions, 1);
  // Never throws on garbage.
  c.record(null as any);
  c.record({ type: 'tool.end', sessionId: 's1' } as any);
});

test('MetricsCollector matches RunResult usage on a real run (incl. subagent session)', async () => {
  const { events, result } = await shared;
  const snap = metricsFromEvents(events);
  const root = snap.sessions.find((x) => x.sessionId === result.sessionId)!;
  assert.equal(root.status, 'completed');
  assert.equal(root.tokens.input, result.usage.inputTokens);
  assert.equal(root.tokens.cacheRead, result.usage.cacheReadTokens);
  assert.ok(Math.abs(root.costUsd - result.usage.costUsd) < 1e-12);
  assert.equal(root.denials, 1);
  assert.equal(root.stopGateBlocks, 1);
  assert.equal(root.compactions, 1);
  assert.equal(root.stuckEvents, 1);
  assert.equal(snap.sessions.filter((x) => x.agentPath.length > 1).length, 1);
  assert.equal(snap.totals.sessions, 2);
});

test('consoleSink never throws on any event type and renders key decisions', async () => {
  const { events } = await shared;
  let out = '';
  const sink = consoleSink({ stream: { write: (c: string) => (out += c) }, color: false });
  for (const e of events) sink(e);
  const t = 1;
  const junk: any[] = [
    null,
    undefined,
    {},
    { type: 'tool.end' },
    { type: 'tool.start', sessionId: 'x', agentPath: ['a'], ts: t },
    { type: 'model.delta', sessionId: 'x', agentPath: ['a'], ts: t, delta: { type: 'text_delta', text: 'stream\nmore' } },
    { type: 'model.delta', sessionId: 'x', agentPath: ['a'], ts: t, delta: { type: 'thinking_delta', text: 'hmm' } },
    { type: 'model.delta', sessionId: 'x', agentPath: ['a'], ts: t, delta: { type: 'tool_call_start', id: '1', name: 'x' } },
    { type: 'model.response', sessionId: 'x', agentPath: ['a'], ts: t, stopReason: 'max_tokens' },
    { type: 'message', sessionId: 'x', agentPath: ['a'], ts: t, message: null, epoch: 0 },
    { type: 'hook', sessionId: 'x', agentPath: ['a'], ts: t },
    { type: 'hook', sessionId: 'x', agentPath: ['a'], ts: t, event: 'tool.result', hook: 'h', outcome: { decision: 'block' } },
    { type: 'hook', sessionId: 'x', agentPath: ['a'], ts: t, event: 'turn.start', hook: 'budget:clock', outcome: { stopSession: { reason: 'budget exhausted', status: 'budget_exceeded' } } },
    { type: 'hook', sessionId: 'x', agentPath: ['a'], ts: t, event: 'model.response', hook: 'budget:model', outcome: { addContext: 'Budget check: 80% of costUsd used' } },
    { type: 'hook', sessionId: 'x', agentPath: ['a'], ts: t, event: 'degraded', hook: 'd', outcome: {} },
    { type: 'compact', sessionId: 'x', agentPath: ['a'], ts: t },
    { type: 'custom', sessionId: 'x', agentPath: ['a'], ts: t, name: 'stop-gate', data: { results: [{ name: 'tests', pass: false }, null] } },
    { type: 'custom', sessionId: 'x', agentPath: ['a'], ts: t, name: 'stop-gate', data: null },
    { type: 'custom', sessionId: 'x', agentPath: ['a'], ts: t, name: 'checkpoint', data: { sha: 'abcdef1234567', label: 'green' } },
    { type: 'custom', sessionId: 'x', agentPath: ['a'], ts: t, name: 'notify', data: { level: 'needs_human', message: 'help' } },
    { type: 'custom', sessionId: 'x', agentPath: ['a'], ts: t, name: 'loop-judge', data: { loop: true, confidence: 0.9 } },
    { type: 'custom', sessionId: 'outer-loop', agentPath: ['outer-loop'], ts: t, name: 'episode.start', data: { episode: 1, task: { title: 'do it' } } },
    { type: 'custom', sessionId: 'outer-loop', agentPath: ['outer-loop'], ts: t, name: 'episode.end', data: { episode: 1, outcome: 'parked' } },
    { type: 'custom', sessionId: 'outer-loop', agentPath: ['outer-loop'], ts: t, name: 'outer-loop.end', data: { status: 'complete', episodes: 1, costUsd: 1 } },
    { type: 'custom', sessionId: 'x', agentPath: ['a'], ts: t, name: 'weird', data: (() => { const o: any = {}; o.self = o; return o; })() },
    { type: 'log', sessionId: 'x', agentPath: ['a'], ts: t, level: 'warn', message: 'careful' },
    { type: 'session.end', sessionId: 'x', agentPath: ['a', 'b'], ts: t, result: { status: 'error', reason: 'x', turns: 1, epochs: 1, usage: undefined } },
    { type: 'session.end', sessionId: 'x', agentPath: ['a'], ts: t },
  ];
  for (const verbose of [false, true]) {
    const s2 = consoleSink({ stream: { write: (c: string) => (out += c), isTTY: true }, color: true, verbose });
    for (const e of junk) assert.doesNotThrow(() => s2(e));
  }
  const throwing = consoleSink({ stream: { write: () => { throw new Error('EPIPE'); } } });
  for (const e of [...events, ...junk]) assert.doesNotThrow(() => throwing(e));

  assert.match(out, /▶ main/);
  assert.match(out, /✓ read/);
  assert.match(out, /⊘ bash .*denied: shell disabled/);
  assert.match(out, /✗ flaky .*boom/);
  assert.match(out, /⛔ stop-gate refused stop: tests not run yet/);
  assert.match(out, /⟳ new epoch 1/);
  assert.match(out, /! stuck: error-streak/);
  assert.match(out, /\n {2}↳ subagent researcher#1 started/);
  assert.match(out, /■ completed .*\$.*cache 80%/);
});

function hexId(n: number) {
  return (x: number) => x.toString(16).padStart(n, '0');
}

test('genAiSpans builds invoke_agent/chat/execute_tool spans with GenAI attributes and parentage', async () => {
  const { events, result } = await shared;
  let t = 0;
  let sp = 0;
  const spans = genAiSpans(events, { ids: { traceId: () => hexId(32)(++t), spanId: () => hexId(16)(++sp) } });
  const attr = (span: OtelSpan, key: string) => {
    const v = span.attributes.find((a) => a.key === key)?.value as any;
    return v?.stringValue ?? (v?.intValue !== undefined ? Number(v.intValue) : v?.boolValue ?? v?.doubleValue ?? v?.arrayValue?.values.map((x: any) => x.stringValue));
  };
  const byName = (prefix: string) => spans.filter((x) => x.name.startsWith(prefix));
  const agents = byName('invoke_agent');
  assert.equal(agents.length, 2);
  const root = agents.find((a) => a.name === 'invoke_agent main')!;
  const child = agents.find((a) => a.name === 'invoke_agent researcher#1')!;
  assert.equal(root.parentSpanId, undefined);
  assert.equal(attr(root, 'gen_ai.operation.name'), 'invoke_agent');
  assert.equal(attr(root, 'gen_ai.agent.id'), result.sessionId);
  assert.equal(attr(root, 'harness.run.status'), 'completed');
  assert.equal(root.status.code, 1);
  // All spans share one trace; ids are valid hex.
  assert.ok(spans.every((x) => x.traceId === root.traceId && /^[0-9a-f]{32}$/.test(x.traceId) && /^[0-9a-f]{16}$/.test(x.spanId)));
  assert.equal(new Set(spans.map((x) => x.spanId)).size, spans.length);
  assert.ok(spans.every((x) => BigInt(x.startTimeUnixNano) <= BigInt(x.endTimeUnixNano)));
  // Subagent nests under the spawning execute_tool span.
  const taskSpan = spans.find((x) => x.name === 'execute_tool task')!;
  assert.equal(child.parentSpanId, taskSpan.spanId);
  assert.equal(taskSpan.parentSpanId, root.spanId);

  const chats = byName('chat ');
  const responses = events.filter((e) => e.type === 'model.response');
  assert.equal(chats.length, responses.length);
  const rootChat = chats.find((c) => c.parentSpanId === root.spanId)!;
  assert.equal(rootChat.name, 'chat claude-opus-5');
  assert.equal(rootChat.kind, 3);
  assert.equal(attr(rootChat, 'gen_ai.provider.name'), 'anthropic');
  assert.equal(attr(rootChat, 'gen_ai.request.model'), 'claude-opus-5');
  assert.equal(attr(rootChat, 'gen_ai.usage.input_tokens'), 1000);
  assert.equal(attr(rootChat, 'gen_ai.usage.output_tokens'), 20);
  assert.equal(attr(rootChat, 'gen_ai.usage.cache_read.input_tokens'), 800);
  assert.equal(attr(rootChat, 'gen_ai.usage.cache_creation.input_tokens'), 100);
  // Semconv name is cache_creation, not cache_write (OTel GenAI attribute registry).
  assert.equal(spans.some((x) => x.attributes.some((a) => a.key.includes('cache_write'))), false);
  assert.deepEqual(attr(rootChat, 'gen_ai.response.finish_reasons'), ['tool_call']);
  assert.equal(rootChat.attributes.some((a) => a.key === 'gen_ai.output.messages'), false, 'content capture is off by default');

  const bash = spans.find((x) => x.name === 'execute_tool bash')!;
  assert.equal(attr(bash, 'gen_ai.tool.name'), 'bash');
  assert.ok(attr(bash, 'gen_ai.tool.call.id'));
  assert.equal(attr(bash, 'harness.tool.denied'), true);
  assert.equal(bash.status.code, 2);
  const flaky = spans.find((x) => x.name === 'execute_tool flaky')!;
  assert.equal(attr(flaky, 'error.type'), 'tool_error');

  const eventNames = root.events.map((e) => e.name);
  assert.ok(eventNames.includes('harness.compaction'));
  assert.ok(eventNames.includes('harness.hook.decision'));
  assert.ok(eventNames.includes('harness.stuck'));

  const withContent = genAiSpans(events, { captureContent: true });
  assert.ok(withContent.some((x) => x.attributes.some((a) => a.key === 'gen_ai.tool.call.arguments')));

  const payload = otlpTraceRequest(spans, { serviceName: 'svc' });
  const rs = payload.resourceSpans[0];
  assert.deepEqual(rs.resource.attributes.find((a) => a.key === 'service.name')?.value, { stringValue: 'svc' });
  assert.equal(rs.scopeSpans[0].spans.length, spans.length);
  assert.equal(typeof rs.scopeSpans[0].scope.name, 'string');
  const roundTrip = JSON.parse(JSON.stringify(payload));
  assert.equal(roundTrip.resourceSpans[0].scopeSpans[0].spans[0].kind > 0, true);
});

test('genAiSpans ends dangling spans with ERROR status', () => {
  const base = { sessionId: 's', agentPath: ['a'] };
  const spans = genAiSpans([
    { ...base, type: 'session.start', ts: 1000 } as AgentEvent,
    { ...base, type: 'tool.start', ts: 1100, call: { id: 'c1', name: 'bash', input: {} } } as AgentEvent,
  ]);
  assert.equal(spans.length, 2);
  assert.ok(spans.every((x) => x.status.code === 2));
});

test('otlpHttpExporter batches off the hot path and never throws', async () => {
  const { events } = await shared;
  const spans = genAiSpans(events);
  const calls: Array<{ url: string; body: any; headers: Record<string, string> }> = [];
  const exporter = otlpHttpExporter({
    endpoint: 'http://collector:4318/',
    headers: { authorization: 'Basic x' },
    batchSize: 4,
    flushIntervalMs: 0,
    fetch: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body), headers: init.headers });
      return { ok: true, status: 200 };
    },
  });
  exporter.export(spans);
  assert.equal(calls.length, 0, 'export() does not send synchronously');
  await exporter.flush();
  assert.equal(calls.length, Math.ceil(spans.length / 4));
  assert.equal(calls[0].url, 'http://collector:4318/v1/traces');
  assert.equal(calls[0].headers['content-type'], 'application/json');
  assert.equal(calls[0].headers.authorization, 'Basic x');
  assert.equal(calls.reduce((a, c) => a + c.body.resourceSpans[0].scopeSpans[0].spans.length, 0), spans.length);
  assert.equal(exporter.stats().exported, spans.length);

  const errors: unknown[] = [];
  const failing = otlpHttpExporter({ endpoint: 'http://x/v1/traces', flushIntervalMs: 0, batchSize: 2, maxQueue: 3, fetch: async () => { throw new Error('ECONNREFUSED'); }, onError: (e) => errors.push(e) });
  assert.doesNotThrow(() => failing.export(spans.slice(0, 5)));
  await failing.flush();
  const st = failing.stats();
  assert.equal(st.dropped, 2);
  assert.equal(st.failed, 3);
  assert.ok(errors.length >= 1);
  await failing.shutdown();
  failing.export(spans);
  assert.equal(failing.stats().pending, 0, 'closed exporter ignores new spans');
});

test('otelSink streams spans to an exporter during a live session', async () => {
  const exported: OtelSpan[] = [];
  const sink = otelSink({ exporter: { export: (s) => void exported.push(...s), flush: async () => {}, shutdown: async () => {} } });
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'read', input: { path: 'a.txt' } }] }, { text: 'ok' }]);
  await new Session({ provider, model: 'gpt-5', env: new MemoryEnvironment({ 'a.txt': 'x' }), tools: fsTools(), sinks: [sink] }).run('go');
  await sink.flush();
  assert.deepEqual(exported.map((x) => x.name).sort(), ['chat gpt-5', 'chat gpt-5', 'execute_tool read', 'invoke_agent agent']);
  const chat = exported.find((x) => x.name === 'chat gpt-5')!;
  assert.deepEqual(chat.attributes.find((a) => a.key === 'gen_ai.provider.name')?.value, { stringValue: 'openai' });
});

test('renderRunReport renders summary, timeline, tools, answer and attention (events and JSONL journal)', async () => {
  const { events, result } = await shared;
  const md = renderRunReport(events);
  assert.match(md, /^# Run report/);
  assert.match(md, /## Summary/);
  assert.match(md, /\| Status \| \*\*completed\*\* \|/);
  assert.match(md, /\| Turns \| 5 \|/);
  assert.match(md, /\| Epochs \| 2 \|/);
  assert.match(md, /\| Cache hit rate \| \d+\.\d%/);
  assert.match(md, /## Timeline/);
  assert.match(md, /\*\*compaction\*\* → epoch 1/);
  assert.match(md, /\*\*denied\*\* `bash`/);
  assert.match(md, /\*\*stop refused\*\* by `stop-gate`/);
  assert.match(md, /\*\*stuck\*\* error-streak/);
  assert.match(md, /↳ `researcher#1` \*\*subagent started\*\*/);
  assert.match(md, /## Tool usage/);
  assert.match(md, /\| `read` \| 2 \|/);
  assert.match(md, /## Final answer\n\n> Done for real/);
  assert.match(md, /## Attention needed/);
  assert.match(md, /1 tool call denied \(`bash`×1\)/);
  assert.match(md, /1 stuck detection \(error-streak\)/);

  const dir = mkdtempSync(path.join(os.tmpdir(), 'hforge-report-'));
  try {
    const file = path.join(dir, 'run.jsonl');
    const j = jsonlJournal(file);
    events.forEach(j);
    const md2 = renderRunReport(file, { title: 'From journal' });
    assert.match(md2, /^# From journal/);
    assert.match(md2, new RegExp(`session \`${result.sessionId}\``));
    assert.match(md2, /\| Status \| \*\*completed\*\* \|/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('renderRunReport flags unverified runs and renders outer-loop episodes', () => {
  const b = (sessionId: string, agentPath: string[]) => ({ sessionId, agentPath });
  const usage = { inputTokens: 10, outputTokens: 5, costUsd: 0.5, modelCalls: 1, toolCalls: 0 };
  const events = [
    { ...b('outer-loop', ['outer-loop']), type: 'custom', ts: 1000, name: 'episode.start', data: { episode: 1, task: { title: 'Add parser' } } },
    { ...b('e1', ['worker']), type: 'session.start', ts: 1001 },
    { ...b('e1', ['worker']), type: 'custom', ts: 1500, name: 'stop-gate', data: { blocks: 0, results: [{ name: 'npm test', pass: false, feedback: '3 failing tests\nmore' }] } },
    { ...b('e1', ['worker']), type: 'session.end', ts: 2000, result: { status: 'unverified', reason: 'verification still failing', finalText: '', turns: 4, epochs: 1, usage, durationMs: 999, sessionId: 'e1' } },
    { ...b('outer-loop', ['outer-loop']), type: 'custom', ts: 2001, name: 'episode.end', data: { episode: 1, outcome: 'parked', status: 'unverified', costUsd: 0.5 } },
    { ...b('e2', ['worker']), type: 'session.start', ts: 2002 },
    { ...b('outer-loop', ['outer-loop']), type: 'custom', ts: 3000, name: 'outer-loop.end', data: { status: 'budget_exceeded', episodes: 1, costUsd: 0.5 } },
  ] as AgentEvent[];
  const md = renderRunReport(events);
  assert.match(md, /Outer loop · 2 episode sessions/);
  assert.match(md, /\| Status \| \*\*budget_exceeded\*\* \|/);
  assert.match(md, /### Episodes/);
  assert.match(md, /\| 1 \| Add parser \| parked \| unverified \| \$0\.500 \|/);
  assert.match(md, /\*\*verifier failures\*\* \(attempt 1\): `npm test` — 3 failing tests/);
  assert.match(md, /Outer loop ended with \*\*budget_exceeded\*\*/);
  assert.match(md, /Episode 1 was \*\*parked\*\*/);
  assert.match(md, /session `e1` ended \*\*unverified\*\*/);
  assert.match(md, /verifier `npm test` still failing: 3 failing tests/);
  assert.match(md, /session `e2` has no `session.end`/);
  assert.match(renderRunReport([]), /_No events recorded._/);
});

test('exportTrajectory: model steps, observations, usage; text omitted by default', async () => {
  const { events, result } = await shared;
  const traj = exportTrajectory(events);
  assert.equal(traj.format, 'harness-forge.trajectory/v1');
  assert.equal(traj.sessionId, result.sessionId);
  assert.deepEqual(traj.models, ['claude-opus-5']);
  const models = traj.steps.filter((x) => x.type === 'model');
  assert.equal(models.length, 5);
  assert.ok(models.every((m) => m.type === 'model' && m.text === undefined && m.thinking === undefined));
  const first = models[0];
  assert.ok(first.type === 'model' && first.toolCalls[0].name === 'read' && first.usage.cacheReadTokens === 800);
  const obs = traj.steps.filter((x) => x.type === 'observation');
  assert.ok(obs.some((o) => o.type === 'observation' && o.tool === 'bash' && o.denied));
  assert.ok(obs.some((o) => o.type === 'observation' && o.tool === 'flaky' && o.isError && !o.denied));
  assert.ok(!obs.some((o) => o.type === 'observation' && o.tool === 'read' && o.callId === 'x'), 'only root session');
  assert.ok(traj.steps.some((x) => x.type === 'input' && x.source === 'user' && x.kind === 'prompt'));
  assert.ok(traj.steps.some((x) => x.type === 'input' && x.kind === 'feedback'));
  assert.ok(traj.steps.some((x) => x.type === 'event' && x.name === 'compaction'));
  assert.deepEqual(traj.steps.map((x) => x.index), traj.steps.map((_, i) => i));
  assert.equal(traj.result?.status, 'completed');
  const withText = exportTrajectory(events, { includeText: true });
  assert.ok(withText.steps.some((x) => x.type === 'model' && x.text === 'Done for real. out.txt contains hello.'));
  const child = exportTrajectory(events, { sessionId: events.find((e) => e.agentPath.length > 1)!.sessionId });
  assert.deepEqual(child.models, ['claude-haiku-4-5']);
});

test('exportATIF matches the ATIF v1.8 shape', async () => {
  const { events, result } = await shared;
  const atif = exportATIF(events, { agentVersion: '1.2.3' });
  assert.equal(atif.schema_version, 'ATIF-v1.8');
  assert.equal(atif.session_id, result.sessionId);
  assert.deepEqual(atif.agent, { name: 'main', version: '1.2.3', model_name: 'claude-opus-5' });
  assert.deepEqual(atif.steps.map((x) => x.step_id), atif.steps.map((_, i) => i + 1));
  assert.equal(atif.steps[0].source, 'user');
  assert.equal(atif.steps[0].message, 'Read hello.txt and write out.txt');
  assert.ok(atif.steps.every((x) => !Number.isNaN(Date.parse(x.timestamp)) && typeof x.message === 'string'));
  const agentSteps = atif.steps.filter((x) => x.source === 'agent');
  assert.equal(agentSteps.length, 5);
  const second = agentSteps[1];
  assert.deepEqual(second.tool_calls!.map((c) => c.function_name), ['bash', 'write']);
  assert.deepEqual(second.tool_calls![1].arguments, { path: 'out.txt', content: 'hello' });
  assert.deepEqual(second.observation!.results.map((r) => r.source_call_id), second.tool_calls!.map((c) => c.tool_call_id));
  assert.match(second.observation!.results[0].content, /^\[denied\]/);
  assert.deepEqual(second.metrics, { prompt_tokens: 1000, completion_tokens: 20, cached_tokens: 800, cost_usd: second.metrics!.cost_usd });
  assert.equal(agentSteps[4].message, 'Done for real. out.txt contains hello.');
  assert.ok(atif.steps.some((x) => x.source === 'system'));
  assert.equal(atif.final_metrics.total_prompt_tokens, 5000);
  assert.equal(atif.final_metrics.total_completion_tokens, 100);
  assert.equal(atif.final_metrics.total_cached_tokens, 4000);
  assert.equal(atif.final_metrics.total_steps, atif.steps.length);
  assert.ok(Math.abs(atif.final_metrics.total_cost_usd - result.usage.costUsd) < 1e-12);
});
