/**
 * checkSuite — validate a suite's graders before trusting any score from it.
 *
 * A task is only informative if its graders separate failure from success. Two cheap
 * agents check that without a model (the Terminal-Bench/Harbor "oracle" and "nop" agents,
 * research/08 §6 step 1):
 *  - no-op: changes nothing. Every task must FAIL; a pass means the graders accept the
 *    starting workspace (weak tests, or the task is already solved).
 *  - oracle: runs the task's reference solution (Harbor `solution/solve.sh`, kept in
 *    metadata.solution). Every task must PASS; a fail means the task or its graders are
 *    broken, and model failures on it measure nothing.
 * Tasks without a reference solution are reported as unverified.
 */
import { mdTable } from '../telemetry/util.ts';
import { ScriptedProvider } from '../providers/scripted.ts';
import { bashTool } from '../tools/shell.ts';
import { runEval, type HarnessFactory, type TrialResult } from './runner.ts';
import type { EvalSuite, EvalTask } from './suite.ts';

export interface SuiteCheckRow {
  taskId: string;
  /** Did the no-op agent pass? (should be false) */
  noopPass: boolean;
  /** Did the reference solution pass? undefined when the task has none. */
  oraclePass?: boolean;
  problems: string[];
  /** First failing grader's detail for the oracle run, to debug broken tasks. */
  oracleDetail?: string;
}

export interface SuiteCheckReport {
  suite: string;
  ok: boolean;
  rows: SuiteCheckRow[];
  markdown: string;
}

export interface CheckSuiteOptions {
  concurrency?: number;
  /** Per-run wall clock for the reference solution. Default 5 minutes. */
  timeoutMs?: number;
  /** Treat tasks without a reference solution as problems. Default false (reported, not failed). */
  requireSolution?: boolean;
}

const solutionOf = (task: EvalTask): string | undefined => {
  const s = task.metadata?.solution;
  return typeof s === 'string' && s.trim() ? s : undefined;
};

const noop: HarnessFactory = (_task, env) => ({ provider: new ScriptedProvider([{ text: 'No changes made.' }]), model: 'noop', env, tools: [] });

const SOLUTION_DIR = '.harness-eval/solution';

/** Harbor runs solve.sh from the workspace with the solution directory beside it; helper files are reached via $(dirname "$0"). */
const oracle =
  (timeoutMs: number): HarnessFactory =>
  async (task, env) => {
    const files = (task.metadata?.solutionFiles as Record<string, string> | undefined) ?? { 'solve.sh': solutionOf(task)! };
    for (const [p, content] of Object.entries(files)) await env.writeFile(`${SOLUTION_DIR}/${p}`, content);
    // Remove the solution before grading so graders see only what solve.sh produced.
    const command = `bash ${SOLUTION_DIR}/solve.sh; rc=$?; rm -rf ${SOLUTION_DIR}; exit $rc`;
    return {
      provider: new ScriptedProvider([
        { toolCalls: [{ name: 'bash', input: { command, timeout_ms: timeoutMs } }] },
        { text: 'Applied the reference solution.' },
      ]),
      model: 'oracle',
      env,
      tools: [bashTool({ defaultTimeoutMs: timeoutMs, maxTimeoutMs: timeoutMs })],
    };
  };

const detail = (t: TrialResult | undefined): string | undefined => {
  const g = t?.graders.find((x) => !x.pass);
  const text = g ? `${g.name}: ${g.feedback}` : t?.error;
  return text ? text.replace(/\s+/g, ' ').slice(0, 300) : undefined;
};

export async function checkSuite(suite: EvalSuite, opts: CheckSuiteOptions = {}): Promise<SuiteCheckReport> {
  const timeoutMs = opts.timeoutMs ?? 300_000;
  const common = { trials: 1, concurrency: opts.concurrency ?? 4, timeoutMs, keepEvents: false };
  const withSolution = suite.tasks.filter((t) => solutionOf(t));
  const [noopRun, oracleRun] = await Promise.all([
    runEval({ ...common, suite, harness: noop, harnessName: 'noop' }),
    withSolution.length
      ? runEval({ ...common, suite: { ...suite, tasks: withSolution }, harness: oracle(timeoutMs), harnessName: 'oracle' })
      : Promise.resolve(undefined),
  ]);
  const rows: SuiteCheckRow[] = suite.tasks.map((task) => {
    const n = noopRun.trials.find((t) => t.taskId === task.id);
    const o = oracleRun?.trials.find((t) => t.taskId === task.id);
    const problems: string[] = [];
    if (n?.infraError || o?.infraError) problems.push(`infra error: ${n?.infraError ? n.reason : o?.reason}`);
    if (n?.pass) problems.push('passes with no agent work: the graders accept the starting workspace');
    if (o && !o.pass) problems.push('reference solution fails: the task or its graders are broken');
    if (!o && opts.requireSolution) problems.push('no reference solution: graders unverified');
    return { taskId: task.id, noopPass: !!n?.pass, oraclePass: o ? o.pass : undefined, problems, ...(o && !o.pass ? { oracleDetail: detail(o) } : {}) };
  });
  const report: SuiteCheckReport = { suite: suite.name, ok: rows.every((r) => !r.problems.length), rows, markdown: '' };
  report.markdown = renderSuiteCheck(report);
  return report;
}

export function renderSuiteCheck(report: SuiteCheckReport): string {
  const mark = (x: boolean | undefined, want: boolean) =>
    x === undefined ? '— (no solution)' : x === want ? `${x ? 'pass' : 'fail'} ✓` : `${x ? 'pass' : 'fail'} ✗`;
  const bad = report.rows.filter((r) => r.problems.length);
  const unverified = report.rows.filter((r) => r.oraclePass === undefined).length;
  return [
    `# Suite check: ${report.suite}`,
    '',
    `${report.rows.length} tasks · ${bad.length ? `**${bad.length} with problems**` : 'no problems found'}${unverified ? ` · ${unverified} without a reference solution` : ''}`,
    '',
    mdTable(
      ['Task', 'No-op agent (want fail)', 'Reference solution (want pass)', 'Problems'],
      report.rows.map((r) => [
        r.taskId,
        mark(r.noopPass, false),
        mark(r.oraclePass, true),
        [...r.problems, ...(r.oracleDetail ? [r.oracleDetail] : [])].join('; ') || '—',
      ]),
    ),
    '',
  ].join('\n');
}
