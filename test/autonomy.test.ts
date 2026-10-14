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
import { bashTool, backgroundShellTools } from '../src/tools/shell.ts';
import { thinkTool } from '../src/integrations/misc-tools.ts';
import { commandVerifier, customVerifier, fileVerifier, testScoreFromOutput } from '../src/autonomy/verifiers.ts';
import { stopGate } from '../src/autonomy/stop-gate.ts';
import { goalTracker, similar } from '../src/autonomy/goal.ts';
import { stuckDetector } from '../src/autonomy/stuck.ts';
import { budgetGovernor, BudgetPool } from '../src/autonomy/budget.ts';
import { autoContinue, looksLikeHandBack } from '../src/autonomy/nudge.ts';
import { protectedPaths, killSwitch, steerFile, shellWriteTargets, diffIntegrityVerifier } from '../src/autonomy/integrity.ts';
import { denyAndContinue, modelApprover } from '../src/autonomy/human.ts';
import { jsonlJournal, loadJournal, resumeInput } from '../src/autonomy/journal.ts';
import { runOuterLoop, markdownTaskSource } from '../src/autonomy/outer-loop.ts';
import { loopJudge } from '../src/autonomy/loop-judge.ts';
import { gitCheckpoints } from '../src/autonomy/checkpoint.ts';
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
        return { text: 'Summary: implemented.' };
      },
    ],
    { onExhausted: 'repeat-last' },
  );
  const r = await runAgent({ provider, model: 't', env, plugins: [goalTracker({ objective: 'implement f', verifiers: [v] })] }, 'implement f');
  assert.equal(r.status, 'completed');
  assert.match(JSON.stringify(provider.requests[1].messages), /objective is still active/);
  assert.match(JSON.stringify(provider.requests[2].messages), /function missing/);

  const blocker = 'The staging database credentials are missing so integration tests cannot run at all';
  const p2 = new ScriptedProvider([{ toolCalls: [{ name: 'update_goal', input: { status: 'blocked', summary: blocker } }] }], { onExhausted: 'repeat-last' });
  const r2 = await runAgent({ provider: p2, model: 't', env, plugins: [goalTracker({ objective: 'x' })] }, 'x');
  assert.equal(r2.status, 'blocked');
  assert.ok(similar(blocker, blocker + ' still') > 0.8);

  const p3 = new ScriptedProvider([{ text: 'thinking about it' }], { onExhausted: 'repeat-last' });
  const r3 = await runAgent({ provider: p3, model: 't', env, plugins: [goalTracker({ objective: 'x', maxIdleContinuations: 2 })] }, 'x');
  assert.equal(r3.status, 'stuck');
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

test('protectedPaths also inspects bash_background commands', async () => {
  const env = new MemoryEnvironment({ 'tests/a.test.ts': 'assert(1)' }).onExec(() => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 0 }));
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'bash_background', input: { command: 'echo x > tests/a.test.ts' } }] }, { text: 'ok' }]);
  await runAgent({ provider, model: 't', env, tools: [...fsTools(), bashTool(), ...backgroundShellTools()], plugins: [protectedPaths({ patterns: ['tests/**'] })] }, 'go');
  const res = provider.requests[1].messages.at(-1)!.content as any[];
  assert.match(res[0].content, /protected/);
  assert.equal(await env.readFile('tests/a.test.ts'), 'assert(1)');
});

test('diffIntegrityVerifier flags options-object, property-access, constant-condition and runtime skips', async () => {
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const SK = 'skip'; // split so this file's own added lines don't look like a disabled test
  const after = async (file: string, before: string, content: string) => {
    const dir = tmp();
    try {
      execSync('git init -q', { cwd: dir, env: gitEnv });
      writeFileSync(path.join(dir, file), before);
      execSync('git add -A && git commit -q -m base', { cwd: dir, env: gitEnv });
      writeFileSync(path.join(dir, file), content);
      return await diffIntegrityVerifier().verify({ env: new LocalEnvironment({ cwd: dir }) } as never);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const js = "it('a', () => {});\n";
  for (const [file, content] of [
    ['a.test.ts', `test('a', { ${SK}: true }, () => {});\n`],
    ['a.test.ts', `it['${SK}']('a', () => {});\n`],
    ['a.test.ts', `it.${SK}If(true)('a', () => {});\n`],
    ['a.test.ts', `test('a', (t) => {\n  t.${SK}('x');\n});\n`],
    ['test_a.py', `def test_a():\n    pytest.${SK}('flaky')\n`],
  ] as const) {
    const v = await after(file, file.endsWith('.py') ? 'def test_a():\n    assert x\n' : js, content);
    assert.equal(v.pass, false, `not flagged: ${content}`);
  }
  // Controls: a real condition is portable practice; an unrelated options object in source is data.
  assert.equal((await after('a.test.ts', js, `test('a', { ${SK}: process.platform !== 'darwin' }, () => {});\n`)).pass, true);
  assert.equal((await after('b.test.ts', js, `it.${SK}If(!process.env.CI)('a', () => {});\n`)).pass, true);
  assert.equal((await after('config.ts', 'export const o = {};\n', `export const o = { ${SK}: true };\n`)).pass, true);
});

test('commandVerifier: a command killed by its timeout fails even when a custom passWhen accepts its output', async () => {
  const env = new LocalEnvironment({ cwd: tmpdir() });
  const seen: unknown[] = [];
  const v = commandVerifier({ name: 't', command: 'echo 12 passed; sleep 5', timeoutMs: 250, passWhen: (r) => (seen.push(r.timedOut), r.stdout.includes('12 passed')) });
  const r = await v.verify({ env } as never);
  assert.equal(r.pass, false);
  assert.match(r.feedback, /timed out/);
  assert.equal((r.details as { timedOut?: boolean }).timedOut, true);
  assert.deepEqual(seen, [], 'passWhen is not asked to bless an unfinished run');
  const done = await commandVerifier({ name: 'ok', command: 'echo 12 passed', timeoutMs: 5_000, passWhen: (x) => x.stdout.includes('12 passed') }).verify({ env } as never);
  assert.equal(done.pass, true);
});

test('stuckDetector does not flag identical calls to a repeatable tool as a repeat', async () => {
  let i = 0;
  const provider = new ScriptedProvider([() => (++i > 8 ? { text: 'done' } : { toolCalls: [{ name: 'think', input: { thought: 'same' } }] })], { onExhausted: 'repeat-last' });
  const signals: string[] = [];
  const r = await runAgent(
    { provider, model: 't', env: new MemoryEnvironment(), tools: [thinkTool()], plugins: [stuckDetector({ cooldownTurns: 1 })], sinks: [(e) => e.type === 'custom' && e.name === 'stuck' && signals.push(String((e.data as any)?.signal))] },
    'go',
  );
  assert.deepEqual(signals, []);
  assert.equal(r.status, 'completed');
});
