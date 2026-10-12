/**
 * Analysis for experiment 4 (bench/exp4/PROTOCOL.md): reads results written by bench/exp4/run.ts.
 *
 *   node bench/exp4/analyze.ts bench/exp4/results/main.jsonl [--first C --second G]
 *
 * Unit: one (model, task) pair. For each unit and arm: the share of runs that met the intent, the
 * mean cost and mean model calls per run, and cost per success (total cost / successes; undefined
 * with no success). Paired comparisons over units use the toolkit's pairedComparison (bootstrap CI
 * of the mean difference and an exact sign test). Costs come from OpenRouter's billing as recorded
 * by the proxy.
 */
import { pairedComparison } from '../../src/evals/stats.ts';
import { analyzable, readRecords } from '../budget.ts';
import { ARM4_NAMES, type Arm4, type Run4Record } from './run.ts';

const usd = (x: number) => (Number.isFinite(x) ? `$${x.toFixed(4)}` : '–');
const pct = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(0)}%` : '–');

export function analyze4(all: Run4Record[], first: Arm4, second: Arm4): string {
  const rs = analyzable(all);
  const out: string[] = [];
  const arms = [...new Set(rs.map((r) => r.arm))].sort();
  out.push(`Runs: ${rs.length} (${all.length - rs.length} superseded). Total cost $${all.reduce((s, r) => s + r.costUsd, 0).toFixed(4)}.`, '');

  out.push('## By arm', '', '| Arm | Runs | Intent met | Mean cost | Mean calls | Cost per success | Cache hit |', '|---|---|---|---|---|---|---|');
  for (const a of arms) {
    const x = rs.filter((r) => r.arm === a);
    const met = x.filter((r) => r.met).length;
    const cost = x.reduce((s, r) => s + r.costUsd, 0);
    const input = x.reduce((s, r) => s + r.inputTokens, 0);
    out.push(`| ${a} ${ARM4_NAMES[a as Arm4]} | ${x.length} | ${met}/${x.length} | ${usd(cost / x.length)} | ${(x.reduce((s, r) => s + r.requests, 0) / x.length).toFixed(0)} | ${met ? usd(cost / met) : '–'} | ${pct(x.reduce((s, r) => s + r.cachedTokens, 0) / input)} |`);
  }
  out.push('');

  const units = [...new Set(rs.map((r) => `${r.model}|${r.task}`))].sort();
  const per = (arm: Arm4, f: (x: Run4Record[]) => number) =>
    Object.fromEntries(units.map((u) => [u, rs.filter((r) => `${r.model}|${r.task}` === u && r.arm === arm)]).filter(([, x]) => (x as Run4Record[]).length).map(([u, x]) => [u, f(x as Run4Record[])]));
  const metRate = (x: Run4Record[]) => x.filter((r) => r.met).length / x.length;
  const meanCost = (x: Run4Record[]) => x.reduce((s, r) => s + r.costUsd, 0) / x.length;
  const meanCalls = (x: Run4Record[]) => x.reduce((s, r) => s + r.requests, 0) / x.length;

  out.push(`## ${first} → ${second}, paired over (model, task) units`, '', '| Measure | First | Second | Difference | 95% bootstrap CI | Better/worse/tie | Sign test p |', '|---|---|---|---|---|---|---|');
  for (const [name, f, fmt, lowerBetter] of [
    ['intent met', metRate, pct, false],
    ['mean cost per run', meanCost, usd, true],
    ['mean model calls per run', meanCalls, (x: number) => x.toFixed(1), true],
  ] as const) {
    const c = pairedComparison(per(first, f), per(second, f), { seed: 20261014 });
    const better = lowerBetter ? c.losses : c.wins;
    const worse = lowerBetter ? c.wins : c.losses;
    out.push(`| ${name} | ${fmt(c.meanBaseline)} | ${fmt(c.meanCandidate)} | ${fmt(c.meanDiff)} | [${fmt(c.bootstrapCI.lower)}, ${fmt(c.bootstrapCI.upper)}] | ${better}/${worse}/${c.ties} | ${c.signTestP.toFixed(4)} |`);
  }
  out.push('');

  out.push('## By task', '', `| Unit | ${arms.join(' | ')} |`, `|---|${arms.map(() => '---').join('|')}|`);
  for (const u of units) {
    out.push(
      `| ${u.replace('|', ' / ')} | ${arms
        .map((a) => {
          const x = rs.filter((r) => `${r.model}|${r.task}` === u && r.arm === a);
          return x.length ? `${x.filter((r) => r.met).length}/${x.length} met, ${usd(meanCost(x))}, ${meanCalls(x).toFixed(0)} calls` : '–';
        })
        .join(' | ')} |`,
    );
  }
  return out.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (k: string, d: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const files = args.filter((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
  console.log(analyze4(files.flatMap((f) => readRecords<Run4Record>(f)), opt('--first', 'G') as Arm4, opt('--second', 'C') as Arm4));
}
