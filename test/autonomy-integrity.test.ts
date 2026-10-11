import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LocalEnvironment } from '../src/env/local.ts';
import { diffIntegrityVerifier, protectedPaths, shellWritePaths } from '../src/autonomy/integrity.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';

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

test('protectedPaths: shell write targets come from the parser, for every shell tool', async () => {
  const env = new MemoryEnvironment({ 'tests/a.test.ts': 'assert(1)' });
  const plugin = protectedPaths({ patterns: ['tests/**', '**/*.spec.ts'] });
  const decide = async (name: string, input: unknown) => {
    const r = await plugin.hooks![0].handler({ payload: { call: { id: 'c', name, input } }, session: { config: { env } } } as any);
    return (r as { decision?: string } | undefined)?.decision ?? 'pass';
  };
  const denied = [
    'echo x 1> tests/a.test.ts',
    'echo x >| tests/a.test.ts',
    'echo x &> tests/a.test.ts',
    'install -m644 /tmp/x tests/a.test.ts',
    'cat /tmp/x | tee -a -i tests/a.test.ts',
    "sed -i 's/a/b/' tests/a.test.ts",
    'cd tests && echo x > a.test.ts',
    "bash -c 'rm tests/a.test.ts'",
    'cp /tmp/x src/b.spec.ts',
    'git checkout HEAD~3 tests/a.test.ts',
    'git checkout -- tests/',
    'rm -rf tests',
    'mv tests old-tests',
  ];
  for (const command of denied) {
    assert.equal(await decide('bash', { command }), 'deny', command);
    assert.equal(await decide('bash_background', { command }), 'deny', `bash_background: ${command}`);
  }
  assert.equal(await decide('bash', { command: 'echo x > a.test.ts', cwd: 'tests' }), 'deny', 'tool cwd is honored');
  const allowed = ['cat tests/a.test.ts', 'cp tests/a.test.ts /tmp/copy.ts', 'echo x > src/a.ts', 'npm test 2>/dev/null', 'tee out.log < tests/a.test.ts', 'git checkout main'];
  for (const command of allowed) assert.equal(await decide('bash', { command }), 'pass', command);

  assert.equal(await decide('write', { path: 'tests/b.test.ts', content: 'x' }), 'deny');
  assert.equal(await decide('apply_patch', { patch: '*** Begin Patch\n*** Update File: src/x.spec.ts\n@@\n-a\n+b\n*** End Patch' }), 'deny');
  assert.equal(await decide('write', { path: 'src/ok.ts', content: 'x' }), 'pass');
  assert.equal(await decide('read', { path: 'tests/a.test.ts' }), 'pass');
  assert.equal(await decide('write', { path: '../outside/tests/a.ts', content: 'x' }), 'pass', 'paths outside the workspace are not matched against workspace globs');

  const noShell = protectedPaths({ patterns: ['tests/**'], shell: false });
  assert.equal(await noShell.hooks![0].handler({ payload: { call: { id: 'c', name: 'bash', input: { command: 'rm -rf tests' } } }, session: { config: { env } } } as any), undefined);
});

test('shellWritePaths resolves targets against cd directories', () => {
  assert.deepEqual(shellWritePaths('cd tests && echo x > a.ts', '/w').sort(), ['/w/a.ts', '/w/tests/a.ts']);
  assert.deepEqual(shellWritePaths('echo x > /abs/f', '/w'), ['/abs/f']);
});
