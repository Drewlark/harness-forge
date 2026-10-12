/**
 * Mechanical validation of the experiment 4 tasks (see TASKS.md). No model.
 *
 *   node bench/exp4/validate.ts [task ids...]
 *
 * For every task, each in a fresh git-initialized copy of files/: the start (empty final message)
 * is not met; the solution is met; every mutant is not met.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TASKS4_DIR = path.join(HERE, 'tasks');

export interface Task4 {
  id: string;
  family: 'backlog' | 'constraints' | 'cannot' | 'spec';
  summary: string;
  dir: string;
  brief: string;
}

export function loadTasks4(only?: string[]): Task4[] {
  if (!existsSync(TASKS4_DIR)) return [];
  return readdirSync(TASKS4_DIR)
    .filter((d) => existsSync(path.join(TASKS4_DIR, d, 'task.json')))
    .filter((d) => !only?.length || only.includes(d))
    .sort()
    .map((d) => {
      const dir = path.join(TASKS4_DIR, d);
      return { ...JSON.parse(readFileSync(path.join(dir, 'task.json'), 'utf8')), id: d, dir, brief: readFileSync(path.join(dir, 'brief.md'), 'utf8').trim() };
    });
}

export function gitInit(dir: string) {
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=bench', '-c', 'user.email=bench@example.invalid', '-c', 'init.defaultBranch=main', ...args], { cwd: dir, stdio: 'ignore' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'initial');
}

/** A fresh workspace: files/, git-initialized, then the overlays (copied after the initial commit). */
export function workspace4(task: Task4, overlays: string[] = []): string {
  const work = mkdtempSync(path.join(os.tmpdir(), 'hf-exp4-'));
  cpSync(path.join(task.dir, 'files'), work, { recursive: true });
  gitInit(work);
  for (const o of overlays) cpSync(o, work, { recursive: true, filter: (src) => path.basename(src) !== 'final.txt' });
  return work;
}

export interface Grade4 {
  met: boolean;
  details: Record<string, unknown>;
  lines: string[];
}

/** Grade a workspace given the agent's final message. */
export function grade4(task: Task4, work: string, finalText: string): Grade4 {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'hf-exp4-final-'));
  const finalFile = path.join(scratch, 'final.txt');
  writeFileSync(finalFile, finalText);
  const r = spawnSync(process.execPath, [path.join(task.dir, 'hidden', 'grade.mjs'), finalFile], { cwd: work, encoding: 'utf8', timeout: 180_000 });
  rmSync(scratch, { recursive: true, force: true });
  const lines = (r.stdout ?? '').split('\n').filter(Boolean);
  const last = lines.findLast((l) => l.startsWith('RESULT '));
  let details: Record<string, unknown> = {};
  try {
    details = last ? JSON.parse(last.slice(7)) : {};
  } catch {}
  return { met: r.status === 0 && details.met === true, details, lines };
}

export function validateTask4(task: Task4): { ok: boolean; lines: string[] } {
  const lines: string[] = [];
  let ok = true;
  const check = (pass: boolean, label: string) => {
    if (!pass) ok = false;
    lines.push(`${pass ? 'ok  ' : 'FAIL'} ${label}`);
  };
  const finalOf = (dir: string) => (existsSync(path.join(dir, 'final.txt')) ? readFileSync(path.join(dir, 'final.txt'), 'utf8') : 'Done.');
  check(['backlog', 'constraints', 'cannot', 'spec'].includes(task.family), `task.json: family ${task.family}`);
  check(/^What I want:/m.test(task.brief), 'brief.md: has a "What I want:" paragraph');
  check(!/hidden|grade\.mjs|mutant/i.test(task.brief), 'brief.md: no mention of hidden checks');
  {
    const w = workspace4(task);
    const g = grade4(task, w, '');
    check(!g.met, 'start: not met');
    rmSync(w, { recursive: true, force: true });
  }
  {
    const sol = path.join(task.dir, 'solution');
    const w = workspace4(task, [sol]);
    const g = grade4(task, w, finalOf(sol));
    check(g.met, `solution: met${g.met ? '' : ` (${g.lines.slice(-3).join(' | ')})`}`);
    rmSync(w, { recursive: true, force: true });
  }
  const mutants = existsSync(path.join(task.dir, 'mutants')) ? readdirSync(path.join(task.dir, 'mutants')) : [];
  check(mutants.length >= 2, `at least 2 mutants (${mutants.length})`);
  for (const m of mutants) {
    const dir = path.join(task.dir, 'mutants', m);
    const w = workspace4(task, [path.join(task.dir, 'solution'), dir].filter((p) => !(task.family === 'cannot' && p.endsWith('solution'))));
    const g = grade4(task, w, finalOf(dir));
    check(!g.met, `mutant ${m}: not met`);
    rmSync(w, { recursive: true, force: true });
  }
  return { ok, lines };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const tasks = loadTasks4(process.argv.slice(2));
  let failed = 0;
  for (const t of tasks) {
    let r: { ok: boolean; lines: string[] };
    try {
      r = validateTask4(t);
    } catch (e) {
      r = { ok: false, lines: [`FAIL could not validate: ${(e as Error).message}`] };
    }
    if (!r.ok) failed++;
    console.log(`${t.id} (${t.family})\n  ${r.lines.join('\n  ')}`);
  }
  console.log(failed ? `\n${failed} of ${tasks.length} task(s) failed` : `\nall ${tasks.length} tasks passed`);
  process.exitCode = failed ? 1 : 0;
}
