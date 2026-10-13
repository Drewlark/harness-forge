import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { Session, runAgent, validateTranscript, repairTranscript } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { LocalEnvironment } from '../src/env/local.ts';
import { fsTools } from '../src/tools/fs.ts';
import { bashTool } from '../src/tools/shell.ts';
import { commandVerifier, customVerifier, fileVerifier, testScoreFromOutput } from '../src/autonomy/verifiers.ts';
import { stopGate } from '../src/autonomy/stop-gate.ts';
import { goalTracker, similar } from '../src/autonomy/goal.ts';
import { stuckDetector } from '../src/autonomy/stuck.ts';
import { budgetBrief, budgetGovernor, BudgetPool } from '../src/autonomy/budget.ts';
import { autoContinue, looksLikeHandBack } from '../src/autonomy/nudge.ts';
import { protectedPaths, killSwitch, steerFile, shellWriteTargets, diffIntegrityVerifier } from '../src/autonomy/integrity.ts';
import { denyAndContinue, modelApprover } from '../src/autonomy/human.ts';
import { jsonlJournal, loadJournal, resumeInput } from '../src/autonomy/journal.ts';
import { runOuterLoop, markdownTaskSource } from '../src/autonomy/outer-loop.ts';
import { loopJudge } from '../src/autonomy/loop-judge.ts';
import { gitCheckpoints } from '../src/autonomy/checkpoint.ts';
import { defineTool } from '../src/tools/define.ts';
import { s } from '../src/core/schema.ts';
import type { AgentEvent, Message } from '../src/core/types.ts';

const tmp = () => mkdtempSync(path.join(tmpdir(), 'hf-auto-'));

test('stopGate refuses to stop until verifier passes, then caps at maxBlocks', async () => {
  const env = new MemoryEnvironment();
  let ok = false;
  const v = customVerifier('flag', async () => ({ pass: ok, feedback: ok ? 'fine' : 'flag not set' }));
  let calls = 0;
  const provider = new ScriptedProvider([() => { calls++; if (calls === 3) ok = true; return { text: `attempt ${calls}` }; }], { onExhausted: 'repeat-last' });
  const r = await runAgent({ provider, model: 't', env, plugins: [stopGate({ verifiers: [v] })] }, 'go');
  assert.equal(r.status, 'completed');
  assert.equal(calls, 3);
  assert.match(JSON.stringify(provider.requests[1].messages), /flag not set/);

  const never = customVerifier('never', async () => false);
  const p2 = new ScriptedProvider([{ text: 'done?' }], { onExhausted: 'repeat-last' });
  const r2 = await runAgent({ provider: p2, model: 't', env, plugins: [stopGate({ verifiers: [never], maxBlocks: 2 })] }, 'go');
  assert.equal(r2.status, 'unverified');
  assert.equal(p2.callCount, 3);
});

test('stopGate passes the session abort signal to verifiers (long commands are cancelled)', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp();
  try {
    const ac = new AbortController();
    const slow = commandVerifier({ command: 'sleep 30', name: 'slow-suite' });
    const started = Date.now();
    const r = await runAgent(
      {
        provider: new ScriptedProvider([{ text: 'done' }]),
        model: 't',
        env: new LocalEnvironment({ cwd: dir }),
        signal: ac.signal,
        plugins: [stopGate({ verifiers: [slow] })],
        hooks: [{ event: 'stop', priority: 100, handler: () => void setTimeout(() => ac.abort('user cancelled'), 200) }],
      },
      'go',
    );
    assert.equal(r.status, 'aborted');
    assert.ok(Date.now() - started < 10_000, `verifier was not cancelled (${Date.now() - started}ms)`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('commandVerifier + testScoreFromOutput', async () => {
  const env = new MemoryEnvironment().onExec((cmd) => (cmd === 'npm test' ? { exitCode: 1, stdout: '3 passed, 1 failed', stderr: '', durationMs: 1 } : undefined));
  const v = commandVerifier({ command: 'npm test', score: (r) => testScoreFromOutput(r.stdout) });
  const res = await v.verify({ env });
  assert.equal(res.pass, false);
  assert.equal(res.score, 0.75);
  assert.match(res.feedback, /failed \(exit 1\)/);
});

test('goalTracker: verified completion, repeated blocker, continuation, idle stall', async () => {
  const env = new MemoryEnvironment();
  let pass = false;
  const v = customVerifier('impl', async () => ({ pass, feedback: pass ? 'ok' : 'function missing' }));
  let n = 0;
  const provider = new ScriptedProvider(
    [
      () => {
        n++;
        if (n === 1) return { text: 'I think I am done' }; // stop without update_goal → continuation
        if (n === 2) return { toolCalls: [{ name: 'update_goal', input: { status: 'complete', summary: 'done' } }] }; // fails verification
        if (n === 3) {
          pass = true;
          return { toolCalls: [{ name: 'update_goal', input: { status: 'complete', summary: 'done now', evidence: ['tests pass'] } }] };
        }
        if (n === 4) return { toolCalls: [{ name: 'update_goal', input: { status: 'complete', summary: 'audited each requirement', evidence: ['tests pass'] } }] };
        return { text: 'Summary: implemented.' };
      },
    ],
    { onExhausted: 'repeat-last' },
  );
  const r = await runAgent({ provider, model: 't', env, plugins: [goalTracker({ objective: 'implement f', verifiers: [v] })] }, 'implement f');
  assert.equal(r.status, 'completed');
  assert.match(JSON.stringify(provider.requests[1].messages), /objective is still active/);
  assert.match(JSON.stringify(provider.requests[2].messages), /function missing/);
  assert.match(JSON.stringify(provider.requests[3].messages), /not accepted yet/);

  const blocker = 'The staging database credentials are missing so integration tests cannot run at all';
  const p2 = new ScriptedProvider([{ toolCalls: [{ name: 'update_goal', input: { status: 'blocked', summary: blocker } }] }], { onExhausted: 'repeat-last' });
  const r2 = await runAgent({ provider: p2, model: 't', env, plugins: [goalTracker({ objective: 'x' })] }, 'x');
  assert.equal(r2.status, 'blocked');
  assert.ok(similar(blocker, blocker + ' still') > 0.8);

  const p3 = new ScriptedProvider([{ text: 'thinking about it' }], { onExhausted: 'repeat-last' });
  const r3 = await runAgent({ provider: p3, model: 't', env, plugins: [goalTracker({ objective: 'x', maxIdleContinuations: 2 })] }, 'x');
  assert.equal(r3.status, 'stuck');
});

test('goalTracker: after a verified completion the workspace is final and the run ends after one closing turn', async () => {
  const env = new MemoryEnvironment({ 'out.txt': 'verified' });
  const v = customVerifier('out', async ({ env }) => (await env.readFile('out.txt')) === 'verified');
  const provider = new ScriptedProvider(
    [
      { toolCalls: [{ name: 'update_goal', input: { status: 'complete', summary: 'done' } }] },
      { toolCalls: [{ name: 'write', input: { path: 'out.txt', content: 'changed after verification' } }] },
      { toolCalls: [{ name: 'write', input: { path: 'out.txt', content: 'changed again' } }] },
    ],
    { onExhausted: 'repeat-last' },
  );
  const events: AgentEvent[] = [];
  const r = await runAgent({ provider, model: 't', env, tools: fsTools(), plugins: [goalTracker({ objective: 'x', verifiers: [v], auditBeforeAccept: false })], sinks: [(e) => events.push(e)] }, 'x');
  assert.equal(r.status, 'completed');
  assert.equal(await env.readFile('out.txt'), 'verified');
  assert.equal(provider.requests.length, 2, 'one closing turn, then the run ends');
  assert.match(JSON.stringify(events.filter((e) => e.type === 'tool.end')), /already resolved/);
});

test('goalTracker audits the first passing completion claim before accepting one', async () => {
  const env = new MemoryEnvironment();
  const v = customVerifier('tests', async () => true);
  const claim = { toolCalls: [{ name: 'update_goal', input: { status: 'complete', summary: 'done' } }] };
  const events: AgentEvent[] = [];
  const provider = new ScriptedProvider([claim, claim, { text: 'Done.' }]);
  const r = await runAgent({ provider, model: 't', env, plugins: [goalTracker({ objective: 'x', verifiers: [v] })], sinks: [(e) => events.push(e)] }, 'x');
  assert.equal(r.status, 'completed');
  const results = events.filter((e) => e.type === 'tool.end').map((e) => JSON.stringify((e as any).result.content));
  assert.match(results[0], /not accepted yet/);
  assert.match(results[0], /requirement by requirement/);
  assert.match(results[1], /Completion verified/);

  // Opting out accepts the first passing claim, as before.
  const p2 = new ScriptedProvider([claim, { text: 'Done.' }]);
  const r2 = await runAgent({ provider: p2, model: 't', env, plugins: [goalTracker({ objective: 'x', verifiers: [v], auditBeforeAccept: false })] }, 'x');
  assert.equal(r2.status, 'completed');
  assert.equal(p2.requests.length, 2);
});

test('stuckDetector nudges on repeated calls and eventually stops as stuck', async () => {
  const env = new MemoryEnvironment({ 'a.txt': 'same' });
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'read', input: { path: 'a.txt' } }] }], { onExhausted: 'repeat-last' });
  const events: AgentEvent[] = [];
  const r = await runAgent(
    {
      provider,
      model: 't',
      env,
      tools: fsTools(),
      maxTurns: 60,
      plugins: [stuckDetector({ repeatThreshold: 3, cooldownTurns: 1, ladder: [{ kind: 'nudge' }, { kind: 'replan' }, { kind: 'stop' }] })],
      sinks: [(e) => events.push(e)],
    },
    'go',
  );
  assert.equal(r.status, 'stuck');
  assert.match(JSON.stringify(provider.requests.map((q) => q.messages.at(-1))), /same tool call several times/);
  assert.ok(events.filter((e) => e.type === 'custom' && e.name === 'stuck').length >= 3);
});

test('stuckDetector does not call a repeated check a loop when its result changes', async () => {
  // Re-running the same test command while fixing code is normal; only same call + same output is a loop.
  let n = 0;
  const check = defineTool<Record<string, never>>({ name: 'check', description: 'run the tests', inputSchema: s.object({}), execute: async () => `failures: ${10 - n++}` });
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'check', input: {} }] }], { onExhausted: 'repeat-last' });
  const signals: string[] = [];
  await runAgent(
    { provider, model: 't', env: new MemoryEnvironment(), tools: [check], maxTurns: 8, plugins: [stuckDetector({ repeatThreshold: 3, cooldownTurns: 1, noProgressTurns: 0 })], sinks: [(e) => e.type === 'custom' && e.name === 'stuck' && signals.push((e.data as any).signal)] },
    'go',
  );
  assert.deepEqual(signals, []);
});

test('stuckDetector restarts its recovery ladder after real progress', async () => {
  // Two separate rough patches, with a file change between them: both get the first rung (nudge).
  const env = new MemoryEnvironment({ 'a.txt': 'same' });
  const read = { toolCalls: [{ name: 'read', input: { path: 'a.txt' } }] };
  const provider = new ScriptedProvider([read, read, read, { toolCalls: [{ name: 'write', input: { path: 'b.txt', content: 'progress' } }] }, read, read, read, { text: 'done' }]);
  const steps: string[] = [];
  await runAgent(
    { provider, model: 't', env, tools: fsTools(), plugins: [stuckDetector({ repeatThreshold: 3, cooldownTurns: 1, noProgressTurns: 0 })], sinks: [(e) => e.type === 'custom' && e.name === 'stuck' && steps.push((e.data as any).step)] },
    'go',
  );
  assert.deepEqual(steps, ['nudge', 'nudge']);
});

test('stuckDetector detects edit oscillation', async () => {
  const env = new MemoryEnvironment({ 'x.ts': 'A\n' });
  let i = 0;
  const provider = new ScriptedProvider(
    [
      () => {
        i++;
        if (i === 1) return { toolCalls: [{ name: 'read', input: { path: 'x.ts' } }] };
        if (i > 8) return { text: 'stop' };
        return i % 2 === 0
          ? { toolCalls: [{ name: 'edit', input: { path: 'x.ts', old_string: 'A', new_string: 'B' } }] }
          : { toolCalls: [{ name: 'edit', input: { path: 'x.ts', old_string: 'B', new_string: 'A' } }] };
      },
    ],
    { onExhausted: 'repeat-last' },
  );
  const found: string[] = [];
  await runAgent({ provider, model: 't', env, tools: fsTools(), plugins: [stuckDetector({ cooldownTurns: 1 })], sinks: [(e) => e.type === 'custom' && e.name === 'stuck' && found.push((e.data as any).signal)] }, 'go');
  assert.ok(found.includes('oscillation'), found.join(','));
});

test('budgetGovernor warns, wraps up, then stops with budget_exceeded (shared pool)', async () => {
  const env = new MemoryEnvironment({ 'a.txt': 'x' });
  const pool = new BudgetPool({ maxTurns: 5 });
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'ls', input: {} }] }], { onExhausted: 'repeat-last' });
  const r = await runAgent({ provider, model: 't', env, tools: fsTools(), plugins: [budgetGovernor({ pool, maxTurns: 5 })] }, 'go');
  assert.equal(r.status, 'budget_exceeded');
  const all = JSON.stringify(provider.requests.at(-1)!.messages);
  assert.match(all, /Budget check/);
  assert.match(all, /BUDGET EXHAUSTED/);
  assert.ok(pool.turns >= 5);
});

test('budgetGovernor states the limits in the system prompt only with announce (and visibility) on', async () => {
  assert.equal(budgetBrief({}), null);
  const brief = budgetBrief({ maxTurns: 150, maxCostUsd: 0.4, maxWallClockMs: 30 * 60_000 })!;
  assert.match(brief, /150 model calls \(each of your responses is one\), \$0\.4 of model cost, 30 minutes/);
  assert.match(brief, /read several files with one command/);
  const systemOf = async (opts: Parameters<typeof budgetGovernor>[0]) => {
    const provider = new ScriptedProvider([{ text: 'done' }]);
    await runAgent({ provider, model: 't', env: new MemoryEnvironment(), plugins: [budgetGovernor(opts)] }, 'go');
    return JSON.stringify(provider.requests[0].system);
  };
  assert.match(await systemOf({ maxTurns: 40, announce: true }), /# Budget.*40 model calls/);
  assert.doesNotMatch(await systemOf({ maxTurns: 40 }), /# Budget/);
  assert.doesNotMatch(await systemOf({ maxTurns: 40, announce: true, visibleToAgent: false }), /# Budget/);
  assert.doesNotMatch(await systemOf({ announce: true }), /# Budget/);
});

test('autoContinue blocks hand-back questions', async () => {
  assert.ok(looksLikeHandBack('I fixed the bug. Would you like me to also add tests?'));
  assert.ok(!looksLikeHandBack('All tests pass. The fix handles empty input.'));
  const env = new MemoryEnvironment();
  const provider = new ScriptedProvider([{ text: 'Done with part one. Should I continue with part two?' }, { text: 'Completed both parts; tests pass.' }]);
  const r = await runAgent({ provider, model: 't', env, plugins: [autoContinue()] }, 'do parts one and two');
  assert.equal(r.status, 'completed');
  assert.equal(provider.callCount, 2);
  assert.match(JSON.stringify(provider.requests[0].system), /running autonomously/);
});

test('protectedPaths denies writes via tools and shell; killSwitch and steerFile', async () => {
  assert.deepEqual(shellWriteTargets('echo hi > tests/a.test.ts && sed -i "" s/a/b/ src/x.ts').sort(), ['src/x.ts', 'tests/a.test.ts']);
  const env = new MemoryEnvironment({ 'tests/a.test.ts': 'assert(1)' }).onExec(() => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 0 }));
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'write', input: { path: 'tests/b.test.ts', content: 'x' } }, { name: 'bash', input: { command: 'rm tests/a.test.ts' } }, { name: 'write', input: { path: 'src/ok.ts', content: 'x' } }] },
    { text: 'ok' },
  ]);
  await runAgent({ provider, model: 't', env, tools: [...fsTools(), bashTool()], plugins: [protectedPaths({ patterns: ['tests/**'] })] }, 'go');
  const res = provider.requests[1].messages.at(-1)!.content as any[];
  assert.match(res[0].content, /protected/);
  assert.match(res[1].content, /protected/);
  assert.match(res[2].content, /Created/);

  const env2 = new MemoryEnvironment({ 'STEER.md': 'focus on the parser first' });
  const p2 = new ScriptedProvider([{ toolCalls: [{ name: 'ls', input: {} }] }, (req) => {
    assert.match(JSON.stringify(req.messages), /OPERATOR STEERING/);
    return { toolCalls: [{ name: 'write', input: { path: 'AGENT_STOP', content: '' } }] };
  }, { toolCalls: [{ name: 'ls', input: {} }] }], { onExhausted: 'repeat-last' });
  const r2 = await runAgent({ provider: p2, model: 't', env: env2, tools: fsTools(), plugins: [steerFile(), killSwitch()] }, 'go');
  assert.equal(r2.status, 'aborted');
  assert.equal(await env2.readFile('STEER.md'), '');
});

test('denyAndContinue escalates after consecutive denials; modelApprover uses side call accounting', async () => {
  const env = new MemoryEnvironment().onExec(() => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 0 }));
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'bash', input: { command: 'git push' } }] }], { onExhausted: 'repeat-last' });
  const r = await runAgent({ provider, model: 't', env, tools: [bashTool()], hooks: [{ event: 'tool.call', handler: () => ({ decision: 'ask', reason: 'push needs approval' }) }], permissions: denyAndContinue({ maxConsecutive: 3 }) }, 'go');
  assert.equal(r.status, 'blocked');

  const judge = new ScriptedProvider([{ text: '{"decision":"allow","reason":"running tests is in scope"}' }], { onExhausted: 'repeat-last' });
  const p2 = new ScriptedProvider([{ toolCalls: [{ name: 'bash', input: { command: 'npm test' } }] }, { text: 'done' }]);
  const r2 = await runAgent({ provider: p2, model: 't', env, tools: [bashTool()], hooks: [{ event: 'tool.call', handler: () => ({ decision: 'ask', reason: 'shell' }) }], permissions: modelApprover({ provider: judge, model: 'judge' }) }, 'run the tests');
  assert.equal(r2.status, 'completed');
  assert.equal(judge.callCount, 1);
  assert.equal(r2.usage.modelCalls, 3, 'approver call accounted to the session');
  assert.match(JSON.stringify(judge.requests[0].messages), /run the tests/);
});

test('defer pauses before execution; resume executes the approved pending call', async () => {
  const dir = tmp();
  try {
    const journal = path.join(dir, 'j.jsonl');
    const env = new MemoryEnvironment();
    const provider = new ScriptedProvider([{ toolCalls: [{ name: 'write', input: { path: 'deploy.txt', content: 'prod' } }] }, { text: 'deployed' }]);
    const approved = new Set<string>();
    const gate = { event: 'tool.call' as const, matcher: 'write', handler: ({ payload }: any) => (approved.has(payload.call.id) ? { decision: 'allow' as const } : { decision: 'defer' as const, reason: 'needs human approval' }) };
    const r = await runAgent({ provider, model: 't', env, tools: fsTools(), hooks: [gate], sinks: [jsonlJournal(journal)] }, 'deploy');
    assert.equal(r.status, 'deferred');
    assert.equal(await env.exists('deploy.txt'), false);
    const loaded = loadJournal(journal);
    const last = loaded.epochs.get(0)!.at(-1)!;
    const callId = (last.content[0] as any).id;
    approved.add(callId);
    const input = resumeInput(loaded, { pending: 'execute', force: true })!;
    const r2 = await runAgent({ provider, model: 't', env, tools: fsTools(), hooks: [gate] }, input);
    assert.equal(r2.status, 'completed');
    assert.equal(await env.readFile('deploy.txt'), 'prod');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('crash → resume → crash → resume loads only the last root session from a shared journal', async () => {
  const dir = tmp();
  try {
    const journal = path.join(dir, 'j.jsonl');
    const env = new MemoryEnvironment();
    await env.writeFile('a.txt', 'A');
    // A sink that "crashes" (stops recording) right after the assistant message issuing `crashOn`.
    const crashingSink = (crashOn: string) => {
      const sink = jsonlJournal(journal);
      let dead = false;
      return (e: AgentEvent) => {
        if (dead) return;
        sink(e);
        if (e.type === 'message' && e.message.content.some((p) => p.type === 'tool_call' && p.id === crashOn)) dead = true;
      };
    };
    const read = (id: string) => ({ toolCalls: [{ id, name: 'read', input: { path: 'a.txt' } }] });

    const p1 = new ScriptedProvider([read('call_1'), read('call_2')]);
    await runAgent({ provider: p1, model: 't', env, tools: fsTools(), sinks: [crashingSink('call_2')] }, 'task');

    const in1 = resumeInput(loadJournal(journal), { tools: fsTools() })!;
    assert.deepEqual(validateTranscript(in1), []);
    const p2 = new ScriptedProvider([read('call_3')]);
    await runAgent({ provider: p2, model: 't', env, tools: fsTools(), sinks: [crashingSink('call_3')] }, in1);

    const loaded = loadJournal(journal);
    assert.equal(loaded.lastEpoch, 0);
    const in2 = resumeInput(loaded, { tools: fsTools() })!;
    const ids = in2.flatMap((m) => m.content.filter((p) => p.type === 'tool_call').map((p: any) => p.id));
    assert.deepEqual(ids, ['call_1', 'call_2', 'call_3'], 'one copy of each call, from the latest session');
    assert.deepEqual(validateTranscript(in2), []);
    assert.equal(in2.filter((m) => m.meta?.kind === 'prompt').length, 1);

    // An explicit sessionId still selects that session.
    const first = loadJournal(journal, { sessionId: JSON.parse(readFileSync(journal, 'utf8').split('\n')[0]).sessionId });
    assert.deepEqual(first.epochs.get(0)!.flatMap((m) => m.content.filter((p) => p.type === 'tool_call').map((p: any) => p.id)), ['call_1', 'call_2']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('journal resume marks interrupted calls by effect', () => {
  const msgs: Message[] = [
    { role: 'user', content: [{ type: 'text', text: 'task' }], meta: { kind: 'prompt' } },
    { role: 'assistant', content: [{ type: 'tool_call', id: 'c1', name: 'read', input: {} }, { type: 'tool_call', id: 'c2', name: 'bash', input: {} }] },
  ];
  const input = resumeInput({ epochs: new Map([[0, msgs]]), lastEpoch: 0, events: 2 }, { tools: fsTools().concat(bashTool()) })!;
  const results = input[2].content as any[];
  assert.match(results[0].content, /safe to re-run/);
  assert.match(results[1].content, /effects are unknown/);
  assert.deepEqual(validateTranscript(input), []);
});

test('transcript validation + repair', () => {
  const bad: Message[] = [
    { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    { role: 'assistant', content: [{ type: 'tool_call', id: 'a', name: 'x', input: {} }] },
    { role: 'user', content: [{ type: 'text', text: 'no result here' }] },
    { role: 'user', content: [{ type: 'tool_result', callId: 'zzz', content: 'orphan' }] },
  ];
  assert.ok(validateTranscript(bad).length >= 2);
  const fixed = repairTranscript(bad);
  assert.deepEqual(validateTranscript(fixed), []);
});

test('loopJudge injects advice when a semantic loop is confirmed', async () => {
  const env = new MemoryEnvironment({ 'a.txt': 'x' });
  const judge = new ScriptedProvider([{ text: '{"loop": true, "confidence": 0.95, "pattern": "re-reading a.txt", "advice": "stop reading, write the fix"}' }], { onExhausted: 'repeat-last' });
  let n = 0;
  const provider = new ScriptedProvider([(req) => (++n < 8 ? { toolCalls: [{ name: 'read', input: { path: 'a.txt', offset: 1 + (n % 2) } }] } : { text: 'end' })], { onExhausted: 'repeat-last' });
  await runAgent({ provider, model: 't', env, tools: fsTools(), plugins: [loopJudge({ provider: judge, model: 'j', afterTurns: 3, minInterval: 1, maxInterval: 2 })] }, 'go');
  assert.ok(judge.callCount >= 1);
  assert.match(JSON.stringify(provider.requests.at(-1)!.messages), /stop reading, write the fix/);
});

test('outer loop: markdown tasks, verification, git checkpoints, parking', async () => {
  const dir = tmp();
  try {
    execSync('git init -q && git commit -q --allow-empty -m init', { cwd: dir, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    writeFileSync(path.join(dir, 'PLAN.md'), '# Plan\n- [ ] create a.txt\n- [ ] create impossible.txt\n');
    const env = new LocalEnvironment({ cwd: dir });
    const tasks = markdownTaskSource('PLAN.md', env);
    const result = await runOuterLoop({
      env,
      tasks,
      maxEpisodes: 6,
      parkAfter: 2,
      taskVerifiers: [customVerifier('file-exists', async ({ env: e, meta }) => e.exists(String((meta?.task as { title: string }).title).replace('create ', '')))],
      session: (ctx) => ({
        provider: new ScriptedProvider([
          ctx.task?.title.includes('a.txt') ? { toolCalls: [{ name: 'write', input: { path: 'a.txt', content: 'A' } }] } : { text: 'cannot' },
          { text: 'episode done' },
        ]),
        model: 't',
        env,
        tools: fsTools(),
      }),
      prompt: (ctx) => `Do: ${ctx.task?.title}`,
    });
    const plan = readFileSync(path.join(dir, 'PLAN.md'), 'utf8');
    assert.match(plan, /\[x\] create a.txt/);
    assert.match(plan, /\[~\] create impossible.txt/);
    assert.equal(result.status, 'parked');
    const log = execSync('git log --oneline', { cwd: dir }).toString();
    assert.match(log, /verified/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('outer loop: a repeated identical "Fix:" task is marked on its own open line', async () => {
  const env = new MemoryEnvironment();
  await env.writeFile('PLAN.md', '- [x] build it\n');
  const tasks = markdownTaskSource('PLAN.md', env);
  let goalRuns = 0;
  const result = await runOuterLoop({
    env,
    tasks,
    maxEpisodes: 8,
    goalVerifiers: [customVerifier('suite', async () => ({ pass: ++goalRuns >= 3, feedback: 'tests failing' }))],
    taskVerifiers: [customVerifier('ok', async () => true)],
    session: () => ({ provider: new ScriptedProvider([{ text: 'fixed' }]), model: 't', env }),
    prompt: (ctx) => `Do: ${ctx.task?.title}`,
  });
  assert.equal(result.status, 'complete');
  assert.equal(result.episodes.filter((e) => e.outcome === 'green').length, 2);
  const plan = await env.readFile('PLAN.md');
  assert.equal(plan.match(/- \[x\] Fix: suite — tests failing/g)?.length, 2, plan);
  assert.doesNotMatch(plan, /- \[ \]/);
});

test('outer loop: errored sessions are never green; a repeated session error opens the circuit', async () => {
  const env = new MemoryEnvironment();
  await env.writeFile('PLAN.md', '- [ ] one\n- [ ] two\n- [ ] three\n');
  const result = await runOuterLoop({
    env,
    tasks: markdownTaskSource('PLAN.md', env),
    maxEpisodes: 10,
    taskVerifiers: [customVerifier('weak', async () => true)],
    session: () => ({ provider: new ScriptedProvider([() => { throw new Error('401 invalid x-api-key'); }]), model: 't', env }),
    prompt: (ctx) => `Do: ${ctx.task?.title}`,
  });
  assert.equal(result.status, 'circuit_open');
  assert.match(result.reason ?? '', /same session error: 401 invalid x-api-key/);
  assert.equal(result.episodes.length, 2);
  assert.ok(result.episodes.every((e) => e.outcome === 'red' && e.result.status === 'error'));
  assert.doesNotMatch(await env.readFile('PLAN.md'), /\[x\]/);

  // A one-off error is fed back as findings and the next attempt can still go green.
  await env.writeFile('PLAN.md', '- [ ] one\n');
  let n = 0;
  const findings: Array<string | undefined> = [];
  const r2 = await runOuterLoop({
    env,
    tasks: markdownTaskSource('PLAN.md', env),
    maxEpisodes: 5,
    taskVerifiers: [customVerifier('weak', async () => true)],
    session: (ctx) => {
      findings.push(ctx.findings);
      return { provider: new ScriptedProvider([() => { if (n++ === 0) throw new Error('transient'); return { text: 'done' }; }]), model: 't', env };
    },
    prompt: () => 'go',
  });
  assert.equal(r2.status, 'complete');
  assert.deepEqual(r2.episodes.map((e) => e.outcome), ['red', 'green', 'objective-complete']);
  assert.match(findings[1] ?? '', /agent ended with status error: transient/);
});

test('gitCheckpoints commits on session end; diffIntegrityVerifier flags added skips', async () => {
  const dir = tmp();
  try {
    const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    execSync('git init -q', { cwd: dir, env: gitEnv });
    writeFileSync(path.join(dir, 'a.test.ts'), "it('works', () => { expect(1).toBe(1) })\n");
    execSync('git add -A && git commit -q -m base', { cwd: dir, env: gitEnv });
    const env = new LocalEnvironment({ cwd: dir });
    writeFileSync(path.join(dir, 'a.test.ts'), "it.skip('works', () => { expect(1).toBe(1) })\n");
    const v = await diffIntegrityVerifier().verify({ env });
    assert.equal(v.pass, false);
    assert.match(v.feedback, /skip/);

    const provider = new ScriptedProvider([{ toolCalls: [{ name: 'write', input: { path: 'new.txt', content: 'n' } }] }, { text: 'done' }]);
    await runAgent({ provider, model: 't', env, tools: fsTools(), plugins: [gitCheckpoints({ on: ['stop'] })] }, 'go');
    const log = execSync('git log --oneline', { cwd: dir }).toString();
    assert.match(log, /checkpoint: session completed/);
    assert.ok(existsSync(path.join(dir, 'new.txt')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fileVerifier', async () => {
  const env = new MemoryEnvironment({ 'out.md': '# Report\nresult: 42' });
  assert.equal((await fileVerifier({ mustExist: ['out.md'], contains: [{ path: 'out.md', pattern: 'result: \\d+' }] }).verify({ env })).pass, true);
  assert.equal((await fileVerifier({ mustNotExist: ['out.md'] }).verify({ env })).pass, false);
});
