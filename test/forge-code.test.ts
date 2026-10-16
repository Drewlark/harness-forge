import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { Session, ScriptedProvider, jsonlJournal } from '../src/index.ts';
import { forgeCode } from '../examples/forge-code/agent.ts';

function repo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'forge-code-'));
  writeFileSync(path.join(dir, 'AGENTS.md'), 'Use tabs, never spaces.\n');
  writeFileSync(path.join(dir, 'add.js'), 'export const add = (a, b) => a - b;\n');
  mkdirSync(path.join(dir, '.claude', 'skills', 'release'), { recursive: true });
  writeFileSync(path.join(dir, '.claude', 'skills', 'release', 'SKILL.md'), '---\nname: release\ndescription: How to cut a release\n---\nRun npm version.\n');
  return dir;
}

test('forge-code wires project context, edits under acceptEdits, verifies before finishing', async () => {
  const dir = repo();
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'read', input: { path: 'add.js' } }] },
    { toolCalls: [{ name: 'edit', input: { path: 'add.js', old_string: 'a - b', new_string: 'a + b' } }] },
    { text: 'Fixed add.' },
  ]);
  const { config, wired } = await forgeCode({ cwd: dir, model: 't', provider, mode: 'acceptEdits', verify: `grep -q "a + b" add.js` });
  assert.ok(wired.some((w) => w.startsWith('instructions:')) && wired.includes('skills:1') && wired.includes('subagents'), wired.join(' '));
  const r = await new Session(config).run('add() subtracts; fix it');
  assert.equal(r.status, 'completed', r.reason ?? '');
  assert.match(readFileSync(path.join(dir, 'add.js'), 'utf8'), /a \+ b/);
  const sys = JSON.stringify(provider.requests[0].system);
  assert.match(sys, /Use tabs, never spaces/, 'AGENTS.md reaches the system prompt');
  assert.match(sys, /release/, 'skills are listed');
});

test('forge-code default mode asks before editing; a denial is reported to the model', async () => {
  const dir = repo();
  const asked: string[] = [];
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'write', input: { path: 'new.txt', content: 'x' } }] }, { text: 'ok, I will not write it.' }]);
  const { config } = await forgeCode({ cwd: dir, model: 't', provider, approve: async (call) => (asked.push(call.name), { decision: 'deny', reason: 'user said no' }) });
  const r = await new Session(config).run('write new.txt');
  assert.equal(r.status, 'completed');
  assert.deepEqual(asked, ['write']);
  const results = JSON.stringify(provider.requests[1].messages.at(-1));
  assert.match(results, /user said no/);
});

test('forge-code blocks a dangerous command even when all shell commands are allowed', async () => {
  const dir = repo();
  const provider = new ScriptedProvider([{ toolCalls: [{ name: 'bash', input: { command: 'rm -rf ~' } }] }, { text: 'refused' }]);
  const { config } = await forgeCode({ cwd: dir, model: 't', provider, mode: 'acceptEdits', allow: ['Bash'] });
  await new Session(config).run('clean up');
  assert.match(JSON.stringify(provider.requests[1].messages.at(-1)), /forbidden/i);
});

test('forge-code one-shot: --verify command runs unasked, checkpoint commits the work but not .harness/', async () => {
  const dir = repo();
  execSync('git init -q && git add -A && git -c user.email=t@t -c user.name=t commit -qm init', { cwd: dir });
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'bash', input: { command: 'node -e "process.exit(0)"' } }] },
    { toolCalls: [{ name: 'edit', input: { path: 'add.js', old_string: 'a - b', new_string: 'a + b' } }] },
    { text: 'done' },
  ]);
  const { config } = await forgeCode({ cwd: dir, model: 't', provider, mode: 'acceptEdits', verify: 'node -e "process.exit(0)"', components: { checkpoints: true } });
  const session = new Session(config);
  session.subscribe(jsonlJournal(path.join(dir, '.harness', 'forge-code', 'j.jsonl')));
  const r = await session.run('fix add');
  assert.equal(r.status, 'completed', r.reason ?? '');
  assert.doesNotMatch(JSON.stringify(provider.requests[1].messages.at(-1)), /not approved|needs approval/);
  const files = execSync('git show --name-only --format= HEAD', { cwd: dir, encoding: 'utf8' });
  assert.match(files, /add\.js/);
  assert.doesNotMatch(files, /\.harness/);
});

test('forge-code ablation flags remove components', async () => {
  const { config, wired } = await forgeCode({ cwd: repo(), model: 't', provider: new ScriptedProvider([]), components: { subagents: false, planning: false, stuck: false, context: false, guardrails: false, projectContext: false, diagnostics: false } });
  assert.deepEqual(wired, []);
  assert.ok(!config.tools!.some((t) => t.name === 'task' || t.name === 'todo_write'));
  assert.equal(config.context, undefined);
});

test('fsTools maxOverwriteLines: a large existing file must be changed with edit, new and small files can be written', async () => {
  const dir = repo();
  writeFileSync(path.join(dir, 'big.js'), Array.from({ length: 100 }, (_, i) => `const x${i} = ${i};`).join('\n'));
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'read', input: { path: 'big.js' } }] },
    { toolCalls: [{ name: 'write', input: { path: 'big.js', content: 'const x0 = 1;\n' } }] },
    { toolCalls: [{ name: 'write', input: { path: 'fresh.js', content: 'new\n' } }] },
    { text: 'done' },
  ]);
  const { config } = await forgeCode({ cwd: dir, model: 't', provider, mode: 'acceptEdits' });
  await new Session(config).run('change x0');
  assert.match(JSON.stringify(provider.requests[2].messages.at(-1)), /use|edit/i);
  assert.equal(readFileSync(path.join(dir, 'big.js'), 'utf8').split('\n').length, 100, 'big.js untouched');
  assert.equal(readFileSync(path.join(dir, 'fresh.js'), 'utf8'), 'new\n');
});

test('editDiagnostics: an edit that leaves an undefined name gets the problem appended to its result', async () => {
  const dir = repo();
  const bad = 'class A:\n    def f(self):\n        return features.get(1)\n';
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'write', input: { path: 'a.py', content: bad } }] },
    { toolCalls: [{ name: 'write', input: { path: 'b.py', content: 'import os\nprint(os.sep)\n' } }] },
    { toolCalls: [{ name: 'write', input: { path: 'c.json', content: '{"a": 1,}' } }] },
    { toolCalls: [{ name: 'write', input: { path: 'd.js', content: 'const x = ;\n' } }] },
    { text: 'done' },
  ]);
  const { config } = await forgeCode({ cwd: dir, model: 't', provider, mode: 'acceptEdits' });
  await new Session(config).run('write files');
  const result = (i: number) => JSON.stringify(provider.requests[i].messages.findLast((m) => m.content.some((p) => p.type === 'tool_result')));
  assert.match(result(1), /undefined name 'features'/);
  assert.doesNotMatch(result(2), /problems/, 'clean file: nothing appended');
  assert.match(result(3), /invalid JSON/);
  assert.match(result(4), /SyntaxError|Unexpected token/);
});

test('editDiagnostics refuses to finish on a broken file; the agent may regenerate a file it created', async () => {
  const dir = repo();
  const big = (body: string) => Array.from({ length: 80 }, (_, i) => `x${i} = ${i}`).join('\n') + '\n' + body;
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'write', input: { path: 'gen.py', content: big('print(x0') } }] },
    { text: 'done' },
    { toolCalls: [{ name: 'write', input: { path: 'gen.py', content: big('print(x0)\n') } }] },
    { text: 'fixed' },
  ]);
  const { config } = await forgeCode({ cwd: dir, model: 't', provider, mode: 'acceptEdits' });
  const r = await new Session(config).run('generate');
  assert.equal(r.finalText, 'fixed');
  assert.match(JSON.stringify(provider.requests[2].messages), /still have problems/);
  assert.match(readFileSync(path.join(dir, 'gen.py'), 'utf8'), /print\(x0\)\n$/, 'own 81-line file could be rewritten');
});

test('the handoff note is writable under guardrails; the rest of .harness/ is not', async () => {
  const dir = repo();
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'write', input: { path: '.harness/HANDOFF.md', content: 'notes' } }] },
    { toolCalls: [{ name: 'write', input: { path: '.harness/rules/x.md', content: 'evil' } }] },
    { text: 'ok' },
  ]);
  const { config } = await forgeCode({ cwd: dir, model: 't', provider, mode: 'acceptEdits' });
  await new Session(config).run('note');
  assert.equal(readFileSync(path.join(dir, '.harness/HANDOFF.md'), 'utf8'), 'notes');
  assert.ok(!existsSync(path.join(dir, '.harness/rules/x.md')));
});
