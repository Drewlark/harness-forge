import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalEnvironment } from '../src/env/local.ts';

const roots: string[] = [];
const tmp = (p: string) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
  roots.push(d);
  return d;
};
after(() => {
  for (const d of roots) fs.rmSync(d, { recursive: true, force: true });
});

// stdin larger than the pipe buffer that the command never reads: the pending write fails
// with EPIPE on child.stdin, which was unhandled and killed the whole harness process.
// Run in a child process so the crash is an assertion failure, not a dead test runner.
test('exec with a stdin the command does not read resolves instead of crashing the process', () => {
  const dir = tmp('hf-stdin-');
  const file = path.join(dir, 'case.mts');
  const localTs = new URL('../src/env/local.ts', import.meta.url).pathname;
  fs.writeFileSync(
    file,
    `import { LocalEnvironment } from ${JSON.stringify(localTs)};\n` +
      `const env = new LocalEnvironment({ cwd: ${JSON.stringify(dir)} });\n` +
      `const big = 'x'.repeat(1024 * 1024);\n` +
      `const a = await env.exec('true', { stdin: big });\n` +
      `const b = await env.exec('head -c 5', { stdin: big });\n` +
      `console.log(JSON.stringify({ a: [a.exitCode, a.stderr], b: [b.exitCode, b.stdout, b.stderr] }));\n`,
  );
  const r = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, `harness process died: ${r.stderr.slice(0, 400)}`);
  const out = JSON.parse(r.stdout.trim().split('\n').pop()!);
  assert.equal(out.a[0], 0);
  assert.match(out.a[1], /stdin/, 'undelivered input is reported');
  assert.equal(out.b[1], 'xxxxx', 'what the command did read is kept');
});

test('exec control: stdin the command reads is delivered in full, with no annotation', async () => {
  const env = new LocalEnvironment({ cwd: tmp('hf-stdin-ok-') });
  const payload = 'y'.repeat(512 * 1024);
  const r = await env.exec('cat', { stdin: payload });
  assert.equal(r.exitCode, 0);
  assert.equal(r.stdout.length, payload.length);
  assert.equal(r.stderr, '');
});

test('exec with an already-aborted signal does not run the command', async () => {
  const dir = tmp('hf-abort-');
  const env = new LocalEnvironment({ cwd: dir });
  const ctl = new AbortController();
  ctl.abort();
  const r = await env.exec('touch ran', { signal: ctl.signal });
  assert.equal(fs.existsSync(path.join(dir, 'ran')), false, 'side effect happened despite the abort');
  assert.notEqual(r.exitCode, 0);
  assert.equal(r.stdout, '');
  // control: a live signal still runs
  const ok = await env.exec('echo fine', { signal: new AbortController().signal });
  assert.deepEqual([ok.exitCode, ok.stdout], [0, 'fine\n']);
});

test('exec with a missing or non-directory cwd resolves with an actionable error', async () => {
  const dir = tmp('hf-cwd-');
  fs.writeFileSync(path.join(dir, 'afile'), 'x');
  fs.mkdirSync(path.join(dir, 'here'));
  const env = new LocalEnvironment({ cwd: dir });
  const missing = await env.exec('pwd', { cwd: 'nope' });
  assert.notEqual(missing.exitCode, 0);
  assert.match(missing.stderr, /no such working directory/);
  assert.ok(missing.stderr.includes(path.join(dir, 'nope')));
  assert.doesNotMatch(missing.stderr, /spawn \/bin\/bash/, 'the shell is not the problem');
  const file = await env.exec('pwd', { cwd: 'afile' }); // used to reject (sync ENOTDIR inside the executor)
  assert.match(file.stderr, /not a directory/);
  // controls
  const good = await env.exec('pwd', { cwd: 'here' });
  assert.equal(good.stdout.trim(), path.join(dir, 'here'));
  const noShell = await new LocalEnvironment({ cwd: dir, shell: '/nonexistent/hf-shell' }).exec('echo hi');
  assert.match(noShell.stderr, /hf-shell/);
  assert.doesNotMatch(noShell.stderr, /working directory/);
});
