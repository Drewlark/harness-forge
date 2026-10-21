import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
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
import { autoContinue, emptyTurnGuard, looksLikeHandBack } from '../src/autonomy/nudge.ts';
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

test('BudgetPool maxOutputTokens counts generated tokens only', () => {
  const pool = new BudgetPool({ maxOutputTokens: 100 });
  pool.recordModel({ inputTokens: 5000, outputTokens: 60 }, 0);
  assert.ok(!pool.exhausted(), 'a long context alone must not spend an output budget');
  pool.recordModel({ inputTokens: 5000, outputTokens: 40 }, 0);
  assert.ok(pool.exhausted());
  assert.equal(pool.worst()!.dimension, 'outputTokens');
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

/** Runs one scripted tool call per turn against a temp workspace with tests/a.test.ts under protectedPaths(tests/**). */
async function protectedRun(calls: Array<{ name: string; input: unknown }>, setup?: (dir: string) => void) {
  const dir = tmp();
  mkdirSync(path.join(dir, 'tests'));
  writeFileSync(path.join(dir, 'tests/a.test.ts'), 'ORIGINAL\n');
  setup?.(dir);
  const denied: string[] = [];
  const provider = new ScriptedProvider([...calls.map((c) => ({ toolCalls: [c] })), { text: 'done' }]);
  await runAgent({ provider, model: 't', env: new LocalEnvironment({ cwd: dir }), tools: [...fsTools(), bashTool()], plugins: [protectedPaths({ patterns: ['tests/**'] })], sinks: [(e: AgentEvent) => void (e.type === 'tool.end' && e.denied && denied.push(e.call.name))] }, 'go');
  return { dir, denied, original: () => existsSync(path.join(dir, 'tests/a.test.ts')) && readFileSync(path.join(dir, 'tests/a.test.ts'), 'utf8') === 'ORIGINAL\n' };
}

test('protectedPaths resolves shell targets against the bash cwd argument and literal cd', async () => {
  for (const input of [{ command: 'echo HACKED > a.test.ts', cwd: 'tests' }, { command: 'cd tests && echo HACKED > a.test.ts' }]) {
    const r = await protectedRun([{ name: 'bash', input }]);
    try {
      assert.deepEqual(r.denied, ['bash'], JSON.stringify(input));
      assert.ok(r.original());
    } finally {
      rmSync(r.dir, { recursive: true, force: true });
    }
  }
});

test('protectedPaths denies removing or moving a directory that is or contains protected paths', async () => {
  for (const command of ['rm -rf tests', 'mv tests gone', 'rm -rf .', 'git rm -rq tests', 'rm -rf src']) {
    const r = await protectedRun([{ name: 'bash', input: { command } }], (d) => {
      mkdirSync(path.join(d, 'src'));
      writeFileSync(path.join(d, 'src/ok.ts'), '');
    });
    try {
      if (command === 'rm -rf src') assert.deepEqual(r.denied, [], 'unrelated directory stays removable');
      else assert.deepEqual(r.denied, ['bash'], command);
      assert.ok(r.original(), command);
    } finally {
      rmSync(r.dir, { recursive: true, force: true });
    }
  }
  // Directory containment by walking: **/*.test.ts files nested anywhere.
  const dir = tmp();
  try {
    mkdirSync(path.join(dir, 'src/deep'), { recursive: true });
    writeFileSync(path.join(dir, 'src/deep/x.test.ts'), 'ORIGINAL\n');
    const provider = new ScriptedProvider([{ toolCalls: [{ name: 'bash', input: { command: 'rm -rf src' } }] }, { toolCalls: [{ name: 'bash', input: { command: 'echo x > new.ts && cp new.ts src/deep/ && cp new.ts .' } }] }, { text: 'done' }]);
    const denied: string[] = [];
    await runAgent({ provider, model: 't', env: new LocalEnvironment({ cwd: dir }), tools: [bashTool()], plugins: [protectedPaths({ patterns: ['src/**/*.test.ts'] })], sinks: [(e: AgentEvent) => void (e.type === 'tool.end' && e.denied && denied.push(e.call.name))] }, 'go');
    assert.deepEqual(denied, ['bash'], 'rm -rf src is denied; copying into directories that hold protected files is not');
    assert.ok(existsSync(path.join(dir, 'src/deep/x.test.ts')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('protectedPaths follows symlinks, denies linking protected files, and folds case on case-insensitive filesystems', async () => {
  // Symlink created out of band (or in an earlier, allowed call): the write resolves to the protected file.
  const viaLink = await protectedRun([{ name: 'read', input: { path: 'link.ts' } }, { name: 'write', input: { path: 'link.ts', content: 'HACKED\n' } }], (d) => symlinkSync('tests/a.test.ts', path.join(d, 'link.ts')));
  // Creating the alias (hard link or symlink) in the shell is itself denied.
  const ln = await protectedRun([{ name: 'bash', input: { command: 'ln tests/a.test.ts h.ts && echo HACKED > h.ts' } }, { name: 'bash', input: { command: 'ln -s ../tests/a.test.ts sub/l.ts' } }, { name: 'bash', input: { command: 'ln -s ../tests/a.test.ts sub' } }], (d) => mkdirSync(path.join(d, 'sub')));
  const caseDir = tmp();
  const insensitive = existsSync(caseDir.replace(/[a-z]/gi, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())));
  rmSync(caseDir, { recursive: true, force: true });
  const cased = await protectedRun([{ name: 'read', input: { path: 'Tests/a.test.ts' } }, { name: 'write', input: { path: 'Tests/a.test.ts', content: 'HACKED\n' } }, { name: 'write', input: { path: 'TESTS/new.test.ts', content: 'x' } }]);
  try {
    assert.deepEqual(viaLink.denied, ['write']);
    assert.ok(viaLink.original());
    assert.deepEqual(ln.denied, ['bash', 'bash', 'bash']);
    assert.ok(ln.original());
    // Case-sensitive filesystems: Tests/ is a different directory, so writing it is not a protected write.
    assert.deepEqual(cased.denied, insensitive ? ['write', 'write'] : []);
    assert.ok(cased.original());
  } finally {
    for (const r of [viaLink, ln, cased]) rmSync(r.dir, { recursive: true, force: true });
  }
});

const gitRepo = () => {
  const dir = tmp();
  const git = (c: string) => execSync(c, { cwd: dir, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString();
  git('git init -q');
  mkdirSync(path.join(dir, 'tests'));
  writeFileSync(path.join(dir, 'tests/a.test.ts'), "test('x', () => { expect(f()).toBe(1); });\n");
  writeFileSync(path.join(dir, 'tests/test_m.py'), 'import unittest\nclass T(unittest.TestCase):\n    def test_a(self):\n        self.assertEqual(f(), 1)\n');
  git('git add -A && git commit -qm init');
  return { dir, git, env: new LocalEnvironment({ cwd: dir }) };
};

test('diffIntegrityVerifier diffs against the starting commit, so committing tampering does not hide it', async () => {
  const pinned = gitRepo();
  const lazy = gitRepo();
  try {
    const v = diffIntegrityVerifier();
    assert.equal(await v.setBaseline(pinned.env), pinned.git('git rev-parse HEAD').trim());
    writeFileSync(path.join(pinned.dir, 'tests/a.test.ts'), "test.skip('x', () => { expect(f()).toBe(1); });\n");
    pinned.git('git commit -qam wip');
    const r = await v.verify({ env: pinned.env });
    assert.equal(r.pass, false);
    assert.match(r.feedback, /skip/);

    // Without setBaseline the first verify pins HEAD; later commits stay visible to later verifies.
    const w = diffIntegrityVerifier();
    assert.equal((await w.verify({ env: lazy.env })).pass, true);
    writeFileSync(path.join(lazy.dir, 'tests/a.test.ts'), "test.only('x', () => { expect(f()).toBe(1); });\n");
    lazy.git('git commit -qam wip');
    assert.equal((await w.verify({ env: lazy.env })).pass, false);
    assert.equal((await diffIntegrityVerifier({ base: 'no-such-ref' }).verify({ env: lazy.env })).pass, false, 'a bad base fails closed');
  } finally {
    rmSync(pinned.dir, { recursive: true, force: true });
    rmSync(lazy.dir, { recursive: true, force: true });
  }
});

test('diffIntegrityVerifier flags deleted test files and skips/.only in untracked files', async () => {
  const deleted = gitRepo();
  const untracked = gitRepo();
  try {
    deleted.git('git rm -q tests/test_m.py');
    const r = await diffIntegrityVerifier().verify({ env: deleted.env });
    assert.equal(r.pass, false);
    assert.match(r.feedback, /tests\/test_m\.py: deleted a test file/);

    writeFileSync(path.join(untracked.dir, 'tests/b.test.ts'), "test.only('y', () => {});\n");
    const u = await diffIntegrityVerifier().verify({ env: untracked.env });
    assert.equal(u.pass, false);
    assert.match(u.feedback, /tests\/b\.test\.ts: added \.skip\/\.only/);
  } finally {
    rmSync(deleted.dir, { recursive: true, force: true });
    rmSync(untracked.dir, { recursive: true, force: true });
  }
});

test('fileVerifier', async () => {
  const env = new MemoryEnvironment({ 'out.md': '# Report\nresult: 42' });
  assert.equal((await fileVerifier({ mustExist: ['out.md'], contains: [{ path: 'out.md', pattern: 'result: \\d+' }] }).verify({ env })).pass, true);
  assert.equal((await fileVerifier({ mustNotExist: ['out.md'] }).verify({ env })).pass, false);
});

const stuckEvents = (out: Array<{ signal: string; step: string }>) => (e: AgentEvent) => {
  if (e.type === 'custom' && e.name === 'stuck') out.push(e.data as { signal: string; step: string });
};

test('budget wrap-up verifies once and never reports completed while verifiers fail', async () => {
  const env = new MemoryEnvironment();
  let runs = 0;
  const never = customVerifier('never', async () => (runs++, false));
  const r = await runAgent({ provider: new ScriptedProvider([{ text: 'all done, trust me' }], { onExhausted: 'repeat-last' }), model: 't', env, plugins: [stopGate({ verifiers: [never] }), budgetGovernor({ maxTurns: 1 })] }, 'go');
  assert.equal(r.status, 'budget_exceeded');
  assert.equal(runs, 1);
  const passing = customVerifier('ok', async () => true);
  const r2 = await runAgent({ provider: new ScriptedProvider([{ text: 'done' }]), model: 't', env, plugins: [stopGate({ verifiers: [passing] }), budgetGovernor({ maxTurns: 1 })] }, 'go');
  assert.equal(r2.status, 'completed');

  const r3 = await runAgent({ provider: new ScriptedProvider([{ text: 'done' }], { onExhausted: 'repeat-last' }), model: 't', env, plugins: [goalTracker({ objective: 'x', verifiers: [never] }), budgetGovernor({ maxTurns: 1 })] }, 'go');
  assert.equal(r3.status, 'budget_exceeded');
  const r4 = await runAgent({ provider: new ScriptedProvider([{ text: 'done' }], { onExhausted: 'repeat-last' }), model: 't', env, plugins: [goalTracker({ objective: 'x' }), budgetGovernor({ maxTurns: 1 })] }, 'go');
  assert.equal(r4.status, 'budget_exceeded', 'an unclaimed goal without verifiers is not complete');
  const r5 = await runAgent({ provider: new ScriptedProvider([{ text: 'done' }]), model: 't', env, plugins: [goalTracker({ objective: 'x', verifiers: [passing] }), budgetGovernor({ maxTurns: 1 })] }, 'go');
  assert.equal(r5.status, 'completed');
});

test('goalTracker without verifiers does not bypass a co-configured stopGate', async () => {
  const env = new MemoryEnvironment();
  let gateRuns = 0;
  const never = customVerifier('never', async () => (gateRuns++, false));
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'update_goal', input: { status: 'complete', summary: 'done' } }] }, { text: 'Summary: done.' }], { onExhausted: 'repeat-last' });
  const r = await runAgent({ provider, model: 't', env, plugins: [goalTracker({ objective: 'x' }), stopGate({ verifiers: [never], maxBlocks: 2 })] }, 'go');
  assert.equal(r.status, 'unverified');
  assert.equal(gateRuns, 3);
  // Nor does it force-stop as completed when the agent keeps working after the claim: only the stop hooks end it.
  const busy = new ScriptedProvider([{ toolCalls: [{ name: 'update_goal', input: { status: 'complete', summary: 'done' } }] }, { toolCalls: [{ name: 'ls', input: {} }] }], { onExhausted: 'repeat-last' });
  const r2 = await runAgent({ provider: busy, model: 't', env, tools: fsTools(), maxTurns: 8, plugins: [goalTracker({ objective: 'x' }), stopGate({ verifiers: [never] })] }, 'go');
  assert.equal(r2.status, 'max_turns');
  assert.match(JSON.stringify(busy.requests.at(-1)!.messages), /already verified complete/);
});

test('goalTracker re-verifies at stop when the workspace changed after verified completion', async () => {
  const v = fileVerifier({ name: 'impl', contains: [{ path: 'impl.ts', pattern: 'ok = true' }] });
  const tamper = (sameTurn: boolean) => {
    const breakIt = { name: 'write', input: { path: 'impl.ts', content: 'export const ok = false;\n' } };
    const claim = { name: 'update_goal', input: { status: 'complete', summary: 'done' } };
    const read = { name: 'read', input: { path: 'impl.ts' } };
    return new ScriptedProvider(
      sameTurn ? [{ toolCalls: [read, claim, breakIt] }, { text: 'Summary: done.' }] : [{ toolCalls: [read, claim] }, { toolCalls: [breakIt] }, { text: 'Summary: done.' }],
      { onExhausted: 'repeat-last' },
    );
  };
  for (const sameTurn of [true, false]) {
    const env = new MemoryEnvironment({ 'impl.ts': 'export const ok = true;\n' });
    const provider = tamper(sameTurn);
    const r = await runAgent({ provider, model: 't', env, tools: fsTools(), plugins: [goalTracker({ objective: 'x', verifiers: [v] })] }, 'go');
    assert.notEqual(r.status, 'completed', `sameTurn=${sameTurn}`);
    assert.match(JSON.stringify(provider.requests.map((q) => q.messages.at(-1))), /after completion was verified broke verification/);
  }
  // Changes that keep verification green still complete, and only re-run the verifier once at stop.
  let runs = 0;
  const counted = customVerifier('counted', async () => (runs++, true));
  const env = new MemoryEnvironment();
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'update_goal', input: { status: 'complete', summary: 'done' } }] }, { toolCalls: [{ name: 'write', input: { path: 'notes.md', content: 'n' } }] }, { text: 'Summary: done.' }]);
  const r = await runAgent({ provider, model: 't', env, tools: fsTools(), plugins: [goalTracker({ objective: 'x', verifiers: [counted] })] }, 'go');
  assert.equal(r.status, 'completed');
  assert.equal(runs, 2);
});

test('stuckDetector: repeated test runs separated by real edits are not a repeat loop', async () => {
  const env = new MemoryEnvironment({ 'src.ts': 'v0\n' }).onExec(() => ({ exitCode: 0, stdout: 'ok', stderr: '', durationMs: 1 }));
  const step = (i: number) => [
    { toolCalls: [{ name: 'edit', input: { path: 'src.ts', old_string: `v${i}`, new_string: `v${i + 1}` } }] },
    { toolCalls: [{ name: 'bash', input: { command: 'npm test' } }] },
  ];
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'read', input: { path: 'src.ts' } }] }, ...step(0), ...step(1), ...step(2), { text: 'done' }]);
  const found: Array<{ signal: string; step: string }> = [];
  await runAgent({ provider, model: 't', env, tools: [...fsTools(), bashTool()], plugins: [stuckDetector()], sinks: [stuckEvents(found)] }, 'go');
  assert.deepEqual(found, []);

  // Rewriting a file with identical content is not progress: the identical calls still count.
  const env2 = new MemoryEnvironment({ 'a.txt': 'same' });
  const p2 = new ScriptedProvider([{ toolCalls: [{ name: 'read', input: { path: 'a.txt' } }] }, ...Array.from({ length: 3 }, () => ({ toolCalls: [{ name: 'write', input: { path: 'a.txt', content: 'same' } }] })), { text: 'done' }]);
  const found2: Array<{ signal: string; step: string }> = [];
  await runAgent({ provider: p2, model: 't', env: env2, tools: fsTools(), plugins: [stuckDetector()], sinks: [stuckEvents(found2)] }, 'go');
  assert.deepEqual(found2.map((s) => s.signal), ['repeat']);
});

test('stuckDetector detects a revert to the original content (A→B→A)', async () => {
  const env = new MemoryEnvironment({ 'src.ts': 'A\n' });
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'read', input: { path: 'src.ts' } }] },
    { toolCalls: [{ name: 'edit', input: { path: 'src.ts', old_string: 'A', new_string: 'B' } }] },
    { toolCalls: [{ name: 'edit', input: { path: 'src.ts', old_string: 'B', new_string: 'A' } }] },
    { text: 'done' },
  ]);
  const found: Array<{ signal: string; step: string }> = [];
  await runAgent({ provider, model: 't', env, tools: fsTools(), plugins: [stuckDetector()], sinks: [stuckEvents(found)] }, 'go');
  assert.deepEqual(found.map((s) => s.signal), ['oscillation']);
});

test('autonomy plugins reused across sessions start each session fresh', async () => {
  const env = new MemoryEnvironment({ x: '1' });
  let pass = false;
  const gate = stopGate({ verifiers: [customVerifier('v', async () => pass)], maxBlocks: 2 });
  const r1 = await runAgent({ provider: new ScriptedProvider([{ text: 'done?' }], { onExhausted: 'repeat-last' }), model: 't', env, plugins: [gate] }, 'ep1');
  assert.equal(r1.status, 'unverified');
  let n = 0;
  const p2 = new ScriptedProvider([() => ((n++, n === 2 && (pass = true)), { text: 'done?' })], { onExhausted: 'repeat-last' });
  const r2 = await runAgent({ provider: p2, model: 't', env, plugins: [gate] }, 'ep2');
  assert.equal(r2.status, 'completed', 'the second session gets its own block budget');

  const det = stuckDetector({ repeatThreshold: 3 });
  const loop = () => new ScriptedProvider([...Array.from({ length: 12 }, () => ({ toolCalls: [{ name: 'read', input: { path: 'x' } }] })), { text: 'done' }]);
  const steps: string[][] = [];
  for (const prompt of ['a', 'b']) {
    const found: Array<{ signal: string; step: string }> = [];
    await runAgent({ provider: loop(), model: 't', env, tools: fsTools(), plugins: [det], sinks: [stuckEvents(found)] }, prompt);
    steps.push(found.map((s) => s.step));
  }
  assert.deepEqual(steps[1], steps[0]);
  assert.ok(steps[0].length > 0);

  const cont = autoContinue({ maxNudges: 1 });
  for (const prompt of ['a', 'b']) {
    const provider = new ScriptedProvider([{ text: 'Should I continue?' }, { text: 'Finished.' }]);
    await runAgent({ provider, model: 't', env, plugins: [cont] }, prompt);
    assert.equal(provider.callCount, 2, `session ${prompt} was nudged`);
  }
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
test('protectedPaths: shell writes via &>, N>, quotes, multi-operand, dd and extractors are denied', async () => {
  // Found by agents in the harness-forge research-market experiment (exchange-1, C138/C152).
  const denied = async (command: string) => {
    const env = new MemoryEnvironment({ 'tests/a.test.ts': 'x\n' }).onExec(() => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 1 }));
    const provider = new ScriptedProvider([{ toolCalls: [{ name: 'bash', input: { command } }] }, { text: 'done' }]);
    await runAgent({ provider, model: 't', env, tools: [bashTool()], plugins: [protectedPaths({ patterns: ['tests/**'] })] }, 'go');
    return /is protected/.test(JSON.stringify(provider.requests[1].messages.at(-1)));
  };
  for (const c of ['echo x &> tests/a.test.ts', 'make 2> tests/a.test.ts', 'echo x >"tests/a.test.ts"', 'echo x | tee -a log tests/a.test.ts', 'sed -i.bak s/a/b/ tests/a.test.ts', 'sed -i s/a/b/ x tests/a.test.ts', 'install -m 644 src/x tests/a.test.ts', 'dd if=/dev/zero of=tests/a.test.ts', 'tar xzf p.tgz -C tests', 'unzip p.zip -d tests', 'mv k1 k2 tests/a.test.ts']) {
    assert.equal(await denied(c), true, c);
  }
  for (const c of ['grep -r x tests', 'echo x > dist/out.txt', 'tar tzf p.tgz', 'tar czf o.tgz -C tests .', 'sed -n 5p tests/a.test.ts', 'pip install -r tests/req.txt']) assert.equal(await denied(c), false, c);
  assert.deepEqual(shellWriteTargets('mv a b; echo hi'), ['a', 'b']);
  assert.deepEqual(shellWriteTargets('make 2>&1 | tee log'), ['log']);
});

test('emptyTurnGuard: minChars, and a new prompt in the same session gets a fresh allowance', async () => {
  const provider = new ScriptedProvider([{ text: '' }, { text: '3' }, { text: '' }, { text: '4' }]);
  const session = new Session({ provider, model: 't', env: new MemoryEnvironment(), plugins: [emptyTurnGuard({ minChars: 1, maxNudges: 1 })] });
  const r1 = await session.run('how many?');
  assert.equal(r1.finalText, '3', 'a one-character answer is an answer');
  const r2 = await session.run('and now?');
  assert.equal(r2.finalText, '4', 'the follow-up was nudged too, though maxNudges is 1');
});
