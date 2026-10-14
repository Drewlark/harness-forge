/**
 * CLI engines: Claude Code stream-json and Codex exec JSONL parsers (fixtures), argument building,
 * process-group abort / timeout with fake CLIs, and the CLI outer loop.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentEvent, RunResult } from '../src/core/types.ts';
import { buildClaudeArgs, claudeCodeRunner, ClaudeCodeEngine, mapClaudeResult, parseClaudeStreamJson } from '../src/engines/claude-code.ts';
import { buildCodexArgs, codexRunner, parseCodexJsonl } from '../src/engines/codex.ts';
import { runCliOuterLoop } from '../src/engines/outer-loop-cli.ts';
import { spawnLines, type CliRunOptions } from '../src/engines/process.ts';
import { renderRunReport } from '../src/telemetry/report.ts';
import { exportATIF, exportTrajectory } from '../src/telemetry/trajectory.ts';
import { BudgetPool } from '../src/autonomy/budget.ts';
import { markdownTaskSource } from '../src/autonomy/outer-loop.ts';
import { commandVerifier } from '../src/autonomy/verifiers.ts';
import { LocalEnvironment } from '../src/env/local.ts';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'hforge-eng-'));

/** Captured from `claude -p … --output-format stream-json --verbose --max-turns 1 --model claude-haiku-4-5` (Claude Code 2.1.270), trimmed. */
const CLAUDE_REAL_MAX_TURNS = [
  '{"type":"system","subtype":"status","status":null,"permissionMode":"default","uuid":"aea2fb07","session_id":"91407619-3a04-4a55-b1bd-d94daef8278c"}',
  '{"type":"system","subtype":"init","cwd":"/tmp/proj","session_id":"91407619-3a04-4a55-b1bd-d94daef8278c","tools":["Task","Bash","Read"],"mcp_servers":[],"model":"claude-haiku-4-5","permissionMode":"default","slash_commands":[],"apiKeySource":"ANTHROPIC_API_KEY","claude_code_version":"2.1.270","output_style":"default","agents":["general-purpose"],"skills":[],"plugins":[],"uuid":"4b9a7447"}',
  '{"type":"assistant","message":{"model":"claude-haiku-4-5-20251001","id":"msg_011Cf3Q69wUAPwwFzJtadQiJ","type":"message","role":"assistant","content":[{"type":"thinking","thinking":"","signature":"sig"}],"stop_reason":null,"usage":{"input_tokens":10,"cache_creation_input_tokens":7340,"cache_read_input_tokens":13708,"output_tokens":3,"service_tier":"standard"}},"parent_tool_use_id":null,"session_id":"91407619-3a04-4a55-b1bd-d94daef8278c","uuid":"dc1c2c9a"}',
  '{"type":"assistant","message":{"model":"claude-haiku-4-5-20251001","id":"msg_011Cf3Q69wUAPwwFzJtadQiJ","type":"message","role":"assistant","content":[{"type":"tool_use","id":"toolu_017ywzX9GFigmZCSpt1ducxm","name":"Bash","input":{"command":"echo hello-forge"},"caller":{"type":"direct"}}],"stop_reason":null,"usage":{"input_tokens":10,"cache_creation_input_tokens":7340,"cache_read_input_tokens":13708,"output_tokens":3,"service_tier":"standard"}},"parent_tool_use_id":null,"session_id":"91407619-3a04-4a55-b1bd-d94daef8278c","uuid":"7a9538e5"}',
  '{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_017ywzX9GFigmZCSpt1ducxm","type":"tool_result","content":"hello-forge","is_error":false}]},"parent_tool_use_id":null,"session_id":"91407619-3a04-4a55-b1bd-d94daef8278c","uuid":"b279b241","tool_use_result":{"stdout":"hello-forge","stderr":"","interrupted":false}}',
  '{"duration_api_ms":4074,"stop_reason":"tool_use","session_id":"91407619-3a04-4a55-b1bd-d94daef8278c","total_cost_usd":0.012075800000000001,"usage":{"input_tokens":10,"cache_creation_input_tokens":7340,"cache_read_input_tokens":13708,"output_tokens":109,"output_tokens_details":{"thinking_tokens":51}},"modelUsage":{"claude-haiku-4-5-20251001":{"inputTokens":915,"outputTokens":12,"cacheReadInputTokens":0,"cacheCreationInputTokens":0,"costUSD":0.000975,"thinkingTokens":0},"claude-haiku-4-5":{"inputTokens":10,"outputTokens":109,"cacheReadInputTokens":13708,"cacheCreationInputTokens":7340,"costUSD":0.0111008,"thinkingTokens":51}},"permission_denials":[],"terminal_reason":"max_turns","is_error":true,"num_turns":2,"subtype":"error_max_turns","errors":["Reached maximum number of turns (1)"],"type":"result","duration_ms":1833,"uuid":"c9418a27"}',
];

const S = 'sess-success';
const CLAUDE_SUCCESS = [
  JSON.stringify({ type: 'system', subtype: 'init', session_id: S, model: 'claude-sonnet-4-6', cwd: '/w', tools: [], permissionMode: 'acceptEdits' }),
  JSON.stringify({ type: 'assistant', session_id: S, parent_tool_use_id: null, message: { id: 'm1', model: 'claude-sonnet-4-6', content: [{ type: 'text', text: 'Let me look.' }], usage: { input_tokens: 100, output_tokens: 5 } } }),
  JSON.stringify({ type: 'assistant', session_id: S, parent_tool_use_id: null, message: { id: 'm1', model: 'claude-sonnet-4-6', content: [{ type: 'tool_use', id: 't1', name: 'Agent', input: { prompt: 'search' } }], usage: { input_tokens: 100, output_tokens: 20 } } }),
  JSON.stringify({ type: 'assistant', session_id: S, parent_tool_use_id: 't1', message: { id: 'sub1', model: 'claude-haiku-4-5', content: [{ type: 'tool_use', id: 't2', name: 'Grep', input: { pattern: 'x' } }], usage: { input_tokens: 50, output_tokens: 8 } } }),
  JSON.stringify({ type: 'user', session_id: S, parent_tool_use_id: 't1', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: [{ type: 'text', text: 'a.ts:1:x' }], is_error: false }] } }),
  JSON.stringify({ type: 'system', subtype: 'compact_boundary', session_id: S, compact_metadata: { trigger: 'auto', pre_tokens: 180000 } }),
  JSON.stringify({ type: 'user', session_id: S, parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'found in a.ts', is_error: false }] } }),
  JSON.stringify({ type: 'assistant', session_id: S, parent_tool_use_id: null, message: { id: 'm2', model: 'claude-sonnet-4-6', content: [{ type: 'text', text: 'Fixed the bug in a.ts.' }], stop_reason: 'end_turn', usage: { input_tokens: 300, output_tokens: 40 } } }),
  JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Fixed the bug in a.ts.', num_turns: 3, total_cost_usd: 0.42, session_id: S, duration_ms: 5000, usage: { input_tokens: 400, output_tokens: 60, cache_read_input_tokens: 1000, cache_creation_input_tokens: 10 }, structured_output: { ok: true } }),
];

const byType = (events: AgentEvent[], type: AgentEvent['type']) => events.filter((e) => e.type === type);

test('Claude parser: real max-turns capture → tool events, usage totals from modelUsage, status max_turns', () => {
  const { events, result } = parseClaudeStreamJson(CLAUDE_REAL_MAX_TURNS, { exitCode: 1 });
  assert.equal(events[0].type, 'session.start');
  assert.equal(events[events.length - 1].type, 'session.end');
  const start = byType(events, 'tool.start')[0] as Extract<AgentEvent, { type: 'tool.start' }>;
  assert.deepEqual(start.call, { id: 'toolu_017ywzX9GFigmZCSpt1ducxm', name: 'Bash', input: { command: 'echo hello-forge' } });
  const end = byType(events, 'tool.end')[0] as Extract<AgentEvent, { type: 'tool.end' }>;
  assert.equal(end.result.content, 'hello-forge');
  assert.equal(end.result.isError, false);
  const responses = byType(events, 'model.response') as Array<Extract<AgentEvent, { type: 'model.response' }>>;
  assert.equal(responses.length, 1, 'content-block lines sharing message.id collapse into one model call');
  assert.equal(responses[0].stopReason, 'tool_use');
  assert.equal(responses[0].model, 'claude-haiku-4-5-20251001');
  assert.ok(responses[0].costUsd > 0);
  assert.equal(result.status, 'max_turns');
  assert.equal(result.reason, 'Reached maximum number of turns (1)');
  assert.equal(result.sessionId, '91407619-3a04-4a55-b1bd-d94daef8278c');
  assert.equal(result.turns, 2);
  assert.equal(result.usage.costUsd, 0.012075800000000001);
  assert.equal(result.usage.inputTokens, 925);
  assert.equal(result.usage.outputTokens, 121);
  assert.equal(result.usage.cacheReadTokens, 13708);
  assert.equal(result.usage.toolCalls, 1);
  assert.equal(result.usage.modelCalls, 1);
  assert.equal(result.durationMs, 1833);
});

test('Claude parser: success with subagent, compaction, structured output', () => {
  const { events, result } = parseClaudeStreamJson(CLAUDE_SUCCESS);
  assert.equal(result.status, 'completed');
  assert.equal(result.finalText, 'Fixed the bug in a.ts.');
  assert.deepEqual(result.output, { ok: true });
  assert.equal(result.epochs, 2);
  assert.equal(result.usage.costUsd, 0.42);
  assert.equal(result.usage.inputTokens, 400);
  assert.equal(result.usage.cacheWriteTokens, 10);
  const sub = byType(events, 'tool.start').find((e) => (e as any).call.name === 'Grep')!;
  assert.deepEqual(sub.agentPath, ['claude-code', 'subagent:t1']);
  const subEnd = byType(events, 'tool.end').find((e) => (e as any).call.name === 'Grep') as any;
  assert.equal(subEnd.result.content, 'a.ts:1:x');
  const compact = byType(events, 'compact')[0] as any;
  assert.equal(compact.tokensBefore, 180000);
  assert.equal(compact.reason, 'auto');
  const models = byType(events, 'model.response') as any[];
  assert.deepEqual(models.map((m) => m.stopReason), ['tool_use', 'tool_use', 'end_turn']);
  assert.ok(byType(events, 'message').some((m: any) => m.message.role === 'assistant' && m.message.content.some((p: any) => p.type === 'tool_call' && p.name === 'Agent')));
});

test('Claude result mapping: budget, deferred, refusal, unknown subtypes and missing results never map to completed', () => {
  const ok = { aborted: false, timedOut: false, exitCode: 0, stderr: '' };
  assert.equal(mapClaudeResult({ subtype: 'error_max_budget_usd', errors: ['cap'] }, ok).status, 'budget_exceeded');
  assert.equal(mapClaudeResult({ subtype: 'success', stop_reason: 'tool_deferred', deferred_tool_use: { id: 'x' } }, ok).status, 'deferred');
  assert.equal(mapClaudeResult({ subtype: 'success', stop_reason: 'refusal' }, ok).status, 'refused');
  assert.equal(mapClaudeResult({ subtype: 'success', is_error: true, api_error_status: 529 }, ok).status, 'error');
  assert.equal(mapClaudeResult({ subtype: 'error_during_execution' }, ok).status, 'error');
  assert.equal(mapClaudeResult({ subtype: 'something_new' }, ok).status, 'error');
  assert.equal(mapClaudeResult(null, { ...ok, exitCode: 1, stderr: 'Invalid API key' }).reason?.includes('Invalid API key'), true);
  assert.equal(mapClaudeResult(null, { ...ok, timedOut: true }).status, 'budget_exceeded');
  assert.equal(mapClaudeResult({ subtype: 'success' }, { ...ok, aborted: true }).status, 'aborted');
  const dangling = parseClaudeStreamJson(CLAUDE_REAL_MAX_TURNS.slice(0, 4), { exitCode: 137, signal: 'SIGKILL' });
  assert.equal(dangling.result.status, 'error');
  assert.ok(dangling.events.some((e) => e.type === 'tool.end' && e.result.isError));
});

test('buildClaudeArgs maps options to verified CLI flags', () => {
  const args = buildClaudeArgs(
    { model: 'sonnet', maxTurns: 30, maxBudgetUsd: 5, permissionMode: 'default', allowedTools: ['Read', 'Bash(npm test *)'], disallowedTools: ['WebFetch'], appendSystemPrompt: 'be brief', mcpConfig: ['mcp.json'], settings: { disableAllHooks: true }, addDirs: ['../lib'], resume: 'abc', effort: 'high', noSessionPersistence: true },
    { maxBudgetUsd: 2.5 },
  );
  assert.deepEqual(args.slice(0, 4), ['-p', '--output-format', 'stream-json', '--verbose']);
  const after = (f: string) => args[args.indexOf(f) + 1];
  assert.equal(after('--model'), 'sonnet');
  assert.equal(after('--max-turns'), '30');
  assert.equal(after('--max-budget-usd'), '2.50');
  assert.equal(after('--permission-mode'), 'manual');
  assert.deepEqual(args.slice(args.indexOf('--allowedTools') + 1, args.indexOf('--allowedTools') + 3), ['Read', 'Bash(npm test *)']);
  assert.equal(after('--settings'), '{"disableAllHooks":true}');
  assert.equal(after('--resume'), 'abc');
  assert.ok(args.includes('--no-session-persistence'));
});

function fakeCli(dir: string, name: string, body: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, `#!/usr/bin/env node\n${body}`);
  chmodSync(file, 0o755);
  return file;
}

test('ClaudeCodeEngine runs a CLI: prompt on stdin, events to sinks, RunResult', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp();
  try {
    const bin = fakeCli(
      dir,
      'claude',
      `const fs = require('fs');
const prompt = fs.readFileSync(0, 'utf8');
fs.writeFileSync(${JSON.stringify(path.join(dir, 'seen.json'))}, JSON.stringify({ prompt, argv: process.argv.slice(2), cwd: process.cwd() }));
for (const l of ${JSON.stringify(CLAUDE_SUCCESS)}) console.log(l);
process.stderr.write('warning: noise\\n');`,
    );
    const events: AgentEvent[] = [];
    const run = claudeCodeRunner({ bin, model: 'sonnet', permissionMode: 'acceptEdits' });
    const result = await run('--weird prompt starting with dashes', { cwd: dir, sinks: [(e) => events.push(e)] });
    assert.equal(result.status, 'completed', result.reason ?? '');
    const seen = JSON.parse(readFileSync(path.join(dir, 'seen.json'), 'utf8'));
    assert.equal(seen.prompt, '--weird prompt starting with dashes');
    assert.ok(seen.argv.includes('--permission-mode'));
    assert.equal(path.basename(seen.cwd), path.basename(dir));
    assert.ok(events.some((e) => e.type === 'tool.start'));
    assert.equal(events[events.length - 1].type, 'session.end');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('engine abort kills the whole process group; timeout maps to budget_exceeded; missing binary is an error', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp();
  try {
    const pidFile = path.join(dir, 'child.pid');
    const bin = fakeCli(
      dir,
      'claude-hang',
      `import { spawn } from 'node:child_process';
import fs from 'node:fs';
const child = spawn('sleep', ['30'], { stdio: 'ignore' });
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'hang', model: 'm' }));
// Write then rename so the test never reads a created-but-empty file.
fs.writeFileSync(${JSON.stringify(pidFile + '.tmp')}, String(child.pid));
fs.renameSync(${JSON.stringify(pidFile + '.tmp')}, ${JSON.stringify(pidFile)});
process.on('SIGTERM', () => {}); // ignore TERM: the engine must escalate to SIGKILL
setInterval(() => {}, 1000);`,
    );
    const engine = new ClaudeCodeEngine({ bin, killGraceMs: 200 });
    const ac = new AbortController();
    const started = Date.now();
    let sawInit = false;
    const pending = engine.run('x', { cwd: dir, signal: ac.signal, sinks: [() => void (sawInit = true)] });
    // Abort only once the grandchild exists and the engine has parsed the init line (the session id comes from it).
    while (!existsSync(pidFile) || !sawInit) await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    const aborted = await pending;
    assert.equal(aborted.status, 'aborted');
    assert.equal(aborted.sessionId, 'hang');
    assert.ok(Date.now() - started < 10_000);
    const childPid = Number(readFileSync(pidFile, 'utf8'));
    await new Promise((r) => setTimeout(r, 100));
    assert.throws(() => process.kill(childPid, 0), 'grandchild process was killed with the group');

    rmSync(pidFile, { force: true });
    const timedOut = await engine.run('x', { cwd: dir, timeoutMs: 300 });
    assert.equal(timedOut.status, 'budget_exceeded');
    assert.match(timedOut.reason ?? '', /timed out after 300ms/);

    const missing = await new ClaudeCodeEngine({ bin: path.join(dir, 'does-not-exist') }).run('x', { cwd: dir });
    assert.equal(missing.status, 'error');
    assert.match(missing.reason ?? '', /failed to start claude/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const CODEX_FIXTURE = [
  '{"type":"thread.started","thread_id":"0199a213-81c0-7800-8aa1-bbab2a035a53"}',
  '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"id":"item_0","type":"reasoning","text":"**Inspecting the repo**"}}',
  '{"type":"item.started","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","aggregated_output":"","exit_code":null,"status":"in_progress"}}',
  '{"type":"item.completed","item":{"id":"item_1","type":"command_execution","command":"bash -lc ls","aggregated_output":"README.md\\nsrc\\n","exit_code":0,"status":"completed"}}',
  '{"type":"item.started","item":{"id":"item_2","type":"command_execution","command":"bash -lc \'npm test\'","aggregated_output":"","exit_code":null,"status":"in_progress"}}',
  '{"type":"item.completed","item":{"id":"item_2","type":"command_execution","command":"bash -lc \'npm test\'","aggregated_output":"1 failing","exit_code":1,"status":"failed"}}',
  '{"type":"item.completed","item":{"id":"item_3","type":"file_change","changes":[{"path":"src/a.ts","kind":"update"}],"status":"completed"}}',
  '{"type":"item.completed","item":{"id":"item_4","type":"mcp_tool_call","server":"docs","tool":"search","arguments":{"q":"x"},"result":{"content":[{"type":"text","text":"hit"}]},"error":null,"status":"completed"}}',
  '{"type":"item.completed","item":{"id":"item_5","type":"command_execution","command":"rm -rf /","aggregated_output":"","exit_code":null,"status":"declined"}}',
  '{"type":"item.updated","item":{"id":"item_6","type":"todo_list","items":[{"text":"fix","completed":true}]}}',
  '{"type":"item.completed","item":{"id":"item_7","type":"agent_message","text":"Fixed src/a.ts; tests pass."}}',
  '{"type":"turn.completed","usage":{"input_tokens":24763,"cached_input_tokens":24448,"output_tokens":122}}',
];

test('Codex parser: items → tool/message events, usage with cached tokens, completed status', () => {
  const { events, result } = parseCodexJsonl(CODEX_FIXTURE, { exitCode: 0 }, { model: 'gpt-5.4', pricing: { 'gpt-5.4': { input: 1.25, output: 10, cacheRead: 0.125 } } });
  assert.equal(result.status, 'completed');
  assert.equal(result.sessionId, '0199a213-81c0-7800-8aa1-bbab2a035a53');
  assert.equal(result.finalText, 'Fixed src/a.ts; tests pass.');
  assert.equal(result.turns, 1);
  assert.equal(result.usage.inputTokens, 315);
  assert.equal(result.usage.cacheReadTokens, 24448);
  assert.equal(result.usage.outputTokens, 122);
  assert.equal(result.usage.toolCalls, 5);
  assert.ok(result.usage.costUsd > 0);
  const ends = byType(events, 'tool.end') as any[];
  assert.deepEqual(
    ends.map((e) => [e.call.name, e.result.isError, e.denied ?? false]),
    [
      ['shell', false, false],
      ['shell', true, false],
      ['apply_patch', false, false],
      ['mcp__docs__search', false, false],
      ['shell', true, true],
    ],
  );
  assert.deepEqual(ends[2].result.meta.filesChanged, ['src/a.ts']);
  assert.ok(events.some((e) => e.type === 'custom' && e.name === 'codex.todo_list'));
  const model = byType(events, 'model.response')[0] as any;
  assert.equal(model.text, 'Fixed src/a.ts; tests pass.');
});

test('Codex parser: turn.failed and non-zero exits are errors; no completed turn is not success', () => {
  assert.equal(parseCodexJsonl(['{"type":"thread.started","thread_id":"t"}', '{"type":"turn.started"}', '{"type":"turn.failed","error":{"message":"stream disconnected"}}'], { exitCode: 1 }).result.reason, 'stream disconnected');
  assert.equal(parseCodexJsonl(['{"type":"error","message":"auth required"}'], { exitCode: 1 }).result.status, 'error');
  assert.equal(parseCodexJsonl(['{"type":"thread.started","thread_id":"t"}'], { exitCode: 0 }).result.status, 'error');
  assert.equal(parseCodexJsonl(CODEX_FIXTURE, { exitCode: null, aborted: true }).result.status, 'aborted');
});

test('buildCodexArgs: exec --json, model, sandbox, config overrides, resume, prompt after --', () => {
  assert.deepEqual(buildCodexArgs({ model: 'gpt-5.4', sandbox: 'workspace-write', config: { approval_policy: '"never"' }, outputLastMessageFile: 'last.txt' }, '-do it'), [
    'exec',
    '--json',
    '-m',
    'gpt-5.4',
    '--sandbox',
    'workspace-write',
    '-c',
    'approval_policy="never"',
    '-o',
    'last.txt',
    '--',
    '-do it',
  ]);
  assert.deepEqual(buildCodexArgs({ resume: 'last' }, 'continue').slice(-4), ['resume', '--last', '--', 'continue']);
});

test('codexRunner end to end with a fake codex binary', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp();
  try {
    const bin = fakeCli(dir, 'codex', `const lines = ${JSON.stringify(CODEX_FIXTURE)};\nfor (const l of lines) console.log(l);`);
    const r = await codexRunner({ bin })('go', { cwd: dir });
    assert.equal(r.status, 'completed');
    assert.equal(r.usage.toolCalls, 5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function fakeResult(over: Partial<RunResult> = {}): RunResult {
  return { status: 'completed', finalText: 'done', turns: 4, epochs: 1, usage: { inputTokens: 1000, outputTokens: 100, costUsd: 0.5, modelCalls: 4, toolCalls: 6 }, durationMs: 10, sessionId: 's', ...over };
}

test('runCliOuterLoop: one task per episode, harness verification, budget accounting, objective completion', async () => {
  const dir = tmp();
  try {
    writeFileSync(path.join(dir, 'PLAN.md'), '# Plan\n- [ ] make a.txt\n- [ ] make b.txt\n');
    const env = new LocalEnvironment({ cwd: dir });
    const calls: Array<{ prompt: string; opts: CliRunOptions | undefined }> = [];
    const runner = async (prompt: string, opts?: CliRunOptions) => {
      calls.push({ prompt, opts });
      const file = prompt.includes('make a.txt') ? 'a.txt' : 'b.txt';
      writeFileSync(path.join(opts!.cwd!, file), 'x');
      return fakeResult();
    };
    const pool = new BudgetPool({ maxCostUsd: 10 });
    const custom: AgentEvent[] = [];
    const result = await runCliOuterLoop({
      runner,
      env,
      tasks: markdownTaskSource('PLAN.md', env),
      prompt: (ctx) => `Task: ${ctx.task?.title}${ctx.findings ? `\n${ctx.findings}` : ''}`,
      taskVerifiers: [commandVerifier({ name: 'file', command: 'test -f a.txt' })],
      goalVerifiers: [commandVerifier({ name: 'both', command: 'test -f a.txt && test -f b.txt' })],
      budget: pool,
      maxEpisodeBudgetUsd: 3,
      episodeTimeoutMs: 60_000,
      sinks: [(e) => custom.push(e)],
    });
    assert.equal(result.status, 'complete');
    assert.deepEqual(result.episodes.map((e) => e.outcome), ['green', 'green', 'objective-complete']);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].opts?.maxBudgetUsd, 3);
    assert.equal(calls[0].opts?.timeoutMs, 60_000);
    assert.equal(calls[0].opts?.cwd, env.cwd);
    assert.equal(pool.costUsd, 1);
    assert.equal(pool.toolCalls, 12);
    assert.equal(result.costUsd, 1);
    assert.match(readFileSync(path.join(dir, 'PLAN.md'), 'utf8'), /- \[x\] make a\.txt\n- \[x\] make b\.txt/);
    assert.ok(custom.some((e) => e.type === 'custom' && e.name === 'episode.start'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runCliOuterLoop: failing episodes get findings, tasks park, budget and kill file stop the loop', async () => {
  const dir = tmp();
  try {
    writeFileSync(path.join(dir, 'PLAN.md'), '- [ ] impossible task\n');
    const env = new LocalEnvironment({ cwd: dir });
    const prompts: string[] = [];
    const parked = await runCliOuterLoop({
      runner: async (p) => (prompts.push(p), fakeResult({ status: 'max_turns' })),
      env,
      tasks: markdownTaskSource('PLAN.md', env),
      prompt: (ctx) => `Task ${ctx.task?.title}\n${ctx.findings ?? ''}`,
      taskVerifiers: [commandVerifier({ name: 'never', command: 'echo "still broken"; exit 1' })],
      parkAfter: 2,
    });
    assert.equal(parked.status, 'parked');
    assert.deepEqual(parked.episodes.map((e) => e.outcome), ['red', 'parked']);
    assert.match(prompts[1], /Previous attempt did not pass verification:[\s\S]*still broken/);

    writeFileSync(path.join(dir, 'PLAN.md'), '- [ ] t1\n- [ ] t2\n- [ ] t3\n');
    const pool = new BudgetPool({ maxCostUsd: 1 });
    const budget = await runCliOuterLoop({ runner: async (_p, o) => fakeResult({ usage: { inputTokens: 0, outputTokens: 0, costUsd: o?.maxBudgetUsd ?? 0, modelCalls: 1, toolCalls: 0 } }), env, tasks: markdownTaskSource('PLAN.md', env), prompt: () => 'go', budget: pool });
    assert.equal(budget.status, 'budget_exceeded');
    assert.equal(budget.episodes.length, 1, 'the first episode was handed the whole remaining budget');

    writeFileSync(path.join(dir, 'AGENT_STOP'), '');
    const killed = await runCliOuterLoop({ runner: async () => fakeResult(), env, prompt: () => 'go', killFile: 'AGENT_STOP' });
    assert.equal(killed.status, 'killed');
    assert.equal(killed.episodes.length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runCliOuterLoop with the real ClaudeCodeEngine plumbing against a fake claude (no tasks: objective episodes)', { skip: process.platform === 'win32' || spawnSync('git', ['--version']).status !== 0 }, async () => {
  const dir = tmp();
  try {
    const bin = fakeCli(dir, 'claude', `import fs from 'node:fs';\nfs.readFileSync(0, 'utf8');\nfs.writeFileSync('done.txt', 'ok');\nconsole.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0.1, session_id: 'z' }));`);
    spawnSync('git', ['init', '-q'], { cwd: dir });
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--allow-empty', '-qm', 'init'], { cwd: dir });
    const env = new LocalEnvironment({ cwd: dir });
    const result = await runCliOuterLoop({ runner: claudeCodeRunner({ bin }), env, prompt: () => 'make done.txt', goalVerifiers: [commandVerifier({ name: 'done', command: 'test -f done.txt' })] });
    assert.equal(result.status, 'complete');
    assert.equal(result.episodes[0].result.usage.costUsd, 0.1);
    assert.match(spawnSync('git', ['log', '--oneline', '-1'], { cwd: dir, encoding: 'utf8' }).stdout, /episode 1: objective \(verified\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex events export one model step per turn with that turn\'s text (message after model.response)', () => {
  const lines = [
    { type: 'thread.started', thread_id: 't1' },
    { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: 'first answer' } },
    { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10 } },
    { type: 'turn.started' },
    { type: 'item.completed', item: { id: 'i2', type: 'agent_message', text: 'second answer' } },
    { type: 'turn.completed', usage: { input_tokens: 200, cached_input_tokens: 0, output_tokens: 20 } },
  ].map((l) => JSON.stringify(l));
  const { events } = parseCodexJsonl(lines);
  assert.deepEqual(
    events.filter((e) => e.type === 'model.response' || e.type === 'message').map((e) => e.type),
    ['model.response', 'message', 'model.response', 'message'],
  );
  const agent = exportATIF(events).steps.filter((s) => s.source === 'agent');
  assert.deepEqual(agent.map((s) => [s.message, s.metrics?.prompt_tokens]), [['first answer', 100], ['second answer', 200]]);
  assert.deepEqual(exportTrajectory(events).steps.filter((s) => s.type === 'model').map((s: any) => s.model), ['codex', 'codex']);
});

test('spawnLines settles with the real exit code when a background grandchild keeps stdout open', { skip: process.platform === 'win32' }, async () => {
  const marker = `hforge-orphan-${process.pid}`;
  const lines: string[] = [];
  try {
    const exit = await spawnLines('/bin/sh', ['-c', `sh -c 'sleep 30; : ${marker}' & echo '{"done":true}'; exit 0`], { cwd: os.tmpdir(), timeoutMs: 5000, exitGraceMs: 200, killGraceMs: 200, onLine: (l) => lines.push(l) });
    assert.equal(exit.timedOut, false);
    assert.equal(exit.exitCode, 0);
    assert.ok(exit.durationMs < 4000, `took ${exit.durationMs}ms`);
    assert.deepEqual(lines, ['{"done":true}']);
    await new Promise((r) => setTimeout(r, 300));
    assert.notEqual(spawnSync('pgrep', ['-f', marker]).status, 0, 'leftover background process was not reaped');
  } finally {
    spawnSync('pkill', ['-f', marker]);
  }
});

test('runCliOuterLoop run report: CLI episodes are episode sessions (turns, final answer), not subagents', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp();
  try {
    const lines = [
      { type: 'thread.started', thread_id: 'T' },
      { type: 'turn.started' },
      { type: 'item.completed', item: { id: 'a', type: 'agent_message', text: 'done' } },
      { type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5 } },
    ];
    const bin = fakeCli(dir, 'codex', `for (const l of ${JSON.stringify(lines)}) console.log(JSON.stringify(l));`);
    const events: AgentEvent[] = [];
    const r = await runCliOuterLoop({ runner: codexRunner({ bin }), env: new LocalEnvironment({ cwd: dir }), prompt: () => 'go', sinks: [(e) => events.push(e)] });
    assert.equal(r.status, 'complete');
    const md = renderRunReport(events);
    assert.match(md, /Outer loop · 1 episode session ·/);
    assert.match(md, /\| Turns \| 1 \|/);
    assert.doesNotMatch(md, /\| Subagents \|/);
    assert.doesNotMatch(md, /No final answer/);
    assert.equal(exportTrajectory(events).sessionId, 'T');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
