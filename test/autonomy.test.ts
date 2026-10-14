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
import { budgetGovernor, BudgetPool } from '../src/autonomy/budget.ts';
import { autoContinue, looksLikeHandBack } from '../src/autonomy/nudge.ts';
import { protectedPaths, killSwitch, steerFile, shellWriteTargets, diffIntegrityVerifier } from '../src/autonomy/integrity.ts';
import { denyAndContinue, modelApprover } from '../src/autonomy/human.ts';
import { jsonlJournal, loadJournal, resumeInput } from '../src/autonomy/journal.ts';
import { runOuterLoop, markdownTaskSource, featureListTaskSource } from '../src/autonomy/outer-loop.ts';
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

const gitEnvVars = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const sh = (cwd: string, cmd: string) => execSync(cmd, { cwd, stdio: 'pipe', env: gitEnvVars }).toString();

test('outer loop: a task the agent ticks itself does not count as done when verification fails', async () => {
  const env = new MemoryEnvironment({ 'PLAN.md': '- [ ] implement foo\n- [ ] implement bar\n' });
  const result = await runOuterLoop({
    env,
    tasks: markdownTaskSource('PLAN.md', env),
    maxEpisodes: 4,
    parkAfter: 2,
    taskVerifiers: [customVerifier('tests', async () => false)],
    prompt: () => 'do the task and update PLAN.md',
    session: () => ({
      provider: new ScriptedProvider([
        // the agent ticks both tasks, but nothing passes verification
        { toolCalls: [{ name: 'read', input: { path: 'PLAN.md' } }] },
        { toolCalls: [{ name: 'write', input: { path: 'PLAN.md', content: '- [x] implement foo\n- [x] implement bar\n' } }] },
        { text: 'done' },
      ]),
      model: 't',
      env,
      tools: fsTools(),
    }),
  });
  assert.notEqual(result.status, 'complete');
  assert.deepEqual(result.episodes.map((e) => e.outcome), ['red', 'parked', 'red', 'parked']);
  assert.equal(await env.readFile('PLAN.md'), '- [~] implement foo <!-- parked after 2 attempts: tests: tests failed -->\n- [~] implement bar <!-- parked after 2 attempts: tests: tests failed -->\n');
});

test('markdownTaskSource: duplicate titles update the handed-out line, not the first match', async () => {
  const env = new MemoryEnvironment({ 'PLAN.md': '- [x] Fix: lint — 3 errors\n' });
  const tasks = markdownTaskSource('PLAN.md', env);
  assert.equal(await tasks.next(), null);
  await tasks.add!(['Fix: lint — 3 errors']);
  const t = await tasks.next();
  assert.ok(t);
  await tasks.update(t, 'done');
  assert.equal(await tasks.next(), null);
  assert.equal(await env.readFile('PLAN.md'), '- [x] Fix: lint — 3 errors\n- [x] Fix: lint — 3 errors\n');
});

test('featureListTaskSource: update(todo) clears passes', async () => {
  const env = new MemoryEnvironment({ 'features.json': JSON.stringify([{ id: 'a', description: 'A', passes: true }]) });
  const tasks = featureListTaskSource('features.json', env);
  await tasks.update((await tasks.list())[0], 'todo');
  assert.equal((await tasks.next())?.id, 'a');
});

test('outer loop: integrity rollback keeps uncommitted work that predates the loop (baseline checkpoint)', async () => {
  const dir = tmp();
  try {
    sh(dir, 'git init -q');
    writeFileSync(path.join(dir, 'a.txt'), 'committed\n');
    sh(dir, 'git add -A && git commit -qm init');
    writeFileSync(path.join(dir, 'a.txt'), 'USER UNCOMMITTED EDIT\n');
    writeFileSync(path.join(dir, 'notes.md'), 'user untracked notes\n');
    const env = new LocalEnvironment({ cwd: dir });
    const run = (git?: { commit?: boolean; rollbackOnIntegrityFailure?: boolean }) =>
      runOuterLoop({
        env,
        git,
        maxEpisodes: 1,
        integrity: [customVerifier('integrity', async () => false)],
        prompt: () => 'go',
        session: () => ({ provider: new ScriptedProvider([{ toolCalls: [{ name: 'write', input: { path: 'cheat.txt', content: 'x' } }] }, { text: 'done' }]), model: 't', env, tools: fsTools() }),
      });
    // rollback without commits cannot protect the dirty tree → refuse up front
    await assert.rejects(run({ rollbackOnIntegrityFailure: true }), /uncommitted changes/);
    const r = await run();
    assert.equal(r.episodes[0].outcome, 'rolled-back');
    assert.equal(readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'USER UNCOMMITTED EDIT\n');
    assert.equal(readFileSync(path.join(dir, 'notes.md'), 'utf8'), 'user untracked notes\n');
    assert.equal(existsSync(path.join(dir, 'cheat.txt')), false);
    assert.match(sh(dir, 'git log --format=%s'), /outer-loop baseline/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('outer loop: a workspace inside a larger repo never commits or resets the parent repo', async () => {
  const dir = tmp();
  try {
    sh(dir, 'git init -q && mkdir ws');
    writeFileSync(path.join(dir, 'outside.txt'), 'committed\n');
    sh(dir, 'git add -A && git commit -qm init');
    writeFileSync(path.join(dir, 'outside.txt'), 'parent repo uncommitted edit\n');
    const env = new LocalEnvironment({ cwd: path.join(dir, 'ws') });
    const r = await runOuterLoop({
      env,
      maxEpisodes: 2,
      integrity: [customVerifier('integrity', async () => false)],
      prompt: () => 'go',
      session: () => ({ provider: new ScriptedProvider([{ text: 'done' }]), model: 't', env }),
    });
    assert.equal(r.episodes[0].outcome, 'rolled-back');
    assert.equal(readFileSync(path.join(dir, 'outside.txt'), 'utf8'), 'parent repo uncommitted edit\n');
    assert.equal(sh(dir, 'git log --format=%s').trim(), 'init');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('gitCheckpoints({ branch }) resumes an existing checkpoint branch instead of resetting it', async () => {
  const dir = tmp();
  try {
    sh(dir, 'git init -q -b main');
    writeFileSync(path.join(dir, 'a.txt'), '1\n');
    sh(dir, 'git add -A && git commit -qm init');
    const env = new LocalEnvironment({ cwd: dir });
    const session = (content: string) =>
      runAgent({ provider: new ScriptedProvider([{ toolCalls: [{ name: 'read', input: { path: 'a.txt' } }] }, { toolCalls: [{ name: 'write', input: { path: 'a.txt', content } }] }, { text: 'done' }]), model: 't', env, tools: fsTools(), plugins: [gitCheckpoints({ branch: 'agent' })] }, 'go');
    await session('session one\n');
    const firstTip = sh(dir, 'git rev-parse agent').trim();
    sh(dir, 'git checkout -q main');
    await session('session two\n');
    assert.equal(sh(dir, 'git rev-parse --abbrev-ref HEAD').trim(), 'agent');
    assert.equal(sh(dir, 'git rev-parse agent~1').trim(), firstTip);
    assert.equal(sh(dir, 'git show agent:a.txt'), 'session two\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loopJudge, denyAndContinue and gitCheckpoints keep per-session state when reused across sessions', async () => {
  // denyAndContinue: two denials in session 1 must not count toward session 2's escalation.
  const deny = denyAndContinue({ maxConsecutive: 3 });
  const env = new MemoryEnvironment().onExec(() => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 0 }));
  const ask = [{ event: 'tool.call' as const, handler: () => ({ decision: 'ask' as const, reason: 'needs approval' }) }];
  const twoDenials = () => new ScriptedProvider([1, 2].map(() => ({ toolCalls: [{ name: 'bash', input: { command: 'git push' } }] })).concat([{ text: 'gave up' } as any]));
  assert.equal((await runAgent({ provider: twoDenials(), model: 't', env, tools: [bashTool()], hooks: ask, permissions: deny }, 'a')).status, 'completed');
  assert.equal((await runAgent({ provider: twoDenials(), model: 't', env, tools: [bashTool()], hooks: ask, permissions: deny }, 'b')).status, 'completed');

  // loopJudge: turn numbers restart per session, so session 2 is judged from afterTurns again.
  const judge = new ScriptedProvider([{ text: '{"loop": false, "confidence": 0}' }], { onExhausted: 'repeat-last' });
  const lj = loopJudge({ provider: judge, model: 'j', afterTurns: 2, minInterval: 50, maxInterval: 50 });
  const reads = () => new ScriptedProvider([1, 2, 3].map(() => ({ toolCalls: [{ name: 'read', input: { path: 'a.txt' } }] })).concat([{ text: 'end' } as any]));
  const env2 = new MemoryEnvironment({ 'a.txt': 'x' });
  await runAgent({ provider: reads(), model: 't', env: env2, tools: fsTools(), plugins: [lj] }, 'a');
  const afterFirst = judge.callCount;
  await runAgent({ provider: reads(), model: 't', env: env2, tools: fsTools(), plugins: [lj] }, 'b');
  assert.ok(afterFirst >= 1 && judge.callCount > afterFirst, `judge calls: ${afterFirst} then ${judge.callCount}`);

  // gitCheckpoints: one instance, two workspaces — the second repo gets its own checkpoint.
  const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
  const dirs = [tmp(), tmp()];
  try {
    const cp = gitCheckpoints({ on: ['stop'] });
    for (const d of dirs) {
      execSync('git init -q && git commit -q --allow-empty -m base', { cwd: d, env: gitEnv });
      const provider = new ScriptedProvider([{ toolCalls: [{ name: 'write', input: { path: 'f.txt', content: d } }] }, { text: 'done' }]);
      await runAgent({ provider, model: 't', env: new LocalEnvironment({ cwd: d }), tools: fsTools(), plugins: [cp] }, 'write');
      assert.match(execSync('git log --oneline', { cwd: d }).toString(), /checkpoint/, `checkpoint in ${d}`);
    }
  } finally {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  }
});

test('gitCheckpoints does not commit the enclosing repository from a subdirectory workspace', async () => {
  const dir = tmp();
  try {
    const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
    execSync('git init -q && git commit -q --allow-empty -m base && mkdir -p sub', { cwd: dir, env: gitEnv });
    writeFileSync(path.join(dir, 'user-notes.md'), 'uncommitted user work\n');
    const events: AgentEvent[] = [];
    const provider = new ScriptedProvider([{ toolCalls: [{ name: 'write', input: { path: 'f.txt', content: 'x' } }] }, { text: 'done' }]);
    await runAgent({ provider, model: 't', env: new LocalEnvironment({ cwd: path.join(dir, 'sub') }), tools: fsTools(), plugins: [gitCheckpoints({ on: ['stop'] })], sinks: [(e) => void events.push(e)] }, 'write');
    assert.equal(execSync('git rev-list --count HEAD', { cwd: dir }).toString().trim(), '1', 'no checkpoint commit in the parent repo');
    assert.match(execSync('git status --porcelain', { cwd: dir }).toString(), /user-notes\.md/);
    assert.ok(events.some((e) => e.type === 'custom' && e.name === 'checkpoint.disabled'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
