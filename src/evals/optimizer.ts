/**
 * optimizeHarness — eval-driven harness optimization.
 *
 * A proposer model reads the current spec, suite scores, failure analysis and
 * RAW failing trajectories (Meta-Harness: raw traces, not just scores, were the
 * key ingredient — median 50.0 vs 34.6), proposes one hypothesis-driven spec
 * patch per candidate, and each candidate is evaluated on the train split.
 * The best-scoring spec is kept (not the latest), ties broken by cost. A
 * held-out split gates the final result with a paired comparison, because
 * optimizers overfit and game graders. Graders live in the suite, outside the
 * spec, so the proposer cannot edit them.
 */
import { extractJson } from '../core/schema.ts';
import type { ModelProvider } from '../core/types.ts';
import { textOf } from '../core/util.ts';
import { buildHarness } from '../compose/build.ts';
import { checkDesignedSpec, catalogForPrompt, DESIGN_PRINCIPLES } from '../compose/designer.ts';
import { mergeSpec, type HarnessSpec } from '../compose/spec.ts';
import { analyzeFailures, renderTrajectoryForJudge } from './failure-analysis.ts';
import { runEval, type EvalResults } from './runner.ts';
import { pairedComparison, taskRates, type PairedComparison } from './stats.ts';
import type { EvalSuite } from './suite.ts';

export interface OptimizeOptions {
  base: HarnessSpec;
  train: EvalSuite;
  holdout?: EvalSuite;
  proposer: { provider: ModelProvider; model: string };
  /** Provider the harness under test uses (tests pass a ScriptedProvider). Default: from spec. */
  harnessProvider?: ModelProvider;
  rounds?: number;
  candidatesPerRound?: number;
  trials?: number;
  concurrency?: number;
  /** Stop when cumulative eval cost exceeds this. */
  maxEvalCostUsd?: number;
  onRound?: (r: OptimizationRound) => void | Promise<void>;
}

export interface Candidate {
  spec: HarnessSpec;
  hypothesis: string;
  results: EvalResults;
  pass1: number;
  meanScore: number;
  costPerTask: number;
}

export interface OptimizationRound {
  round: number;
  candidates: Array<Omit<Candidate, 'results'> & { accepted: boolean; problems?: string[] }>;
  best: { pass1: number; meanScore: number; hypothesis: string };
}

export interface OptimizeResult {
  baseline: Candidate;
  best: Candidate;
  rounds: OptimizationRound[];
  holdout?: { baseline: EvalResults; best: EvalResults; comparison: PairedComparison; adopted: boolean };
  totalEvalCostUsd: number;
}

type Patch = Partial<HarnessSpec> & { removeComponents?: string[] };

async function evaluate(spec: HarnessSpec, suite: EvalSuite, opts: OptimizeOptions): Promise<EvalResults> {
  return runEval({
    suite,
    harnessName: spec.name,
    trials: opts.trials ?? 3,
    concurrency: opts.concurrency ?? 4,
    harness: async (task, env) => (await buildHarness({ ...spec, telemetry: {} }, { provider: opts.harnessProvider, env, task: task.prompt })).config,
  });
}

function toCandidate(spec: HarnessSpec, hypothesis: string, results: EvalResults): Candidate {
  const s = results.summary;
  return { spec, hypothesis, results, pass1: s.pass1.estimate, meanScore: s.meanScore.estimate, costPerTask: s.tasks ? s.totalCostUsd / Math.max(1, s.trials) : 0 };
}

function better(a: Candidate, b: Candidate): boolean {
  if (a.pass1 !== b.pass1) return a.pass1 > b.pass1;
  if (a.meanScore !== b.meanScore) return a.meanScore > b.meanScore;
  return a.costPerTask < b.costPerTask;
}

export function applyPatch(spec: HarnessSpec, patch: Patch): HarnessSpec {
  const { removeComponents, ...rest } = patch;
  let out = mergeSpec(spec, rest);
  if (removeComponents?.length) out = { ...out, components: out.components.filter((c) => !removeComponents.includes(c.use)) };
  return out;
}

function evidence(c: Candidate, maxTrajectories = 3): string {
  const failures = c.results.trials.filter((t) => !t.pass && !t.infraError);
  const analysis = analyzeFailures(c.results.trials);
  const worst = failures.slice(0, maxTrajectories).map((t) => `### task ${t.taskId} trial ${t.trial} (status ${t.status}, score ${t.score.toFixed(2)})\nGraders: ${t.graders.map((g) => `${g.name}:${g.pass ? 'pass' : 'FAIL'} ${g.feedback.slice(0, 300)}`).join(' | ')}\n${renderTrajectoryForJudge(t, 12_000)}`);
  return [`pass@1 ${c.pass1.toFixed(3)}, mean score ${c.meanScore.toFixed(3)}, $/trial ${c.costPerTask.toFixed(4)}, statuses ${JSON.stringify(c.results.summary.statusCounts)}`, analysis.markdown, ...worst].join('\n\n');
}

async function propose(opts: OptimizeOptions, best: Candidate, history: string[], n: number): Promise<Array<{ hypothesis: string; patch: Patch }>> {
  const prompt = [
    'You improve an agent harness specification using evaluation evidence. Propose targeted changes that address the observed failure modes. Prefer removing components that do not help over adding complexity. Never change evaluation tasks or graders (they are not part of the spec).',
    DESIGN_PRINCIPLES,
    `<current-spec>\n${JSON.stringify(best.spec, null, 2)}\n</current-spec>`,
    `<evaluation-evidence>\n${evidence(best)}\n</evaluation-evidence>`,
    history.length ? `<previous-attempts>\n${history.join('\n')}\n</previous-attempts>` : '',
    catalogForPrompt(),
    `Respond with JSON: {"candidates": [{"hypothesis": "<what failure this fixes and why>", "patch": <partial HarnessSpec; components merge by "use"; you may include "removeComponents": [names]>}]} with exactly ${n} candidate(s), each a different hypothesis.`,
  ]
    .filter(Boolean)
    .join('\n\n');
  const res = await opts.proposer.provider.generate({ model: opts.proposer.model, system: [{ text: 'Output JSON only.' }], messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }], tools: [], maxTokens: 12_000 });
  const parsed = extractJson(textOf(res.content)) as { candidates?: Array<{ hypothesis: string; patch: Patch }> };
  return (parsed.candidates ?? []).slice(0, n);
}

export async function optimizeHarness(opts: OptimizeOptions): Promise<OptimizeResult> {
  const rounds = opts.rounds ?? 3;
  const perRound = opts.candidatesPerRound ?? 2;
  let spent = 0;
  const baseResults = await evaluate(opts.base, opts.train, opts);
  spent += baseResults.summary.totalCostUsd;
  const baseline = toCandidate(opts.base, 'baseline', baseResults);
  let best = baseline;
  const history: string[] = [];
  const log: OptimizationRound[] = [];

  for (let round = 1; round <= rounds; round++) {
    if (opts.maxEvalCostUsd && spent >= opts.maxEvalCostUsd) break;
    let proposals: Array<{ hypothesis: string; patch: Patch }> = [];
    try {
      proposals = await propose(opts, best, history, perRound);
    } catch (e) {
      history.push(`round ${round}: proposer failed (${(e as Error).message})`);
      continue;
    }
    const entry: OptimizationRound = { round, candidates: [], best: { pass1: best.pass1, meanScore: best.meanScore, hypothesis: best.hypothesis } };
    for (const p of proposals) {
      const spec = applyPatch(best.spec, p.patch);
      const problems = checkDesignedSpec(spec);
      if (problems.length) {
        entry.candidates.push({ spec, hypothesis: p.hypothesis, pass1: 0, meanScore: 0, costPerTask: 0, accepted: false, problems });
        history.push(`round ${round}: rejected invalid patch (${problems.join('; ')}) — ${p.hypothesis}`);
        continue;
      }
      const results = await evaluate(spec, opts.train, opts);
      spent += results.summary.totalCostUsd;
      const cand = toCandidate(spec, p.hypothesis, results);
      const accepted = better(cand, best);
      entry.candidates.push({ spec, hypothesis: cand.hypothesis, pass1: cand.pass1, meanScore: cand.meanScore, costPerTask: cand.costPerTask, accepted });
      history.push(`round ${round}: ${accepted ? 'ACCEPTED' : 'rejected'} pass@1 ${cand.pass1.toFixed(3)} (best was ${best.pass1.toFixed(3)}) — ${p.hypothesis}`);
      if (accepted) best = cand;
      if (opts.maxEvalCostUsd && spent >= opts.maxEvalCostUsd) break;
    }
    entry.best = { pass1: best.pass1, meanScore: best.meanScore, hypothesis: best.hypothesis };
    log.push(entry);
    await opts.onRound?.(entry);
  }

  const out: OptimizeResult = { baseline, best, rounds: log, totalEvalCostUsd: spent };
  if (opts.holdout && best !== baseline) {
    const hb = await evaluate(opts.base, opts.holdout, opts);
    const hc = await evaluate(best.spec, opts.holdout, opts);
    spent += hb.summary.totalCostUsd + hc.summary.totalCostUsd;
    const comparison = pairedComparison(taskRates(hb.trials), taskRates(hc.trials));
    out.holdout = { baseline: hb, best: hc, comparison, adopted: comparison.meanDiff >= 0 };
    out.totalEvalCostUsd = spent;
  }
  return out;
}
