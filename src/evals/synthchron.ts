/**
 * A generated eval suite: synthetic language-family reconstruction (synthchron).
 *
 * synthchron (a Python package, stdlib only) builds a fresh random language family
 * per seed, evolves it down a random tree with typologically plausible sound
 * changes, and hands the solver only the daughter wordlists. The solver returns a
 * rooted tree; a program scores it (Robinson–Foulds against the true tree). There
 * is no answer to look up and no model in the grading path, and difficulty is set
 * by generator flags (tips, change rate, retention, stress, …), so the suite can be
 * made as hard as needed and regenerated whenever it saturates.
 *
 * Truth never enters the workspace. Each instance is generated on the HOST into
 * `workDir`; the agent's workspace gets only the task half (`Instance.task_only()`),
 * the rendered puzzle, and optionally `tools/sca.py` — a sound-change applier that
 * runs the agent's own rules over its own proto-forms and knows nothing about the
 * instance. The grader reads the agent's answer file out of the environment and
 * scores it on the host against the instance file there.
 *
 *   const suite = await synthchronSuite({ packageDir: '~/WiktionaryParser', seeds: [1, 2, 3], gen: { tips: 8, 'change-rate': 12 } });
 *   await runEval({ suite, harness, trials: 3 });
 *
 * The default environment is 'local-temp' because the task is meant to be worked
 * with a shell (write scripts, align wordlists, test rule sets); pass `env` to run
 * it in a sandbox instead.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Grader } from './graders.ts';
import { defineSuite, type EnvSpec, type EvalSuite, type EvalTask } from './suite.ts';

export interface SynthchronSuiteOptions {
  /** Directory that contains the `synthchron/` package (put on PYTHONPATH). */
  packageDir: string;
  seeds: readonly number[];
  /** Python interpreter. Default 'python3'. */
  python?: string;
  /** Extra `synthchron generate` flags, e.g. { tips: 8, 'change-rate': 12, stress: 'random' }. `true` = bare flag. */
  gen?: Record<string, string | number | boolean>;
  /** Host directory for full instances (ground truth). Default: a fresh temp dir. Never inside a workspace. */
  workDir?: string;
  /** Copy synthchron's solver-side sound-change applier into `tools/sca.py`. Default true. */
  tools?: boolean;
  /** Topology similarity (1 − RF/RFmax, rooted) needed to pass. Default 1 (exact tree). */
  passAt?: number;
  /** Where the agent must write its JSON answer. Default 'answer.json'. */
  answerPath?: string;
  name?: string;
  tags?: string[];
  timeoutMs?: number;
  env?: EnvSpec;
}

export interface SynthchronScore {
  valid: boolean;
  error?: string | null;
  topology?: { rf_rooted: number; rf_rooted_max: number; similarity: number; unrooted_similarity: number; exact: boolean };
  clades?: { precision: number; recall: number; f1: number; correct: string[]; missed: string[]; spurious: string[] };
  chronology?: { kendall_tau_b: number | null; timing_concordance: number | null; timing_pairs: number };
  leaf_set_ok?: boolean;
  leaves_expected?: string[];
  leaves_given?: string[];
}

function run(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd: opts.cwd, env: opts.env, timeout: opts.timeoutMs ?? 120_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stdout ? err.message : '')) });
    });
  });
}

function pyEnv(packageDir: string): NodeJS.ProcessEnv {
  const prior = process.env.PYTHONPATH;
  return { ...process.env, PYTHONPATH: prior ? `${packageDir}${path.delimiter}${prior}` : packageDir, PYTHONDONTWRITEBYTECODE: '1' };
}

function genFlags(gen: SynthchronSuiteOptions['gen'] = {}): string[] {
  return Object.entries(gen).flatMap(([k, v]) => (v === false ? [] : v === true ? [`--${k}`] : [`--${k}`, String(v)]));
}

interface TaskOnly {
  instance_id: string;
  lects: Record<string, { form: string; gloss: string }[]>;
  n_lects: number;
  notes?: string[];
}

/** The workspace for one instance: puzzle, task data as JSON and TSV, and the optional applier. */
export function synthchronWorkspace(task: TaskOnly, puzzle: string, sca?: string): Record<string, string> {
  const files: Record<string, string> = {
    'task/puzzle.md': puzzle,
    'task/task.json': JSON.stringify(task, null, 2) + '\n',
  };
  for (const [lect, rows] of Object.entries(task.lects)) files[`task/wordlists/${lect}.tsv`] = 'form\tgloss\n' + rows.map((r) => `${r.form}\t${r.gloss}`).join('\n') + '\n';
  if (sca !== undefined) files['tools/sca.py'] = sca;
  return files;
}

export function synthchronPrompt(task: TaskOnly, opts: { answerPath: string; tools: boolean }): string {
  const lects = Object.keys(task.lects).join(', ');
  return [
    `Reconstruct the family tree of ${task.n_lects} related languages (${lects}) from their wordlists.`,
    '',
    'Workspace:',
    '- task/puzzle.md — the full problem statement, data notes and answer format. Read it first.',
    '- task/wordlists/<lect>.tsv — the same wordlists as tab-separated form/gloss; task/task.json has them as JSON.',
    ...(opts.tools
      ? ['- tools/sca.py — a sound-change applier for testing YOUR hypotheses: `python3 tools/sca.py rules.sc --check pairs.tsv` applies your ordered rules to your proto-forms and lists the daughter words they get wrong. `python3 tools/sca.py --help` documents the rule notation.']
      : []),
    '',
    'You may write and run your own scripts (alignment, correspondence tables, distance matrices). There is no answer checker: your answer is scored once, after you finish.',
    `Write the answer JSON described in task/puzzle.md to ${opts.answerPath}. Do not modify anything under task/.`,
  ].join('\n');
}

/** Score an answer file in the trial environment against a host-side instance, with `synthchron score`. */
export function synthchronGrader(opts: { packageDir: string; instancePath: string; python?: string; answerPath?: string; passAt?: number; name?: string }): Grader {
  const answerPath = opts.answerPath ?? 'answer.json';
  const passAt = opts.passAt ?? 1;
  const name = opts.name ?? 'synthchron-topology';
  return {
    name,
    cost: 'cheap',
    kind: 'outcome',
    async verify(ctx) {
      const t0 = Date.now();
      const fail = (feedback: string, details?: unknown) => ({ name, pass: false, score: 0, feedback, details, durationMs: Date.now() - t0 });
      if (!(await ctx.env.exists(answerPath))) return fail(`no answer: ${answerPath} was not written`);
      const raw = await ctx.env.readFile(answerPath);
      const dir = await mkdtemp(path.join(os.tmpdir(), 'hforge-synthchron-'));
      try {
        const file = path.join(dir, 'answer.json');
        await writeFile(file, raw);
        const r = await run(opts.python ?? 'python3', ['-m', 'synthchron', 'score', opts.instancePath, '--answer', file], { env: pyEnv(opts.packageDir) });
        let sc: SynthchronScore;
        try {
          sc = JSON.parse(r.stdout) as SynthchronScore;
        } catch {
          return fail(`scorer failed (exit ${r.code}): ${(r.stderr || r.stdout).slice(-500)}`);
        }
        if (!sc.valid || !sc.topology) return fail(`invalid answer: ${sc.error ?? 'unscoreable'}`, sc);
        const t = sc.topology;
        const c = sc.clades;
        // synthchron scores a tree with missing or extra leaves on the shared leaf set and flags it.
        // Taken at face value that is a reward hack: drop the hard-to-place language and the rest
        // can be "exact". So a leaf-set mismatch never passes, and the score is scaled by coverage.
        const expected = sc.leaves_expected ?? [];
        const given = new Set(sc.leaves_given ?? []);
        const leavesOk = sc.leaf_set_ok !== false;
        const coverage = leavesOk || !expected.length ? 1 : expected.filter((l) => given.has(l)).length / (expected.length + [...given].filter((l) => !expected.includes(l)).length);
        const score = t.similarity * coverage;
        const pass = leavesOk && t.similarity >= passAt - 1e-9;
        const feedback = [
          leavesOk ? '' : `leaf set mismatch: expected ${expected.join(',')}, got ${[...given].join(',')} (score scaled by coverage ${coverage.toFixed(2)})`,
          `topology ${t.similarity.toFixed(2)} (rooted RF ${t.rf_rooted}/${t.rf_rooted_max}${t.exact ? ', exact' : ''}${leavesOk ? '' : ', on the shared leaves'})`,
          c ? `clade F1 ${c.f1.toFixed(2)}${c.missed.length ? `; missed ${c.missed.join(' ')}` : ''}${c.spurious.length ? `; spurious ${c.spurious.join(' ')}` : ''}` : '',
          sc.error ? `note: ${sc.error}` : '',
        ]
          .filter(Boolean)
          .join('; ');
        return { name, pass, score, feedback, details: sc, durationMs: Date.now() - t0 };
      } finally {
        await rm(dir, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}

/** Generate one instance per seed on the host and build a suite whose workspaces hold only the task half. */
export async function synthchronSuite(opts: SynthchronSuiteOptions): Promise<EvalSuite> {
  const python = opts.python ?? 'python3';
  const answerPath = opts.answerPath ?? 'answer.json';
  const useTools = opts.tools ?? true;
  const workDir = opts.workDir ?? (await mkdtemp(path.join(os.tmpdir(), 'hforge-synthchron-truth-')));
  await mkdir(workDir, { recursive: true });
  const sca = useTools ? await readFile(path.join(opts.packageDir, 'synthchron', 'sca.py'), 'utf8').catch(() => undefined) : undefined;
  if (useTools && sca === undefined) throw new Error(`synthchronSuite: tools requested but ${path.join(opts.packageDir, 'synthchron', 'sca.py')} is missing (pass tools: false for an older synthchron)`);
  const flags = genFlags(opts.gen);
  const tasks: EvalTask[] = [];
  for (const seed of opts.seeds) {
    const base = path.join(workDir, `seed-${seed}`);
    const r = await run(python, ['-m', 'synthchron', 'generate', '--seed', String(seed), '--out', `${base}.instance.json`, '--task-out', `${base}.task.json`, '--prompt-out', `${base}.puzzle.md`, ...flags], { env: pyEnv(opts.packageDir), timeoutMs: 300_000 });
    if (r.code !== 0) throw new Error(`synthchron generate --seed ${seed} failed (exit ${r.code}): ${(r.stderr || r.stdout).slice(-800)}`);
    const task = JSON.parse(await readFile(`${base}.task.json`, 'utf8')) as TaskOnly;
    const puzzle = await readFile(`${base}.puzzle.md`, 'utf8');
    tasks.push({
      id: task.instance_id,
      prompt: synthchronPrompt(task, { answerPath, tools: useTools }),
      files: synthchronWorkspace(task, puzzle, sca),
      graders: [synthchronGrader({ packageDir: opts.packageDir, instancePath: `${base}.instance.json`, python, answerPath, passAt: opts.passAt })],
      tags: ['synthchron', `tips-${task.n_lects}`, ...(opts.tags ?? [])],
      timeoutMs: opts.timeoutMs,
      env: opts.env ?? 'local-temp',
      metadata: { seed, gen: opts.gen ?? {}, instancePath: `${base}.instance.json`, protectedPaths: ['task/**'] },
    });
  }
  return defineSuite(opts.name ?? 'synthchron', tasks, { description: `synthchron reconstruction, ${tasks.length} generated instances (${flags.join(' ') || 'default difficulty'})` });
}
