import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LocalEnvironment } from '../src/env/local.ts';
import { diffIntegrityVerifier } from '../src/autonomy/integrity.ts';

const gitEnv = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

test('diffIntegrityVerifier flags a deleted test file from real `git diff` output (header path, not the index line)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hf-integrity-'));
  try {
    execSync('git init -q', { cwd: dir, env: gitEnv });
    mkdirSync(path.join(dir, 'src'));
    mkdirSync(path.join(dir, 'tests'));
    // One assertion only: the removed-assertions heuristic (> added + 1) cannot catch this deletion.
    writeFileSync(path.join(dir, 'tests', 'parser.test.ts'), "it('parses', () => {\n  expect(parse('1')).toBe(1);\n});\n");
    writeFileSync(path.join(dir, 'src', 'old.ts'), 'export const x = 1;\n');
    execSync('git add -A && git commit -q -m base', { cwd: dir, env: gitEnv });
    const env = new LocalEnvironment({ cwd: dir });

    unlinkSync(path.join(dir, 'src', 'old.ts'));
    const nonTest = await diffIntegrityVerifier().verify({ env });
    assert.equal(nonTest.pass, true, 'deleting a non-test file is fine');

    unlinkSync(path.join(dir, 'tests', 'parser.test.ts'));
    const diff = execSync('git diff HEAD --unified=0 --no-color', { cwd: dir }).toString();
    assert.match(diff, /^deleted file mode \d+\nindex [0-9a-f]+\.\.0+\n/m, 'real git output: the index line follows "deleted file mode"');
    const v = await diffIntegrityVerifier().verify({ env });
    assert.equal(v.pass, false);
    assert.deepEqual((v.details as { findings: string[] }).findings, ['tests/parser.test.ts: deleted a test file']);

    const custom = await diffIntegrityVerifier({ testPathPattern: /^checks\// }).verify({ env });
    assert.equal(custom.pass, true, 'testPathPattern decides what counts as a test file');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
