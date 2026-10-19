/**
 * compareHarnesses — run several harness variants on the same suite and compare them
 * with paired statistics, a cost–accuracy Pareto flag, and a Markdown report.
 *
 * Why: "the harness matters as much as the model" — same-model harness swaps move
 * Terminal-Bench by 10–17 points and edit formats by up to 60 (research/08 §5.1), but
 * gaps under ~3 points are often noise (Anthropic infrastructure-noise study, §5.2).
 * So: same tasks, same trial count, per-task paired differences with bootstrap CI and
 * sign test (§6 step 4), cost per success and a Pareto frontier on (success, cost)
 * because HAL found <1/3 of configurations on the frontier (§6 step 5).
 *
 * `compareResults` is the pure part (already-run EvalResults → report) so stored
 * results can be re-compared without re-running. Deltas are candidate − baseline.
 */
import { fmtMs, fmtPct, fmtUsd, mdTable } from '../telemetry/util.ts';
import { runEval, type EvalResults, type HarnessFactory, type RunEvalOptions } from './runner.ts';
import { detectableEffect, holmAdjust, pairedComparison, taskRates, type Estimate, type PairedComparison } from './stats.ts';

export interface VariantRow {
  name: string;
  tasks: number;
  trials: number;
  pass1: Estimate;
  passAtK: Record<number, number>;
  passHatK: Record<number, number>;
  meanScore: Estimate;
  totalCostUsd: number;
  costPerSuccess: number;
  meanTurns: number;
  p50DurationMs: number;
  infraErrorRate: number;
  /** Trials that timed out or crashed, and how many of those the graders passed anyway. */
  unfinished: number;
  unfinishedPassed: number;
  pareto: boolean;
  vsBaseline?: PairedComparison;
  /** Holm-adjusted sign-test p when more than one variant is compared with the baseline. */
  adjustedSignTestP?: number;
  /**
   * Bootstrap CI excludes 0 and the (Holm-adjusted, when several variants) sign-test p < 0.05.
   * Differs from vsBaseline.significant only through the multiplicity adjustment.
   */
  significant?: boolean;
}

export interface ComparisonReport {
  suite: string;
  baseline: string;
  metric: 'pass' | 'score';
  variants: Record<string, EvalResults>;
  rows: VariantRow[];
  markdown: string;
}

export interface CompareHarnessesOptions extends Omit<RunEvalOptions, 'harness' | 'harnessName'> {
  variants: Record<string, HarnessFactory>;
  /** Variant used as the reference for paired deltas. Default: the first variant. */
  baseline?: string;
  /** Compare per-task success rate ('pass', default) or mean score. */
  metric?: 'pass' | 'score';
  title?: string;
}

export async function compareHarnesses(opts: CompareHarnessesOptions): Promise<ComparisonReport> {
  const names = Object.keys(opts.variants);
  if (!names.length) throw new Error('compareHarnesses: no variants');
  const results: Record<string, EvalResults> = {};
  // Variants run one after another so they don't compete for rate limits / CPU (which would bias latency and infra errors).
  for (const name of names) {
    const { variants: _v, baseline: _b, metric: _m, title: _t, ...rest } = opts;
    results[name] = await runEval({ ...rest, harness: opts.variants[name], harnessName: name });
  }
  return compareResults(results, { baseline: opts.baseline, metric: opts.metric, title: opts.title, seed: opts.stats?.seed });
}

/**
 * Report labels for variants loaded from spec files. A spec keeps its own name unless
 * another spec shares it (e.g. two specs from the same blueprint), in which case the
 * file name without extension is used. Remaining clashes get `#2`, `#3`, ….
 */
export function variantLabels(entries: ReadonlyArray<{ ref: string; name: string }>): string[] {
  const shared = (n: string) => entries.filter((e) => e.name === n).length > 1;
  const used = new Set<string>();
  return entries.map(({ ref, name }) => {
    let label = shared(name) ? (ref.split(/[\\/]/).pop() ?? ref).replace(/\.(json|ts|mjs|js)$/, '') : name;
    for (let i = 2; used.has(label); i++) label = `${name}#${i}`;
    used.add(label);
    return label;
  });
}

/** Indices of points not dominated on (success ↑, cost ↓). */
export function paretoFrontier(points: ReadonlyArray<{ name: string; success: number; cost: number }>): Set<string> {
  const front = new Set<string>();
  for (const p of points) {
    const dominated = points.some((q) => q !== p && q.success >= p.success && q.cost <= p.cost && (q.success > p.success || q.cost < p.cost));
    if (!dominated) front.add(p.name);
  }
  return front;
}

export function compareResults(results: Record<string, EvalResults>, opts: { baseline?: string; metric?: 'pass' | 'score'; title?: string; seed?: number } = {}): ComparisonReport {
  const names = Object.keys(results);
  if (!names.length) throw new Error('compareResults: no results');
  const baseline = opts.baseline ?? names[0];
  if (!results[baseline]) throw new Error(`unknown baseline variant: ${baseline}`);
  const metric = opts.metric ?? 'pass';
  const baseRates = taskRates(results[baseline].trials, metric);
  const front = paretoFrontier(names.map((name) => ({ name, success: results[name].summary.pass1.estimate || 0, cost: results[name].summary.totalCostUsd })));
  const rows: VariantRow[] = names.map((name) => {
    const r = results[name];
    const s = r.summary;
    return {
      name,
      tasks: s.tasks,
      trials: s.trials,
      pass1: s.pass1,
      passAtK: s.passAtK,
      passHatK: s.passHatK,
      meanScore: s.meanScore,
      totalCostUsd: s.totalCostUsd,
      costPerSuccess: s.costPerSuccess,
      meanTurns: s.meanTurns,
      p50DurationMs: s.durationMs.p50,
      infraErrorRate: s.infraErrorRate,
      unfinished: s.unfinished,
      unfinishedPassed: s.unfinishedPassed,
      pareto: front.has(name),
      ...(name !== baseline ? { vsBaseline: pairedComparison(baseRates, taskRates(r.trials, metric), { seed: opts.seed }) } : {}),
    };
  });
  // Several candidates against one baseline: adjust for multiplicity so "one of five variants won" isn't a 1-in-4 fluke.
  const compared = rows.filter((r) => r.vsBaseline);
  if (compared.length > 1) holmAdjust(compared.map((r) => r.vsBaseline!.signTestP)).forEach((p, i) => (compared[i].adjustedSignTestP = p));
  for (const r of compared) {
    const c = r.vsBaseline!;
    r.significant = c.n > 0 && (c.bootstrapCI.lower > 0 || c.bootstrapCI.upper < 0) && (r.adjustedSignTestP ?? c.signTestP) < 0.05;
  }
  const report: ComparisonReport = { suite: results[baseline].suite, baseline, metric, variants: results, rows, markdown: '' };
  report.markdown = renderComparisonMarkdown(report, opts.title);
  return report;
}

const pct = (x: number) => (Number.isFinite(x) ? fmtPct(x, 1) : '—');
const signedPp = (x: number) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}pp` : '—');
const pval = (p: number) => (!Number.isFinite(p) ? '—' : p < 0.001 ? '<0.001' : p.toFixed(3));

export function renderComparisonMarkdown(report: ComparisonReport, title?: string): string {
  const out: string[] = [];
  const any = report.rows[0];
  const k = Math.max(0, ...report.rows.flatMap((r) => Object.keys(r.passHatK).map(Number)));
  out.push(`# ${title ?? `Harness comparison: ${report.suite}`}`, '');
  out.push(`Baseline \`${report.baseline}\` · metric: ${report.metric === 'pass' ? 'per-task success rate' : 'mean score'} · ${any.tasks} tasks · ${report.variants[any.name].trialsPerTask} trials per task`, '');
  out.push(
    mdTable(
      ['Variant', 'pass@1 (95% CI)', k > 1 ? `pass^${k}` : 'pass^k', 'Score', 'Cost', 'Cost/success', 'Turns', 'p50 time', 'Pareto', 'Δ vs baseline (95% CI)', 'Sign test p', 'W/L/T'],
      report.rows.map((r) => [
        `\`${r.name}\`${r.name === report.baseline ? ' (baseline)' : ''}`,
        `${pct(r.pass1.estimate)} (${pct(r.pass1.lower)}–${pct(r.pass1.upper)})`,
        k > 1 ? pct(r.passHatK[k]) : '—',
        pct(r.meanScore.estimate),
        fmtUsd(r.totalCostUsd),
        Number.isFinite(r.costPerSuccess) ? fmtUsd(r.costPerSuccess) : '∞',
        r.meanTurns.toFixed(1),
        fmtMs(r.p50DurationMs),
        r.pareto ? '★' : '',
        r.vsBaseline ? `${signedPp(r.vsBaseline.meanDiff)} (${signedPp(r.vsBaseline.bootstrapCI.lower)} to ${signedPp(r.vsBaseline.bootstrapCI.upper)})${r.significant ? ' *' : ''}` : '—',
        r.vsBaseline ? `${pval(r.vsBaseline.signTestP)}${r.adjustedSignTestP !== undefined ? ` (Holm ${pval(r.adjustedSignTestP)})` : ''}` : '—',
        r.vsBaseline ? `${r.vsBaseline.wins}/${r.vsBaseline.losses}/${r.vsBaseline.ties}` : '—',
      ]),
    ),
    '',
    '`*` = significant: paired bootstrap 95% CI excludes 0 and sign-test p < 0.05 (Holm-adjusted when several variants are compared with the baseline). ★ = on the success–cost Pareto frontier. Infra errors are excluded from success rates.',
    '',
  );
  const paired = report.rows.find((r) => r.vsBaseline)?.vsBaseline;
  if (paired && paired.n > 1) {
    out.push(
      `Power: with ${paired.n} paired tasks, a difference smaller than about ${(detectableEffect(paired.n) * 100).toFixed(0)}pp is unlikely to reach significance (80% power, α = 0.05, planning σ_d = 0.25; observed σ_d = ${paired.sdDiff.toFixed(2)}). A non-significant gap below that size is not evidence that the variants are equal.`,
      '',
    );
  }
  const infra = report.rows.filter((r) => r.infraErrorRate > 0);
  if (infra.length) out.push(`Infra error rates: ${infra.map((r) => `\`${r.name}\` ${pct(r.infraErrorRate)}`).join(', ')}`, '');
  const unfinished = report.rows.filter((r) => r.unfinished > 0);
  if (unfinished.length) {
    out.push(
      `Unfinished trials (timed out or crashed): ${unfinished.map((r) => `\`${r.name}\` ${r.unfinished}/${r.trials}${r.unfinishedPassed ? `, ${r.unfinishedPassed} passed by the graders anyway` : ''}`).join('; ')}.` +
        (unfinished.some((r) => r.unfinishedPassed) ? ' Graders score the workspace a trial leaves, so these count as passes unless the eval runs with requireFinished.' : ''),
      '',
    );
  }

  out.push('## Per-task results', '');
  const names = report.rows.map((r) => r.name);
  const rates = Object.fromEntries(names.map((n) => [n, taskRates(report.variants[n].trials, report.metric)]));
  const taskIds = [...new Set(names.flatMap((n) => Object.keys(rates[n])))].sort();
  out.push(mdTable(['Task', ...names.map((n) => `\`${n}\``)], taskIds.map((id) => [id, ...names.map((n) => (id in rates[n] ? pct(rates[n][id]) : '—'))])), '');
  return out.join('\n');
}

/** Markdown summary of a single eval run. */
export function renderEvalSummary(results: EvalResults): string {
  const s = results.summary;
  const out: string[] = [`# Eval: ${results.suite}${results.harness ? ` · \`${results.harness}\`` : ''}`, ''];
  const ks = Object.keys(s.passAtK).map(Number);
  out.push(
    mdTable(
      ['Metric', 'Value'],
      [
        ['Tasks × trials', `${s.tasks} × ${results.trialsPerTask} (${s.trials} trials)`],
        ['pass@1 (95% CI)', `${pct(s.pass1.estimate)} (${pct(s.pass1.lower)}–${pct(s.pass1.upper)})`],
        ...ks.filter((k) => k > 1).map((k) => [`pass@${k} / pass^${k}`, `${pct(s.passAtK[k])} / ${pct(s.passHatK[k])}`]),
        ['Mean score', pct(s.meanScore.estimate)],
        ['Total cost', fmtUsd(s.totalCostUsd)],
        ['Cost per success', Number.isFinite(s.costPerSuccess) ? fmtUsd(s.costPerSuccess) : '∞'],
        ['Mean turns', s.meanTurns.toFixed(1)],
        ['Duration p50 / p95', `${fmtMs(s.durationMs.p50)} / ${fmtMs(s.durationMs.p95)}`],
        ['Infra error rate', pct(s.infraErrorRate)],
        ['Statuses', Object.entries(s.statusCounts).map(([k2, v]) => `${k2}: ${v}`).join(', ')],
        ['Unfinished (passed anyway)', `${s.unfinished} (${s.unfinishedPassed})`],
      ],
    ),
    '',
    '## Per-task',
    '',
  );
  const rates = taskRates(results.trials, 'pass');
  const byTask = new Map<string, typeof results.trials>();
  for (const t of results.trials) byTask.set(t.taskId, [...(byTask.get(t.taskId) ?? []), t]);
  out.push(
    mdTable(
      ['Task', 'Success', 'Statuses', 'Failing graders'],
      [...byTask].map(([id, list]) => [
        id,
        id in rates ? pct(rates[id]) : '—',
        [...new Set(list.map((t) => t.status))].join(', '),
        [...new Set(list.flatMap((t) => t.graders.filter((g) => !g.pass).map((g) => g.name)))].join(', ') || '—',
      ]),
    ),
    '',
  );
  return out.join('\n');
}
