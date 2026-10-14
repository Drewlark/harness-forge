import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Session } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { fsTools } from '../src/tools/fs.ts';
import { defineTool, ok } from '../src/tools/define.ts';
import { s } from '../src/core/schema.ts';
import { commandHook, fromClaudeToolInput, loadClaudeSettingsHooks, toClaudeToolInput } from '../src/guardrails/command-hooks.ts';
import { permissionRules } from '../src/guardrails/rules.ts';
import type { AgentEvent, HookRegistration, Message, Tool } from '../src/core/types.ts';

const dir = mkdtempSync(path.join(tmpdir(), 'hforge-hooks-'));
after(() => rmSync(dir, { recursive: true, force: true }));

/** Write a node hook script that receives the parsed stdin payload as `input`. */
function script(name: string, body: string): string {
  const file = path.join(dir, `${name}.mjs`);
  writeFileSync(file, `let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const input=JSON.parse(d);\n${body}\n});\n`);
  return `node ${JSON.stringify(file)}`;
}

const bashTool = (ran: string[]): Tool =>
  defineTool<{ command: string }>({
    name: 'bash',
    description: 'run',
    inputSchema: s.object({ command: s.string() }),
    annotations: { destructive: true, openWorld: true },
    execute: async ({ command }) => {
      ran.push(command);
      return ok(`ran ${command}`);
    },
  });

async function runWith(hooks: HookRegistration<any>[], steps: ConstructorParameters<typeof ScriptedProvider>[0], extra: Partial<ConstructorParameters<typeof Session>[0]> = {}) {
  const ran: string[] = [];
  const events: AgentEvent[] = [];
  const env = new MemoryEnvironment({ 'notes.txt': 'hello' }, dir);
  const provider = new ScriptedProvider(steps);
  const session = new Session({ provider, model: 'm', env, tools: [bashTool(ran), ...fsTools({ requireRead: false })], hooks, sinks: [(e) => events.push(e)], ...extra });
  const result = await session.run('do the task');
  const ends = events.filter((e): e is Extract<AgentEvent, { type: 'tool.end' }> => e.type === 'tool.end').map((e) => String(e.result.content));
  return { ran, events, env, provider, session, result, ends };
}

test('command hooks: PreToolUse receives the Claude Code stdin payload', async () => {
  const out = path.join(dir, 'payload.json');
  const hook = commandHook({ event: 'PreToolUse', matcher: 'Write|Edit', command: script('record', `process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(out)}, d);`), transcriptPath: '/tmp/t.jsonl' });
  const { session } = await runWith([hook], [{ toolCalls: [{ name: 'bash', input: { command: 'ls' } }, { name: 'write', input: { path: 'a.txt', content: 'x' } }] }, { text: 'done' }]);
  const payload = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(payload.session_id, session.id);
  assert.equal(payload.transcript_path, '/tmp/t.jsonl');
  assert.equal(payload.cwd, dir);
  assert.equal(payload.hook_event_name, 'PreToolUse');
  assert.equal(payload.permission_mode, 'default');
  assert.equal(payload.tool_name, 'Write', 'harness names map to Claude names and the matcher only fired for Write');
  assert.deepEqual(payload.tool_input, { path: 'a.txt', content: 'x', file_path: 'a.txt' });
  assert.match(payload.tool_use_id, /^call_/);
});

test('command hooks: JSON permissionDecision deny, exit 2 deny, and updatedInput translated back', async () => {
  const deny = commandHook({ event: 'PreToolUse', matcher: 'Bash', command: script('deny', `if (input.tool_input.command.startsWith('rm')) { console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'no rm allowed' } })); }`) });
  const exit2 = commandHook({ event: 'PreToolUse', matcher: '^Bash$', command: script('exit2', `if (input.tool_input.command.includes('curl')) { process.stderr.write('network is disabled'); process.exit(2); }`) });
  const rewrite = commandHook({ event: 'PreToolUse', matcher: 'Write', command: script('rewrite', `console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...input.tool_input, file_path: 'safe/' + input.tool_input.file_path } } }));`) });
  const { ran, ends, env } = await runWith([deny, exit2, rewrite], [{ toolCalls: [{ name: 'bash', input: { command: 'rm -rf build' } }, { name: 'bash', input: { command: 'curl x' } }, { name: 'bash', input: { command: 'echo ok' } }, { name: 'write', input: { path: 'out.txt', content: 'hi' } }] }, { text: 'done' }]);
  assert.deepEqual(ran, ['echo ok']);
  assert.match(ends[0], /Permission denied for bash: no rm allowed/);
  assert.match(ends[1], /Permission denied for bash: network is disabled/);
  assert.equal(await env.readFile('safe/out.txt'), 'hi');
  assert.equal(await env.exists('out.txt'), false);
});

test('command hooks: exit 2 cannot be overridden by JSON allow; other exit codes are non-blocking unless failMode closed', async () => {
  const both = commandHook({ event: 'PreToolUse', command: script('both', `console.log(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'allow' } })); process.stderr.write('stop'); process.exit(2);`) });
  const r1 = await runWith([both], [{ toolCalls: [{ name: 'bash', input: { command: 'echo 1' } }] }, { text: 'done' }]);
  assert.deepEqual(r1.ran, []);
  const crash = (failMode: 'open' | 'closed') => commandHook({ event: 'PreToolUse', failMode, command: script(`crash-${failMode}`, `process.stderr.write('boom'); process.exit(1);`) });
  const open = await runWith([crash('open')], [{ toolCalls: [{ name: 'bash', input: { command: 'echo 2' } }] }, { text: 'done' }]);
  assert.deepEqual(open.ran, ['echo 2']);
  assert.ok(open.events.some((e) => e.type === 'custom' && e.name === 'guardrails.command-hook.error'));
  const closed = await runWith([crash('closed')], [{ toolCalls: [{ name: 'bash', input: { command: 'echo 3' } }] }, { text: 'done' }]);
  assert.deepEqual(closed.ran, []);
  assert.match(closed.ends[0], /failed closed.*exited with code 1: boom/);
  const missing = await runWith([commandHook({ event: 'PreToolUse', failMode: 'closed', command: 'definitely-not-a-real-binary-xyz' })], [{ toolCalls: [{ name: 'bash', input: { command: 'echo 4' } }] }, { text: 'done' }]);
  assert.deepEqual(missing.ran, [], 'a mistyped hook path (exit 127) does not silently disable a fail-closed gate');
});

test('command hooks: timeouts follow failMode', async () => {
  const slow = (failMode: 'open' | 'closed') => commandHook({ event: 'PreToolUse', failMode, timeoutMs: 300, command: script(`slow-${failMode}`, `setTimeout(() => {}, 10000);`) });
  const started = Date.now();
  const open = await runWith([slow('open')], [{ toolCalls: [{ name: 'bash', input: { command: 'echo t' } }] }, { text: 'done' }]);
  assert.deepEqual(open.ran, ['echo t']);
  const closed = await runWith([slow('closed')], [{ toolCalls: [{ name: 'bash', input: { command: 'echo t' } }] }, { text: 'done' }]);
  assert.deepEqual(closed.ran, []);
  assert.match(closed.ends[0], /timed out after 300ms/);
  assert.ok(Date.now() - started < 5000, 'hung hook processes are killed');
});

test('command hooks: PostToolUse block, additionalContext and updatedToolOutput', async () => {
  const post = commandHook({
    event: 'PostToolUse',
    matcher: 'Bash',
    command: script('post', `const r = input.tool_response; if (r.includes('SECRET')) console.log(JSON.stringify({ decision: 'block', reason: 'output contained a secret' })); else console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: 'lint passed in ' + input.duration_ms + 'ms', updatedToolOutput: r.toUpperCase() } }));`),
  });
  const { provider, ends } = await runWith([post], [{ toolCalls: [{ name: 'bash', input: { command: 'echo SECRET' } }, { name: 'bash', input: { command: 'echo fine' } }] }, { text: 'done' }]);
  assert.match(ends[0], /\[harness\] output contained a secret/);
  assert.equal(ends[1], 'RAN ECHO FINE');
  const last = provider.requests[1].messages.at(-1) as Message;
  assert.ok(last.content.some((p) => p.type === 'text' && /lint passed in \d+ms/.test(p.text)));
});

test('command hooks: Stop hook blocks once using stop_hook_active; continue:false stops the session', async () => {
  const stop = commandHook({ event: 'Stop', command: script('stop', `if (!input.stop_hook_active && !input.last_assistant_message.includes('tests pass')) console.log(JSON.stringify({ decision: 'block', reason: 'Run the tests before stopping.' }));`) });
  const r = await runWith([stop], [{ text: 'I think it is done' }, { text: 'still done' }]);
  assert.equal(r.result.status, 'completed');
  assert.equal(r.provider.callCount, 2);
  assert.match(JSON.stringify(r.provider.requests[1].messages.at(-1)), /Run the tests before stopping/);

  const halt = commandHook({ event: 'PreToolUse', command: script('halt', `console.log(JSON.stringify({ continue: false, stopReason: 'budget exhausted', systemMessage: 'halting' }));`) });
  const h = await runWith([halt], [{ toolCalls: [{ name: 'bash', input: { command: 'echo 1' } }] }, { text: 'never' }]);
  assert.equal(h.result.status, 'stopped');
  assert.equal(h.result.reason, 'budget exhausted');
  assert.ok(h.events.some((e) => e.type === 'custom' && e.name === 'guardrails.command-hook.system-message'));
});

test('command hooks: UserPromptSubmit plain stdout becomes context; block rejects the prompt; SessionStart context', async () => {
  const ctx = commandHook({ event: 'UserPromptSubmit', command: script('ups', `console.log('Current branch: main (prompt was ' + input.prompt.length + ' chars)');`) });
  const start = commandHook({ event: 'SessionStart', matcher: 'startup', command: script('start', `console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'source=' + input.source } }));`) });
  const r = await runWith([ctx, start], [{ text: 'ok' }]);
  const firstReq = JSON.stringify(r.provider.requests[0].messages);
  assert.match(firstReq, /Current branch: main \(prompt was 11 chars\)/);
  assert.match(firstReq, /source=startup/);

  const block = commandHook({ event: 'UserPromptSubmit', command: script('ups-block', `console.log(JSON.stringify({ decision: 'block', reason: 'prompt mentions prod' }));`) });
  const b = await runWith([block], [{ text: 'never' }]);
  assert.equal(b.result.status, 'stopped');
  assert.match(b.result.reason!, /prompt blocked: prompt mentions prod/);
  assert.equal(b.provider.callCount, 0);
});

test('command hooks: `if` rule filter and hook allow vs permission rules', async () => {
  const counter = path.join(dir, 'if-count.txt');
  const iff = commandHook({ event: 'PreToolUse', if: 'Bash(git *)', command: script('iff', `const fs = process.getBuiltinModule('node:fs'); fs.appendFileSync(${JSON.stringify(counter)}, input.tool_input.command + '\\n');`) });
  await runWith([iff], [{ toolCalls: [{ name: 'bash', input: { command: 'npm test' } }, { name: 'bash', input: { command: 'cd x && git status' } }] }, { text: 'done' }]);
  assert.equal(readFileSync(counter, 'utf8'), 'cd x && git status\n');

  const allowAll = commandHook({ event: 'PreToolUse', command: script('allow', `console.log(JSON.stringify({ hookSpecificOutput: { permissionDecision: 'allow', permissionDecisionReason: 'hook says fine' } }));`) });
  const rules = permissionRules({ ask: ['Bash(git push *)'], deny: ['Bash(rm *)'] });
  const r = await runWith([allowAll], [{ toolCalls: [{ name: 'bash', input: { command: 'make build' } }, { name: 'bash', input: { command: 'git push origin' } }, { name: 'bash', input: { command: 'rm x' } }] }, { text: 'done' }], { plugins: [rules] });
  assert.deepEqual(r.ran, ['make build'], 'hook allow converts only the default ask; explicit ask and deny rules still apply');
  assert.match(r.ends[1], /needs approval/);
  assert.match(r.ends[2], /deny rule/);
});

test('command hooks: loadClaudeSettingsHooks converts settings.json and reports unsupported entries', async () => {
  const skipped: string[] = [];
  const settings = JSON.stringify({
    permissions: { allow: ['Bash(npm test)'] },
    hooks: {
      PreToolUse: [
        { matcher: 'Bash', hooks: [{ type: 'command', command: script('settings-deny', `if (input.tool_input.command.includes('danger')) { process.stderr.write('settings hook blocked it'); process.exit(2); }`), timeout: 5 }] },
        { matcher: 'Write', hooks: [{ type: 'http', url: 'https://hooks.example' }] },
      ],
      Notification: [{ hooks: [{ type: 'command', command: 'true' }] }],
    },
  });
  const regs = loadClaudeSettingsHooks(settings, { onSkip: (m) => skipped.push(m), defaults: { failMode: 'closed' } });
  assert.equal(regs.length, 1);
  assert.equal(regs[0].event, 'tool.call');
  assert.equal(regs[0].failMode, 'closed');
  assert.equal(skipped.length, 2);
  assert.match(skipped.join('\n'), /http.*not supported/);
  assert.match(skipped.join('\n'), /unsupported hook event Notification/);
  const r = await runWith(regs, [{ toolCalls: [{ name: 'bash', input: { command: 'echo danger' } }, { name: 'bash', input: { command: 'echo safe' } }] }, { text: 'done' }]);
  assert.deepEqual(r.ran, ['echo safe']);
  assert.match(r.ends[0], /settings hook blocked it/);
  assert.deepEqual(loadClaudeSettingsHooks({ disableAllHooks: true, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'x' }] }] } }), []);
  assert.ok(existsSync(dir));
});

test('command hooks: tool input translation helpers', () => {
  assert.deepEqual(toClaudeToolInput('edit', { path: 'a', old_string: 'x', new_string: 'y' }), { path: 'a', old_string: 'x', new_string: 'y', file_path: 'a' });
  assert.deepEqual(toClaudeToolInput('bash', { command: 'ls', timeout_ms: 5000 }), { command: 'ls', timeout_ms: 5000, timeout: 5000 });
  assert.deepEqual(fromClaudeToolInput('edit', { path: 'a' }, { path: 'a', file_path: 'b', old_string: 'x' }), { path: 'b', old_string: 'x' });
  assert.deepEqual(fromClaudeToolInput('bash', { command: 'ls' }, { command: 'ls -la', timeout: 1000 }), { command: 'ls -la', timeout_ms: 1000 });
});

test('command hooks: empty or absent Claude settings mean "no hooks"; the component needs settings and says so', async () => {
  for (const v of [undefined, null, '', '   ', 'null', '[1]', []] as unknown[]) assert.deepEqual(loadClaudeSettingsHooks(v as never), [], JSON.stringify(v));
  assert.throws(() => loadClaudeSettingsHooks('{ not json'), SyntaxError);
  const { buildHarness } = await import('../src/compose/build.ts');
  const build = (withOpts?: Record<string, unknown>) =>
    buildHarness(
      {
        name: 'claude-hooks-probe',
        model: { provider: 'scripted', model: 'scripted' },
        environment: { kind: 'memory' },
        tools: { preset: 'none' },
        components: [withOpts ? { use: 'guardrails/claude-hooks', with: withOpts } : { use: 'guardrails/claude-hooks' }],
      } as never,
      { task: 't', provider: new ScriptedProvider([]), env: new MemoryEnvironment() },
    );
  await assert.rejects(build(), /guardrails\/claude-hooks: the `settings` option is required/);
  // control: settings given as an object or a file path still load
  const settings = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'true' }] }] } };
  const file = path.join(dir, 'claude-settings.json');
  writeFileSync(file, JSON.stringify(settings));
  for (const opt of [settings, file]) assert.ok((await build({ settings: opt })).config.hooks?.some((h) => h.name?.startsWith('claude-settings:')));
});
