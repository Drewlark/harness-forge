import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemoryEnvironment } from '../src/env/memory.ts';
import type { ExecResult } from '../src/core/types.ts';

// MemoryEnvironment must honour the same cancellation contract as the real providers.
test('memory env exec refuses an already-aborted signal before the handler runs', async () => {
  const env = new MemoryEnvironment({ 'keep.txt': 'x\n' });
  env.onExec((cmd, e) => (cmd === 'rm keep.txt' ? e.deleteFile('keep.txt').then((): ExecResult => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 0 })) : undefined));
  const ctl = new AbortController();
  ctl.abort();
  const r = await env.exec('rm keep.txt', { signal: ctl.signal });
  assert.equal(r.exitCode, 130);
  assert.equal(await env.exists('keep.txt'), true, 'cancelled exec mutated the fake filesystem');
});

test('memory env exec stops waiting on abort mid-flight and on timeoutMs', async () => {
  const env = new MemoryEnvironment();
  env.onExec((cmd) => (cmd === 'slow' ? new Promise<ExecResult>((res) => setTimeout(() => res({ exitCode: 0, stdout: 'late', stderr: '', durationMs: 0 }), 2_000)) : undefined));
  const ctl = new AbortController();
  setTimeout(() => ctl.abort(), 30);
  const t = Date.now();
  const aborted = await env.exec('slow', { signal: ctl.signal });
  assert.equal(aborted.exitCode, 130);
  const timed = await env.exec('slow', { timeoutMs: 30 });
  assert.equal(timed.timedOut, true);
  assert.match(timed.stderr, /timed out after 30ms/);
  assert.ok(Date.now() - t < 1_500, 'exec waited for the cancelled handler');
});

test('memory env exec control: normal behaviour unchanged', async () => {
  const env = new MemoryEnvironment();
  env.onExec((cmd) => (cmd === 'hi' ? { exitCode: 0, stdout: 'hi\n', stderr: '', durationMs: 0 } : undefined));
  assert.equal((await env.exec('hi', { signal: new AbortController().signal, timeoutMs: 5_000 })).stdout, 'hi\n');
  assert.equal((await env.exec('nope')).exitCode, 127);
  assert.deepEqual(env.commands, ['hi', 'nope']);
});
