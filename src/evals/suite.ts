/**
 * Eval suites and tasks, plus a loader for Harbor-like task directories.
 *
 * Vocabulary follows Anthropic's "Demystifying evals" (research/08 §6): a task is the
 * input plus success criteria (graders); a trial is one attempt; a suite is a set of
 * tasks. Keep separate capability / regression / frozen-holdout suites and tag tasks
 * (family, difficulty, canary) so results can be sliced and clustered.
 *
 * Environments per task (`env`): 'memory' (default; MemoryEnvironment seeded with
 * `files`), 'local-temp' (fresh temp dir + LocalEnvironment, deleted after grading), or
 * a factory. Every trial gets a fresh environment — leftover state causes correlated
 * failures (research/08 §6 step 2).
 *
 * Harbor-like directory layout accepted by `loadTaskDir` (research/03 §3.2; subset):
 *
 *   <task>/instruction.md     required — the prompt
 *   <task>/task.toml          optional — [task] name; [agent] timeout_sec → timeoutMs;
 *                             [verifier] timeout_sec → grader timeout;
 *                             [metadata] tags = [...], category, difficulty
 *   <task>/files/**           optional — copied into the workspace (harness-forge extension;
 *                             Harbor builds the workspace from environment/Dockerfile,
 *                             which is recorded in metadata but not built)
 *   <task>/tests/test.sh      optional — becomes a `harborTestGrader`: tests/ is written into
 *                             `.harness-eval/tests/` only at grading time (hidden from the
 *                             agent), run with bash; env LOGS_DIR, VERIFIER_DIR, TESTS_DIR,
 *                             WORKSPACE are set. Reward = $VERIFIER_DIR/reward.txt (scalar) or
 *                             reward.json ({reward} or mean of numeric values); pass when
 *                             reward ≥ 1 (configurable). Without a reward file, exit 0 passes.
 *                             Absolute Harbor paths (/logs, /tests, /app) are NOT remapped.
 *   <task>/solution/solve.sh  optional — reference solution kept in metadata.solution; the whole
 *                             solution/ directory (helper files solve.sh copies from
 *                             "$(dirname "$0")") in metadata.solutionFiles. `checkSuite` runs it.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Environment } from '../core/types.ts';
import type { Grader } from './graders.ts';

export type EnvSpec = 'memory' | 'local-temp' | ((task: EvalTask, trial: number) => Environment | Promise<Environment>);

export interface EvalTask {
  id: string;
  prompt: string;
  /** Workspace files (relative path → content) seeded before the run. */
  files?: Record<string, string>;
  /** Extra preparation after files are written (install fixtures, init git, …). */
  setup?(env: Environment): void | Promise<void>;
  graders: Grader[];
  tags?: string[];
  /** Wall-clock limit for the agent run. Default: runner's timeoutMs (10 min). */
  timeoutMs?: number;
  env?: EnvSpec;
  metadata?: Record<string, unknown>;
}

export interface EvalSuite {
  name: string;
  version?: string;
  description?: string;
  tasks: EvalTask[];
}

export function defineSuite(name: string, tasks: EvalTask[], extra: Omit<EvalSuite, 'name' | 'tasks'> = {}): EvalSuite {
  const seen = new Set<string>();
  for (const t of tasks) {
    if (seen.has(t.id)) throw new Error(`duplicate task id in suite ${name}: ${t.id}`);
    seen.add(t.id);
  }
  return { name, tasks, ...extra };
}

/** Subset a suite by tags (any match), ids, or a predicate. */
export function filterSuite(suite: EvalSuite, by: { tags?: string[]; ids?: string[]; predicate?: (t: EvalTask) => boolean }, name?: string): EvalSuite {
  const tasks = suite.tasks.filter(
    (t) => (!by.tags || (t.tags ?? []).some((x) => by.tags!.includes(x))) && (!by.ids || by.ids.includes(t.id)) && (!by.predicate || by.predicate(t)),
  );
  return { ...suite, name: name ?? suite.name, tasks };
}

// ---------------------------------------------------------------------------
// Harbor-like task directories
// ---------------------------------------------------------------------------

export interface HarborTestGraderOptions {
  name?: string;
  /** tests/ contents: path relative to tests/ → content. Must include test.sh. */
  tests: Record<string, string>;
  /** Where tests are materialized in the workspace at grading time. Default `.harness-eval/tests`. */
  testsDir?: string;
  /** Logs dir inside the workspace. Default `.harness-eval/logs`. */
  logsDir?: string;
  timeoutMs?: number;
  /** Reward needed to pass. Default 1. */
  passThreshold?: number;
}

export function harborTestGrader(opts: HarborTestGraderOptions): Grader {
  const name = opts.name ?? 'tests/test.sh';
  const testsDir = opts.testsDir ?? '.harness-eval/tests';
  const logsDir = opts.logsDir ?? '.harness-eval/logs';
  return {
    name,
    cost: 'expensive',
    kind: 'outcome',
    async verify({ env, signal }) {
      const t = Date.now();
      // The agent had write access to the workspace: drop anything it planted (reward files, conftest.py, …).
      for (const dir of [testsDir, logsDir]) {
        if (env.deleteFile) await env.deleteFile(dir);
        else await env.exec(`rm -rf -- ${JSON.stringify(dir)}`, { timeoutMs: 60_000, signal });
      }
      for (const [rel, content] of Object.entries(opts.tests)) await env.writeFile(`${testsDir}/${rel}`, content);
      await env.writeFile(`${logsDir}/verifier/.keep`, '');
      const vars = { LOGS_DIR: env.resolve(logsDir), VERIFIER_DIR: env.resolve(`${logsDir}/verifier`), TESTS_DIR: env.resolve(testsDir), WORKSPACE: env.cwd };
      const r = await env.exec(`bash ${JSON.stringify(`${testsDir}/test.sh`)}`, { env: vars, timeoutMs: opts.timeoutMs ?? 600_000, signal });
      let reward: number | undefined;
      let metrics: Record<string, unknown> | undefined;
      const txt = `${logsDir}/verifier/reward.txt`;
      const json = `${logsDir}/verifier/reward.json`;
      if (await env.exists(txt)) {
        const v = Number.parseFloat((await env.readFile(txt)).trim());
        if (Number.isFinite(v)) reward = v;
      } else if (await env.exists(json)) {
        try {
          metrics = JSON.parse(await env.readFile(json)) as Record<string, unknown>;
          const nums = Object.values(metrics).filter((x): x is number => typeof x === 'number');
          reward = typeof metrics.reward === 'number' ? metrics.reward : nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : undefined;
        } catch {
          /* unparseable reward.json → fall back to exit code */
        }
      }
      const pass = reward !== undefined ? reward >= (opts.passThreshold ?? 1) : r.exitCode === 0 && !r.timedOut;
      const tail = `${r.stdout}\n${r.stderr}`.trim().slice(-4000);
      return {
        name,
        pass,
        score: reward !== undefined ? Math.max(0, Math.min(1, reward)) : pass ? 1 : 0,
        feedback: pass ? `tests passed${reward !== undefined ? ` (reward ${reward})` : ''}` : `tests failed (exit ${r.exitCode}${r.timedOut ? ', timed out' : ''}${reward !== undefined ? `, reward ${reward}` : ''})\n${tail}`,
        details: { exitCode: r.exitCode, reward, metrics },
        durationMs: Date.now() - t,
      };
    },
  };
}

/** Minimal TOML subset: [section.sub], key = "str" | 'str' | number | bool | [flat array]. */
export function parseSimpleToml(text: string): Record<string, any> {
  const root: Record<string, any> = {};
  let cur = root;
  let pending = '';
  for (const raw of text.split('\n')) {
    // Multi-line arrays: accumulate lines until the brackets balance.
    const line = `${pending}${pending ? ' ' : ''}${stripComment(raw).trim()}`.trim();
    if (!line) continue;
    if (/^[A-Za-z0-9_\-."]+\s*=\s*\[/.test(line) && bracketDepth(line) > 0) {
      pending = line;
      continue;
    }
    pending = '';
    const sec = line.match(/^\[\s*([^\]]+?)\s*\]$/);
    if (sec) {
      cur = root;
      for (const part of sec[1].split('.').map((p) => p.trim().replace(/^"|"$/g, ''))) cur = cur[part] ??= {};
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_\-."]+)\s*=\s*(.+)$/);
    if (kv) cur[kv[1].replace(/^"|"$/g, '')] = parseTomlValue(kv[2].trim());
  }
  return root;
}

function bracketDepth(line: string): number {
  let depth = 0;
  let quote: string | null = null;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '[') depth++;
    else if (ch === ']') depth--;
  }
  return depth;
}

function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && line[i - 1] !== '\\') quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function parseTomlValue(v: string): unknown {
  if (/^".*"$/.test(v)) {
    try {
      return JSON.parse(v);
    } catch {
      return v.slice(1, -1);
    }
  }
  if (/^'.*'$/.test(v)) return v.slice(1, -1);
  if (v === 'true' || v === 'false') return v === 'true';
  if (/^[+-]?\d[\d_]*(\.\d+)?([eE][+-]?\d+)?$/.test(v)) return Number(v.replace(/_/g, ''));
  if (v.startsWith('[') && v.endsWith(']')) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner).map((x) => parseTomlValue(x.trim()));
  }
  return v;
}

function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === ',') {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  const last = s.slice(start);
  if (last.trim()) out.push(last);
  return out;
}

async function readTree(dir: string, base = dir): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) Object.assign(out, await readTree(abs, base));
    else if (e.isFile()) out[path.relative(base, abs).split(path.sep).join('/')] = await readFile(abs, 'utf8');
  }
  return out;
}

async function isFile(p: string): Promise<boolean> {
  return stat(p).then((s) => s.isFile()).catch(() => false);
}

export interface LoadTaskDirOptions {
  /** Environment for the task. Default 'local-temp' (test.sh needs a real shell). */
  env?: EnvSpec;
  /** Extra graders appended after the tests grader. */
  graders?: Grader[];
  passThreshold?: number;
}

/** Load one Harbor-like task directory (see file header for the layout). */
export async function loadTaskDir(dir: string, opts: LoadTaskDirOptions = {}): Promise<EvalTask> {
  const instruction = path.join(dir, 'instruction.md');
  if (!(await isFile(instruction))) throw new Error(`not a task directory (missing instruction.md): ${dir}`);
  const prompt = (await readFile(instruction, 'utf8')).trim();
  const tomlPath = path.join(dir, 'task.toml');
  const toml = (await isFile(tomlPath)) ? parseSimpleToml(await readFile(tomlPath, 'utf8')) : {};
  const files = await readTree(path.join(dir, 'files'));
  const tests = await readTree(path.join(dir, 'tests'));
  const graders: Grader[] = [];
  const verifierTimeout = typeof toml.verifier?.timeout_sec === 'number' ? toml.verifier.timeout_sec * 1000 : undefined;
  if (tests['test.sh'] !== undefined) graders.push(harborTestGrader({ tests, timeoutMs: verifierTimeout, passThreshold: opts.passThreshold }));
  graders.push(...(opts.graders ?? []));
  if (!graders.length) throw new Error(`task ${dir} has no tests/test.sh and no graders were provided`);
  const solutionPath = path.join(dir, 'solution', 'solve.sh');
  const solution = (await isFile(solutionPath)) ? await readFile(solutionPath, 'utf8') : undefined;
  const solutionFiles = solution !== undefined ? await readTree(path.join(dir, 'solution')) : undefined;
  const tagsRaw = toml.metadata?.tags ?? toml.task?.tags;
  const tags = Array.isArray(tagsRaw) ? tagsRaw.map(String) : undefined;
  const dockerfile = path.join(dir, 'environment', 'Dockerfile');
  return {
    id: String(toml.task?.name ?? path.basename(path.resolve(dir))),
    prompt,
    files,
    graders,
    tags,
    timeoutMs: typeof toml.agent?.timeout_sec === 'number' ? toml.agent.timeout_sec * 1000 : undefined,
    env: opts.env ?? 'local-temp',
    metadata: {
      source: path.resolve(dir),
      ...(toml.metadata ? { harbor: toml.metadata } : {}),
      ...(solution !== undefined ? { solution, solutionFiles } : {}),
      ...((await isFile(dockerfile)) ? { dockerfile } : {}),
    },
  };
}

/** Load every immediate subdirectory containing instruction.md as a task. */
export async function loadSuiteDir(dir: string, opts: LoadTaskDirOptions & { name?: string } = {}): Promise<EvalSuite> {
  const entries = await readdir(dir, { withFileTypes: true });
  const tasks: EvalTask[] = [];
  // Symlinked task directories count too; the instruction.md check below follows the link.
  for (const e of entries.filter((x) => x.isDirectory() || x.isSymbolicLink()).sort((a, b) => a.name.localeCompare(b.name))) {
    const sub = path.join(dir, e.name);
    if (await isFile(path.join(sub, 'instruction.md'))) tasks.push(await loadTaskDir(sub, opts));
  }
  return defineSuite(opts.name ?? path.basename(path.resolve(dir)), tasks);
}
