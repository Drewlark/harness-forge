import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkSuite, loadSuiteDir } from '../src/evals/index.ts';

const repo = path.resolve(import.meta.dirname, '..');

for (const dir of ['examples/eval-suite', 'examples/js-maintenance-suite']) {
  test(`${dir}: the no-op agent fails and the reference solution passes every task`, { skip: process.platform === 'win32' }, async () => {
    const report = await checkSuite(await loadSuiteDir(path.join(repo, dir)), { requireSolution: true });
    assert.equal(report.ok, true, report.markdown);
  });
}

test('checkSuite flags graders that accept the starting workspace and solutions that fail', { skip: process.platform === 'win32' }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'hforge-suite-check-'));
  const task = (name: string, test: string, solve?: string) => {
    mkdirSync(path.join(root, name, 'tests'), { recursive: true });
    writeFileSync(path.join(root, name, 'instruction.md'), `Task ${name}`);
    writeFileSync(path.join(root, name, 'tests', 'test.sh'), test);
    if (solve !== undefined) {
      mkdirSync(path.join(root, name, 'solution'), { recursive: true });
      writeFileSync(path.join(root, name, 'solution', 'solve.sh'), solve);
      writeFileSync(path.join(root, name, 'solution', 'answer.txt'), '42\n');
    }
  };
  try {
    // The grader also checks the solution directory was removed before grading.
    task('good', 'test ! -e .harness-eval/solution && grep -q 42 answer.txt', 'cp "$(dirname "$0")/answer.txt" .');
    task('always-passes', 'exit 0', 'true');
    task('broken-solution', 'grep -q 42 answer.txt', 'echo 41 > answer.txt');
    task('no-solution', 'grep -q 42 answer.txt');
    const report = await checkSuite(await loadSuiteDir(root));
    const row = (id: string) => report.rows.find((r) => r.taskId === id)!;
    assert.deepEqual(row('good').problems, []);
    assert.equal(row('good').oraclePass, true);
    assert.match(row('always-passes').problems.join(), /passes with no agent work/);
    assert.match(row('broken-solution').problems.join(), /reference solution fails/);
    assert.equal(row('no-solution').oraclePass, undefined);
    assert.deepEqual(row('no-solution').problems, []);
    assert.equal(report.ok, false);
    assert.match(report.markdown, /\*\*2 with problems\*\* · 1 without a reference solution/);
    const strict = await checkSuite(await loadSuiteDir(root), { requireSolution: true });
    assert.match(strict.rows.find((r) => r.taskId === 'no-solution')!.problems.join(), /no reference solution/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
