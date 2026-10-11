import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { globToRegExp } from '../src/tools/search.ts';
import { globToRegExp as gitignoreGlob } from '../src/integrations/util.ts';
import { backgroundShellTools } from '../src/tools/shell.ts';
import { LocalEnvironment } from '../src/env/local.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { WorktreeEnvironment } from '../src/env/worktree.ts';
import { runAgent } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import type { AgentEvent, Environment, SessionHandle, ToolResult } from '../src/core/types.ts';

const SEARCH_URL = new URL('../src/tools/search.ts', import.meta.url).href;

test('globToRegExp: unclosed brace terminates (run in a child process so a hang fails instead of blocking)', () => {
  const code = `const { globToRegExp } = await import(${JSON.stringify(SEARCH_URL)}); for (const g of ['a{b', '{', 'src/{x,y', '{a,{b}', 'x}{', '[abc', '{[}]']) globToRegExp(g); console.log('ok');`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 10_000, cwd: fileURLToPath(new URL('..', import.meta.url)) });
  assert.equal(r.signal, null, 'globToRegExp hung on an unclosed brace');
  assert.equal(r.stdout.trim(), 'ok', r.stderr);
});

test('globToRegExp: unclosed/stray brackets and braces are literal', () => {
  assert.ok(globToRegExp('a{b').test('a{b'));
  assert.ok(!globToRegExp('a{b').test('ab'));
  assert.ok(globToRegExp('x}').test('x}'));
  assert.ok(globToRegExp('{a,{b}').test('{a,b'));
  assert.ok(globToRegExp('file[1').test('file[1'));
  assert.ok(globToRegExp('[z-a]').test('[z-a]'));
});

test('globToRegExp: globs inside braces are translated', () => {
  const re = globToRegExp('{*.ts,*.js}');
  assert.ok(re.test('a.ts'));
  assert.ok(re.test('b.js'));
  assert.ok(!re.test('c.md'));
  assert.ok(!re.test('dir/a.ts'), '* stays within a segment inside braces');
  assert.ok(globToRegExp('src/{lib,test}/**/*.{ts,tsx}').test('src/test/a/b.tsx'));
  assert.ok(globToRegExp('{src/**,docs}/x').test('src/a/b/x'));
  assert.ok(globToRegExp('a.{b,{c,d}}').test('a.d'));
});

test('globToRegExp: existing semantics', () => {
  assert.ok(globToRegExp('**/*.ts').test('a.ts'));
  assert.ok(globToRegExp('**/*.ts').test('a/b/c.ts'));
  assert.ok(globToRegExp('tests/**').test('tests/a/b.ts'));
  assert.ok(!globToRegExp('tests/**').test('src/tests.ts'));
  assert.ok(!globToRegExp('*.ts').test('a/b.ts'), 'no implicit any-depth matching here');
  assert.ok(globToRegExp('a?.md').test('ab.md'));
  assert.ok(globToRegExp('a.b+c').test('a.b+c'));
  assert.ok(!globToRegExp('a.b').test('axb'));
  assert.ok(globToRegExp('src/[ab]?.js').test('src/a1.js'));
  assert.ok(globToRegExp('[!a]x').test('bx') && !globToRegExp('[!a]x').test('ax'));
  assert.ok(globToRegExp('/abs/**/x').test('/abs/x'));
});

test('integrations/util globToRegExp shares the translator and keeps gitignore anchoring', () => {
  assert.ok(gitignoreGlob('*.md').test('docs/deep/readme.md'));
  assert.ok(gitignoreGlob('/a.md').test('a.md') && !gitignoreGlob('/a.md').test('x/a.md'));
  assert.ok(gitignoreGlob('build/').test('build/x/y'));
  assert.ok(gitignoreGlob('{*.ts,*.js}').test('src/a.js'));
  assert.ok(gitignoreGlob('a{b').test('x/a{b'));
});

// ---------------------------------------------------------------------------
// Background shell tools
// ---------------------------------------------------------------------------

function fakeSession(id = 's1') {
  const listeners = new Set<(e: AgentEvent) => void>();
  const session = {
    id,
    state: new Map<string, unknown>(),
    subscribe(l: (e: AgentEvent) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  } as unknown as SessionHandle;
  const end = (sessionId = id) => {
    for (const l of [...listeners]) l({ type: 'session.end', sessionId, agentPath: [], ts: Date.now(), result: {} as any });
  };
  return { session, end };
}

function bgTools(env: Environment, session: SessionHandle) {
  const [start, output, kill] = backgroundShellTools();
  const ctx = { callId: 'c', env, signal: new AbortController().signal, session };
  const call = async (t: typeof start, input: unknown) => (await t.execute(input, ctx)) as ToolResult;
  return {
    start: (input: { command: string; cwd?: string }) => call(start, input),
    output: (id: string) => call(output, { id }),
    kill: (id: string) => call(kill, { id }),
  };
}

const idOf = (r: ToolResult) => /Started (bg_\S+):/.exec(String(r.content))![1];

async function until(cond: () => boolean, ms = 5000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); // an unreaped zombie is dead
  } catch {
    return true; // no procfs (macOS)
  }
}

const readPid = (dir: string, f: string) => Number(readFileSync(path.join(dir, f), { encoding: 'utf8', flag: 'a+' }).trim() || 0);

function killPids(pids: number[]): void {
  for (const p of pids) {
    try {
      if (p) process.kill(p, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

async function finalOutput(t: ReturnType<typeof bgTools>, id: string): Promise<string> {
  let all = '';
  for (let i = 0; i < 250; i++) {
    const r = String((await t.output(id)).content);
    all += r;
    if (/\[exited with code/.test(r)) return all;
    await new Promise((res) => setTimeout(res, 20));
  }
  throw new Error('background process did not exit');
}

test('bash_background: a missing cwd is reported to the model instead of crashing the harness', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hf-bg-'));
  try {
    const t = bgTools(new LocalEnvironment({ cwd: dir }), fakeSession().session);
    const r = await t.start({ command: 'echo hi', cwd: 'does-not-exist' });
    assert.equal(r.isError, true);
    assert.match(String(r.content), /Could not start the background process: .*ENOENT.*does-not-exist/);
    const outside = await t.start({ command: 'echo hi', cwd: '../..' });
    assert.equal(outside.isError, true);
    assert.match(String(outside.content), /outside the workspace/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bash_background: runs through the environment (command wrapping, configured env, worktree delegation); unsupported envs fail', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hf-bg-'));
  process.env.HF_BG_SECRET = 'leak';
  try {
    const env = new LocalEnvironment({
      cwd: dir,
      env: { PATH: process.env.PATH, FOO: 'bar' },
      wrapCommand: (command) => ['/bin/bash', ['-c', `export WRAPPED=yes; ${command}`]],
    });
    const t = bgTools(env, fakeSession().session);
    const id = idOf(await t.start({ command: 'echo "$WRAPPED $FOO ${HF_BG_SECRET:-unset}"' }));
    assert.match(await finalOutput(t, id), /yes bar unset/);

    const wt = new WorktreeEnvironment({ dir } as any, env);
    const t2 = bgTools(wt, fakeSession().session);
    assert.match(await finalOutput(t2, idOf(await t2.start({ command: 'echo via $WRAPPED' }))), /via yes/);

    const mem = await bgTools(new MemoryEnvironment(), fakeSession().session).start({ command: 'sleep 1' });
    assert.equal(mem.isError, true);
    assert.match(String(mem.content), /not supported in memory environments/);
    const memWt = await bgTools(new WorktreeEnvironment({ dir } as any, new MemoryEnvironment()), fakeSession().session).start({ command: 'sleep 1' });
    assert.equal(memWt.isError, true);
    assert.match(String(memWt.content), /does not support background processes/);
  } finally {
    delete process.env.HF_BG_SECRET;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bash_background: session end kills the process group (only for that session); bash_kill works', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hf-bg-'));
  const pids: number[] = [];
  try {
    const { session, end } = fakeSession('parent');
    const t = bgTools(new LocalEnvironment({ cwd: dir }), session);
    // The leader exits at once; the backgrounded sleep stays in its process group.
    await t.start({ command: 'sleep 30 & echo $! > orphan.pid' });
    await t.start({ command: 'echo $$ > leader.pid; exec sleep 30' });
    const killed = idOf(await t.start({ command: 'echo $$ > killed.pid; exec sleep 30' }));
    await until(() => ['orphan.pid', 'leader.pid', 'killed.pid'].every((f) => readPid(dir, f) > 0));
    const [orphan, leader, k] = ['orphan.pid', 'leader.pid', 'killed.pid'].map((f) => readPid(dir, f));
    pids.push(orphan, leader, k);
    assert.ok(alive(orphan) && alive(leader) && alive(k));

    assert.match(String((await t.kill(killed)).content), /Killed/);
    await until(() => !alive(k));

    end('child-session'); // a subagent's session.end bubbling up must not kill the parent's processes
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(alive(orphan) && alive(leader));

    end();
    await until(() => !alive(orphan) && !alive(leader));
  } finally {
    killPids(pids);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bash_background: processes are killed when a real session ends', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hf-bg-'));
  let pid = 0;
  try {
    const provider = new ScriptedProvider([
      { toolCalls: [{ name: 'bash_background', input: { command: 'echo $$ > p.pid; exec sleep 30' } }] },
      async () => {
        await until(() => readPid(dir, 'p.pid') > 0);
        pid = readPid(dir, 'p.pid');
        assert.ok(alive(pid));
        return { text: 'done' };
      },
    ]);
    const r = await runAgent({ provider, model: 't', env: new LocalEnvironment({ cwd: dir }), tools: backgroundShellTools() }, 'go');
    assert.equal(r.status, 'completed');
    assert.ok(pid > 0);
    await until(() => !alive(pid));
  } finally {
    killPids([pid]);
    rmSync(dir, { recursive: true, force: true });
  }
});
