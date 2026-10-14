import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli/main.ts', import.meta.url));
const run = (...args: string[]) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 60_000 });
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
};

test('hforge resume/report: a missing journal is an error, not "a finished run"; missing positionals report usage', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hforge-cli-'));
  try {
    const spec = path.join(dir, 'spec.json');
    writeFileSync(spec, JSON.stringify({ name: 'cli-probe', model: { provider: 'anthropic', model: 'claude-sonnet-4-5' }, environment: { kind: 'memory' }, tools: { preset: 'none' } }));
    const missing = run('resume', spec, path.join(dir, 'nope.jsonl'));
    assert.equal(missing.code, 1, missing.out);
    assert.match(missing.out, /journal not found/);
    assert.doesNotMatch(missing.out, /finished run/);
    const noJournal = run('resume', spec);
    assert.equal(noJournal.code, 1, noJournal.out);
    assert.match(noJournal.out, /missing <journal\.jsonl> argument/);
    const noSpec = run('describe');
    assert.equal(noSpec.code, 1, noSpec.out);
    assert.match(noSpec.out, /missing <spec\.json\|blueprint> argument/);
    const report = run('report', path.join(dir, 'nope.jsonl'));
    assert.equal(report.code, 1, report.out);
    assert.match(report.out, /journal not found/);
    // control: a finished journal is still recognised as finished
    const finished = path.join(dir, 'finished.jsonl');
    writeFileSync(finished, JSON.stringify({ type: 'session.end', sessionId: 's1', epoch: 0, result: { status: 'completed', finalText: 'done', turns: 1, usage: { inputTokens: 1, outputTokens: 1 }, durationMs: 10 } }) + '\n');
    const done = run('resume', spec, finished);
    assert.equal(done.code, 0, done.out);
    assert.match(done.out, /finished run \(completed\); nothing to resume/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
