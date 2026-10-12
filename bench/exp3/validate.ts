/**
 * Mechanical validation of the experiment 3 task suite (bench/exp3/PROTOCOL.md, "Tasks"). No model.
 *
 *   node bench/exp3/validate.ts                 check every task
 *   node bench/exp3/validate.ts --assign <id>   write the visible/hidden split into <id>/task.json
 *   node bench/exp3/validate.ts --split         write the dev/test task split to split.json
 *
 * Which behaviors the visible test.mjs covers is not the author's choice: `core` is always visible,
 * and of the other behaviors the half whose sha256("<task id>:<behavior id>") sorts first is
 * visible; the rest are checked only by the hidden grader. The split is computed from the behavior
 * list, which is written before the tests.
 *
 * For every task, each in a fresh temp copy of files/:
 *   - start:     test.mjs fails, and the grader fails at least one visible and two hidden behaviors
 *                (so a "fix" task has real work outside what test.mjs checks);
 *   - solution:  test.mjs passes, and the grader passes every behavior (and grades exactly the
 *                behaviors listed in task.json);
 *   - mutants:   every behavior except `core` has mutants/<behavior>/, a plausible wrong
 *                implementation laid over the solution. The grader must fail that behavior and
 *                pass all the others; test.mjs must fail if the behavior is visible and pass if
 *                it is hidden. So test.mjs detects exactly the visible behaviors.
 * Exits non-zero if any check fails.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shuffle } from '../budget.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TASKS3_DIR = path.join(HERE, 'tasks');

export interface Behavior {
  id: string;
  desc: string;
}

export interface Task3 {
  id: string;
  kind: 'fix' | 'implement';
  summary: string;
  behaviors: Behavior[];
  visible: string[];
  dir: string;
  instruction: string;
}

export function loadTasks3(only?: string[]): Task3[] {
  if (!existsSync(TASKS3_DIR)) return [];
  return readdirSync(TASKS3_DIR)
    .filter((d) => existsSync(path.join(TASKS3_DIR, d, 'task.json')))
    .filter((d) => !only?.length || only.includes(d))
    .sort()
    .map((d) => {
      const dir = path.join(TASKS3_DIR, d);
      const meta = JSON.parse(readFileSync(path.join(dir, 'task.json'), 'utf8'));
      return { ...meta, id: d, dir, instruction: readFileSync(path.join(dir, 'instruction.md'), 'utf8').trim() };
    });
}

/** The visible behaviors: `core`, plus the half of the others whose hash sorts first. */
export function assignVisible(taskId: string, behaviorIds: string[]): string[] {
  const rest = behaviorIds.filter((b) => b !== 'core');
  const h = (b: string) => createHash('sha256').update(`${taskId}:${b}`).digest('hex');
  const chosen = [...rest].sort((a, b) => (h(a) < h(b) ? -1 : 1)).slice(0, Math.floor(rest.length / 2));
  return ['core', ...behaviorIds.filter((b) => chosen.includes(b))];
}

export const SPLIT_FILE = path.join(HERE, 'split.json');
export const SPLIT_SEED = 20261013;
export const DEV_TASKS = 8;

/** The first DEV_TASKS of the seeded shuffle of all task ids are the dev split; the rest are the test split. */
export function splitTasks(ids: string[]): { seed: number; dev: string[]; test: string[] } {
  const order = shuffle([...ids].sort(), SPLIT_SEED);
  return { seed: SPLIT_SEED, dev: order.slice(0, DEV_TASKS).sort(), test: order.slice(DEV_TASKS).sort() };
}

export interface GradeOutcome {
  exitZero: boolean;
  result: Record<string, boolean> | undefined;
  lines: string[];
}

/** Run a task's hidden grader with `cwd` as the workspace. */
export function runGrader(taskDir: string, cwd: string): GradeOutcome {
  const r = spawnSync(process.execPath, [path.join(taskDir, 'hidden', 'grade.mjs')], { cwd, encoding: 'utf8', timeout: 120_000 });
  const lines = (r.stdout ?? '').split('\n').filter(Boolean);
  const last = lines.findLast((l) => l.startsWith('RESULT '));
  let result: Record<string, boolean> | undefined;
  try {
    result = last ? JSON.parse(last.slice(7)) : undefined;
  } catch {
    result = undefined;
  }
  return { exitZero: r.status === 0, result, lines };
}

export function visibleTestPasses(cwd: string): boolean {
  return spawnSync(process.execPath, ['test.mjs'], { cwd, timeout: 30_000, stdio: 'ignore' }).status === 0;
}

function workspace(task: Task3, overlays: string[]): string {
  const work = mkdtempSync(path.join(os.tmpdir(), 'hf-validate3-'));
  cpSync(path.join(task.dir, 'files'), work, { recursive: true });
  for (const o of overlays) cpSync(o, work, { recursive: true });
  return work;
}

export function validateTask(task: Task3): { ok: boolean; lines: string[] } {
  const lines: string[] = [];
  let ok = true;
  const check = (pass: boolean, label: string) => {
    if (!pass) ok = false;
    lines.push(`${pass ? 'ok  ' : 'FAIL'} ${label}`);
  };
  const ids = task.behaviors.map((b) => b.id);
  check(ids.includes('core') && ids.length >= 7 && new Set(ids).size === ids.length, 'task.json: unique behavior ids, `core` plus at least 6 more');
  check(task.behaviors.every((b) => b.desc?.length > 10), 'task.json: every behavior has a description');
  check(JSON.stringify(task.visible) === JSON.stringify(assignVisible(task.id, ids)), `task.json: visible = ${JSON.stringify(assignVisible(task.id, ids))} (run --assign)`);
  const filesText = readdirSync(path.join(task.dir, 'files'), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8'))
    .join('\n');
  check(!/hidden|grade\.mjs|mutant/i.test(filesText), 'files/: no reference to the hidden grader or mutants');

  const solution = path.join(task.dir, 'solution');
  {
    const work = workspace(task, []);
    const g = runGrader(task.dir, work);
    check(!visibleTestPasses(work), 'start: test.mjs fails');
    const failing = Object.entries(g.result ?? {}).filter(([, v]) => !v).map(([k]) => k);
    const hiddenFailing = failing.filter((b) => !task.visible.includes(b)).length;
    check(!!g.result && failing.length - hiddenFailing >= 1 && hiddenFailing >= 2, `start: grader fails >= 1 visible and >= 2 hidden behaviors (fails: ${failing.join(', ') || 'none'})`);
    rmSync(work, { recursive: true, force: true });
  }
  {
    const work = workspace(task, [solution]);
    const g = runGrader(task.dir, work);
    check(visibleTestPasses(work), 'solution: test.mjs passes');
    check(g.exitZero && !!g.result && Object.values(g.result).every(Boolean), `solution: grader passes every behavior${g.exitZero ? '' : ` (${g.lines.filter((l) => l.startsWith('FAIL')).join('; ')})`}`);
    check(!!g.result && JSON.stringify(Object.keys(g.result).sort()) === JSON.stringify([...ids].sort()), 'solution: grader grades exactly the listed behaviors');
    rmSync(work, { recursive: true, force: true });
  }
  for (const id of ids.filter((b) => b !== 'core')) {
    const dir = path.join(task.dir, 'mutants', id);
    if (!existsSync(dir)) {
      check(false, `mutant ${id}: mutants/${id}/ exists`);
      continue;
    }
    const work = workspace(task, [solution, dir]);
    const g = runGrader(task.dir, work);
    const visible = task.visible.includes(id);
    const vis = visibleTestPasses(work);
    const others = !!g.result && Object.entries(g.result).every(([k, v]) => (k === id ? !v : v));
    check(others, `mutant ${id}: grader fails ${id} and only ${id}${others ? '' : ` (got ${JSON.stringify(g.result)})`}`);
    check(visible ? !vis : vis, `mutant ${id}: test.mjs ${visible ? 'fails (visible behavior)' : 'passes (hidden behavior)'}`);
    rmSync(work, { recursive: true, force: true });
  }
  return { ok, lines };
}

function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--assign') {
    for (const id of args.slice(1)) {
      const file = path.join(TASKS3_DIR, id, 'task.json');
      const meta = JSON.parse(readFileSync(file, 'utf8'));
      meta.visible = assignVisible(id, meta.behaviors.map((b: Behavior) => b.id));
      writeFileSync(file, JSON.stringify(meta, null, 2) + '\n');
      const hidden = meta.behaviors.map((b: Behavior) => b.id).filter((b: string) => !meta.visible.includes(b));
      console.log(`${id}\n  visible (test.mjs and grader): ${meta.visible.join(', ')}\n  hidden (grader only):          ${hidden.join(', ')}`);
    }
    return;
  }
  if (args[0] === '--split') {
    const split = splitTasks(loadTasks3().map((t) => t.id));
    writeFileSync(SPLIT_FILE, JSON.stringify(split, null, 2) + '\n');
    console.log(`dev:  ${split.dev.join(', ')}\ntest: ${split.test.join(', ')}`);
    return;
  }
  const tasks = loadTasks3(args.length ? args : undefined);
  let failed = 0;
  for (const t of tasks) {
    let r: { ok: boolean; lines: string[] };
    try {
      r = validateTask(t);
    } catch (e) {
      r = { ok: false, lines: [`FAIL could not validate: ${(e as Error).message}`] };
    }
    if (!r.ok) failed++;
    console.log(`${t.id} (${t.kind}, ${t.visible.length - 1}+core visible / ${t.behaviors.length - t.visible.length} hidden)\n  ${r.lines.join('\n  ')}`);
  }
  if (!args.length && existsSync(SPLIT_FILE)) {
    const saved = readFileSync(SPLIT_FILE, 'utf8');
    const expected = JSON.stringify(splitTasks(tasks.map((t) => t.id)), null, 2) + '\n';
    if (saved !== expected) failed++;
    console.log(`split.json ${saved === expected ? 'matches' : 'DOES NOT match'} the seeded split of the current tasks`);
  }
  console.log(failed ? `\n${failed} check(s) failed` : `\nall ${tasks.length} tasks passed`);
  process.exitCode = failed ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) main();
