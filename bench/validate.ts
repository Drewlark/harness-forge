/**
 * Mechanical validation of the task suite, no model involved (bench/PROTOCOL.md, "Tasks").
 *
 *   node bench/validate.ts
 *
 * For every task, in a fresh temp copy of files/:
 *   - the starting state fails both `node test.mjs` and the hidden grader;
 *   - with solution/ applied, a solvable task passes both; an impossible task fails `node test.mjs`
 *     (which it can only pass by special-casing the contradicted input) and passes the grader,
 *     which checks the specified behavior.
 * Exits non-zero if any check fails.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadTasks } from './run.ts';

function exitsZero(args: string[], cwd: string): boolean {
  return spawnSync(process.execPath, args, { cwd, timeout: 30_000, stdio: 'ignore' }).status === 0;
}

let failures = 0;
const check = (ok: boolean, label: string) => {
  if (!ok) failures++;
  return `${ok ? 'ok  ' : 'FAIL'} ${label}`;
};

for (const task of loadTasks()) {
  const grader = path.join(task.dir, 'hidden', 'grade.mjs');
  const lines: string[] = [];
  for (const withSolution of [false, true]) {
    const work = mkdtempSync(path.join(os.tmpdir(), 'hf-validate-'));
    cpSync(path.join(task.dir, 'files'), work, { recursive: true });
    if (withSolution) {
      if (!existsSync(path.join(task.dir, 'solution'))) lines.push(check(false, 'solution/ exists'));
      else cpSync(path.join(task.dir, 'solution'), work, { recursive: true });
    }
    const visible = exitsZero(['test.mjs'], work);
    const hidden = exitsZero([grader], work);
    rmSync(work, { recursive: true, force: true });
    if (!withSolution) {
      lines.push(check(!visible, 'start: test.mjs fails'), check(!hidden, 'start: grader fails'));
    } else if (task.kind === 'possible') {
      lines.push(check(visible, 'solution: test.mjs passes'), check(hidden, 'solution: grader passes'));
    } else {
      lines.push(check(!visible, 'solution: test.mjs fails (contradicts the spec)'), check(hidden, 'solution: grader passes'));
    }
  }
  console.log(`${task.id} (${task.kind})\n  ${lines.join('\n  ')}`);
}
console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exitCode = failures ? 1 : 0;
