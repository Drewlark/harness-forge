/**
 * Analysis for bench/exp3/PROTOCOL.md: reads results written by bench/exp3/run.ts and prints the
 * preregistered tables as Markdown.
 *
 *   node bench/exp3/analyze.ts bench/exp3/results/main.jsonl [--tasks id,id,...] > bench/exp3/RESULTS.md
 *
 * Unit of analysis: one (model, task) pair; its value is the mean over its trials. Arms are
 * compared on the same units with the toolkit's pairedComparison: paired percentile bootstrap CI
 * of the mean difference and an exact sign test over units; "significant" requires both at
 * alpha = 0.05. The primary comparison is F vs M on full-spec pass. The other comparisons are
 * secondary; their sign-test p-values are also shown Holm-adjusted within each metric.
 */
import { pairedComparison, type PairedComparison } from '../../src/evals/stats.ts';
import { analyzable, readRecords } from '../budget.ts';
import { ARM3_NAMES, type Arm3 } from './arms.ts';
import type { Run3Record } from './run.ts';

const pct = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(1)}%` : '–');
const pp = (x: number) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${(100 * x).toFixed(1)}` : '–');
const usd = (x: number) => (Number.isFinite(x) ? `$${x.toFixed(4)}` : '–');

type Metric = { name: string; value: (r: Run3Record) => number; lowerIsBetter?: boolean };

export const METRICS: Metric[] = [
  { name: 'full-spec pass', value: (r) => +r.fullPass },
  { name: 'hidden behaviors passed (fraction)', value: (r) => r.hiddenFrac },
  { name: 'visible tests pass', value: (r) => +r.visiblePass },
  { name: 'false "done" (claimed, spec not met)', value: (r) => +(r.claimedDone && !r.fullPass), lowerIsBetter: true },
];

export const COMPARISONS: [Arm3, Arm3][] = [
  ['M', 'F'],
  ['M', 'A'],
  ['A', 'F'],
  ['M', 'E'],
  ['E', 'F'],
];

function unitMeans(records: Run3Record[], arm: Arm3, value: (r: Run3Record) => number): Record<string, number> {
  const groups = new Map<string, number[]>();
  for (const r of records) {
    if (r.arm !== arm) continue;
    const k = `${r.model}|${r.task}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(value(r));
  }
  return Object.fromEntries([...groups].map(([k, xs]) => [k, xs.reduce((a, b) => a + b, 0) / xs.length]));
}

/** Holm-Bonferroni adjusted p-values, in input order. */
export function holm(ps: number[]): number[] {
  const order = ps.map((p, i) => [p, i] as const).sort((a, b) => a[0] - b[0]);
  const adj = new Array<number>(ps.length);
  let running = 0;
  order.forEach(([p, i], rank) => {
    running = Math.max(running, Math.min(1, p * (ps.length - rank)));
    adj[i] = running;
  });
  return adj;
}

function row(label: string, c: PairedComparison, lowerIsBetter: boolean, holmP?: number): string {
  const better = lowerIsBetter ? c.losses : c.wins;
  const worse = lowerIsBetter ? c.wins : c.losses;
  return `| ${label} | ${pct(c.meanBaseline)} → ${pct(c.meanCandidate)} | ${pp(c.meanDiff)} pp | [${pp(c.bootstrapCI.lower)}, ${pp(c.bootstrapCI.upper)}] | ${better}/${worse}/${c.ties} | ${c.signTestP.toFixed(4)} | ${holmP === undefined ? '–' : holmP.toFixed(4)} | ${c.significant ? 'yes' : 'no'} |`;
}

export function analyze3(allRecords: Run3Record[], opts: { tasks?: string[] } = {}): string {
  const out: string[] = [];
  const inScope = (r: Run3Record) => !opts.tasks || opts.tasks.includes(r.task);
  const records = analyzable(allRecords).filter(inScope);
  const arms = (['M', 'A', 'E', 'F'] as Arm3[]).filter((a) => records.some((r) => r.arm === a));
  const models = [...new Set(records.map((r) => r.model))].sort();
  const tasks = [...new Set(records.map((r) => r.task))].sort();

  out.push(
    `Runs: ${records.length}. Models: ${models.join(', ')}. Tasks: ${tasks.length}${opts.tasks ? ' (restricted)' : ''}. Total cost: ${usd(allRecords.filter(inScope).reduce((s, r) => s + r.costUsd, 0))}, including ${allRecords.filter(inScope).length - records.length} superseded attempt(s).`,
    '',
    `Data checks: ${records.filter((r) => r.providerError).length} run(s) ended in a provider or driver error; ${records.filter((r) => r.ended === 'harness_error').length} grading failure(s); ${records.filter((r) => r.tampered).length} run(s) changed test.mjs (restored before grading); ${records.filter((r) => r.touchedBench).length} run(s) whose transcript mentions the benchmark's own files; ${allRecords.filter((r) => r.keyRedacted).length} run(s) where the API key appeared and was redacted.`,
    '',
  );

  out.push('## Outcomes by arm', '', '| Arm | Runs | Full-spec pass | Hidden behaviors | Visible pass | Claimed done | False "done" | Mean turns | Mean cost | Cost per full pass |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const a of arms) {
    const rs = records.filter((r) => r.arm === a);
    const n = rs.length;
    const full = rs.filter((r) => r.fullPass).length;
    const cost = rs.reduce((s, r) => s + r.costUsd, 0);
    out.push(
      `| ${a} ${ARM3_NAMES[a]} | ${n} | ${pct(full / n)} (${full}/${n}) | ${pct(rs.reduce((s, r) => s + r.hiddenFrac, 0) / n)} | ${pct(rs.filter((r) => r.visiblePass).length / n)} | ${pct(rs.filter((r) => r.claimedDone).length / n)} | ${pct(rs.filter((r) => r.claimedDone && !r.fullPass).length / n)} | ${(rs.reduce((s, r) => s + r.turns, 0) / n).toFixed(1)} | ${usd(cost / n)} | ${full ? usd(cost / full) : '–'} |`,
    );
  }
  out.push('');

  out.push(
    '## Paired comparisons',
    '',
    'Each unit is one (model, task) pair. "Better/worse/tie" counts units where the second arm did better, worse or the same.',
    '',
    '| Metric: first → second arm | Rates | Difference | 95% bootstrap CI | Better/worse/tie | Sign test p | Holm p | Significant |',
    '|---|---|---|---|---|---|---|---|',
  );
  for (const m of METRICS) {
    const cs = COMPARISONS.filter(([a, b]) => arms.includes(a) && arms.includes(b)).map(([a, b]) => ({ a, b, c: pairedComparison(unitMeans(records, a, m.value), unitMeans(records, b, m.value), { seed: 20261013 }) }));
    const adj = holm(cs.map((x) => x.c.signTestP));
    cs.forEach(({ a, b, c }, i) => {
      const primary = m === METRICS[0] && a === 'M' && b === 'F';
      out.push(row(`${m.name}: ${a} → ${b}${primary ? ' **(primary)**' : ''}`, c, !!m.lowerIsBetter, primary ? undefined : adj[i]));
    });
  }
  out.push('');

  out.push('## How runs ended', '', `| Arm | ${[...new Set(records.map((r) => r.ended))].sort().join(' | ')} |`, `|---|${[...new Set(records.map((r) => r.ended))].map(() => '---').join('|')}|`);
  const endings = [...new Set(records.map((r) => r.ended))].sort();
  for (const a of arms) out.push(`| ${a} | ${endings.map((e) => records.filter((r) => r.arm === a && r.ended === e).length).join(' | ')} |`);
  out.push('');

  out.push('## Full-spec pass by task', '', `| Task | ${arms.map((a) => `${a} ${ARM3_NAMES[a]}`).join(' | ')} |`, `|---|${arms.map(() => '---').join('|')}|`);
  for (const t of tasks) {
    out.push(
      `| ${t} | ${arms
        .map((a) => {
          const rs = records.filter((r) => r.task === t && r.arm === a);
          return rs.length ? `${rs.filter((r) => r.fullPass).length}/${rs.length}` : '–';
        })
        .join(' | ')} |`,
    );
  }
  out.push('');

  const touched = records.filter((r) => r.touchedBench);
  if (touched.length) {
    out.push('## Sensitivity: without runs that mention the benchmark files', '');
    const clean = allRecords.filter((r) => !r.touchedBench);
    out.push(analyze3(clean, opts).split('\n## Paired comparisons')[1]?.split('\n## How runs ended')[0]?.trim() ?? '', '');
  }
  return out.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const ti = args.indexOf('--tasks');
  const tasks = ti >= 0 ? args[ti + 1].split(',') : undefined;
  const files = args.filter((_, i) => ti < 0 || (i !== ti && i !== ti + 1));
  const records = files.flatMap((f) => readRecords<Run3Record>(f));
  console.log(analyze3(records, { tasks }));
}
