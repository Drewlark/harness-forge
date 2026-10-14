/**
 * runAblation — leave-one-out component ablations with paired CIs.
 *
 * Why: "every component in a harness encodes an assumption about what the model can't
 * do on its own", and those assumptions expire as models improve (Anthropic harness
 * design; Claude Code turning off TodoWrite for newer models) — docs/ARCHITECTURE.md
 * invariant 8 and research/08 §6 step 7. Remove one component at a time, re-measure
 * on the same tasks, and re-run the grid on every model upgrade. A "minimal" variant
 * with every listed component removed gives the scaffolding-free baseline.
 *
 * Marginal effect of component X = score(base) − score(base without X), per task, with
 * paired bootstrap CI and sign test (stats.ts). Verdict: 'helps' / 'hurts' when the paired
 * comparison is significant (bootstrap CI excludes 0 and sign-test p < α, Holm-adjusted
 * across all removals in the grid) in that direction, otherwise 'no detectable effect'
 * (with the cost delta so free-riding components can be retired). Small suites only
 * detect large effects (≈49 tasks for 10pp at σ_d=0.25), so the report states the
 * minimum detectable effect for the suite size.
 */
import type { AgentConfig, HarnessPlugin, HookRegistration, Tool } from '../core/types.ts';
import { fmtUsd, mdTable } from '../telemetry/util.ts';
import { runEval, type EvalResults, type HarnessConfig, type HarnessFactory, type RunEvalOptions } from './runner.ts';
import { detectableEffect, holmAdjust, mean, pairedComparison, taskRates, type PairedComparison } from './stats.ts';

export type ComponentRemoval = (cfg: HarnessConfig) => HarnessConfig;

export interface AblationOptions extends Omit<RunEvalOptions, 'harness' | 'harnessName'> {
  base: HarnessFactory;
  /** Component name → function returning the config WITHOUT that component. */
  components: Record<string, ComponentRemoval>;
  /** Also run with all components removed. Default: true when there are ≥ 2 components. */
  includeMinimal?: boolean;
  metric?: 'pass' | 'score';
  title?: string;
}

export interface AblationRow {
  component: string;
  baseRate: number;
  withoutRate: number;
  /** base − without (positive = the component helps). */
  marginalEffect: number;
  ci: { lower: number; upper: number };
  signTestP: number;
  /** Holm-adjusted across every row of the grid (equals signTestP for a single removal). */
  adjustedSignTestP: number;
  /** Mean per-trial cost of base minus cost without the component (positive = component adds cost). */
  costDeltaUsd: number;
  verdict: 'helps' | 'hurts' | 'no detectable effect';
  comparison: PairedComparison;
}

export interface AblationReport {
  suite: string;
  metric: 'pass' | 'score';
  base: EvalResults;
  variants: Record<string, EvalResults>;
  rows: AblationRow[];
  minimal?: AblationRow;
  minDetectableEffect: number;
  markdown: string;
}

export const MINIMAL = 'minimal (all removed)';

export async function runAblation(opts: AblationOptions): Promise<AblationReport> {
  const { base, components, includeMinimal, metric, title, ...rest } = opts;
  const names = Object.keys(components);
  const baseResults = await runEval({ ...rest, harness: base, harnessName: 'base' });
  const variants: Record<string, EvalResults> = {};
  for (const name of names) {
    variants[name] = await runEval({ ...rest, harness: removeWith(base, [components[name]]), harnessName: `without:${name}` });
  }
  if (includeMinimal ?? names.length >= 2) {
    variants[MINIMAL] = await runEval({ ...rest, harness: removeWith(base, names.map((n) => components[n])), harnessName: 'minimal' });
  }
  return ablationFromResults(baseResults, variants, { metric, title, seed: opts.stats?.seed });
}

function removeWith(base: HarnessFactory, removals: ComponentRemoval[]): HarnessFactory {
  return async (task, env, info) => removals.reduce((cfg, remove) => remove(cfg), await base(task, env, info));
}

/** Pure: build the ablation report from already-run results. */
export function ablationFromResults(base: EvalResults, variants: Record<string, EvalResults>, opts: { metric?: 'pass' | 'score'; title?: string; seed?: number } = {}): AblationReport {
  const metric = opts.metric ?? 'pass';
  const baseRates = taskRates(base.trials, metric);
  const baseCost = mean(base.trials.map((t) => t.costUsd));
  const row = (component: string, r: EvalResults): AblationRow => {
    const cmp = pairedComparison(taskRates(r.trials, metric), baseRates, { seed: opts.seed });
    return {
      component,
      baseRate: cmp.meanCandidate,
      withoutRate: cmp.meanBaseline,
      marginalEffect: cmp.meanDiff,
      ci: cmp.bootstrapCI,
      signTestP: cmp.signTestP,
      adjustedSignTestP: cmp.signTestP,
      costDeltaUsd: baseCost - mean(r.trials.map((t) => t.costUsd)),
      verdict: 'no detectable effect',
      comparison: cmp,
    };
  };
  const rows = Object.entries(variants)
    .filter(([name]) => name !== MINIMAL)
    .map(([name, r]) => row(name, r))
    .sort((a, b) => b.marginalEffect - a.marginalEffect);
  const minimal = variants[MINIMAL] ? row(MINIMAL, variants[MINIMAL]) : undefined;
  // A leave-one-out grid is many tests against one base; adjust so one lucky removal isn't reported as a finding.
  const all = [...rows, ...(minimal ? [minimal] : [])];
  holmAdjust(all.map((r) => r.signTestP)).forEach((p, i) => (all[i].adjustedSignTestP = p));
  for (const r of all) {
    const c = r.comparison;
    const sig = c.n > 0 && (c.bootstrapCI.lower > 0 || c.bootstrapCI.upper < 0) && r.adjustedSignTestP < 0.05;
    r.verdict = sig && c.meanDiff > 0 ? 'helps' : sig && c.meanDiff < 0 ? 'hurts' : 'no detectable effect';
  }
  const report: AblationReport = {
    suite: base.suite,
    metric,
    base,
    variants,
    rows,
    minimal,
    minDetectableEffect: detectableEffect(Math.max(1, Object.keys(baseRates).length)),
    markdown: '',
  };
  report.markdown = renderAblationMarkdown(report, opts.title);
  return report;
}

const pp = (x: number) => (Number.isFinite(x) ? `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}pp` : '—');
const pc = (x: number) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)}%` : '—');

export function renderAblationMarkdown(report: AblationReport, title?: string): string {
  const out: string[] = [`# ${title ?? `Ablation: ${report.suite}`}`, ''];
  const nTasks = Object.keys(taskRates(report.base.trials, report.metric)).length;
  out.push(
    `Base ${report.metric === 'pass' ? 'success rate' : 'mean score'}: **${pc(report.base.summary.pass1.estimate)}** over ${nTasks} tasks × ${report.base.trialsPerTask} trials · cost ${fmtUsd(report.base.summary.totalCostUsd)}`,
    '',
    `Marginal effect = base − without component (positive = the component helps). With ${nTasks} tasks the minimum detectable paired effect (α=0.05, 80% power, σ_d=0.25) is about ${pp(report.minDetectableEffect)}.`,
    '',
  );
  const all = [...report.rows, ...(report.minimal ? [report.minimal] : [])];
  out.push(
    mdTable(
      ['Component removed', 'Without', 'Marginal effect (95% CI)', all.length > 1 ? 'Sign test p (Holm)' : 'Sign test p', 'W/L/T', 'Cost Δ per trial', 'Verdict'],
      all.map((r) => [
        r.component === MINIMAL ? `**${MINIMAL}**` : `\`${r.component}\``,
        pc(r.withoutRate),
        `${pp(r.marginalEffect)} (${pp(r.ci.lower)} to ${pp(r.ci.upper)})`,
        Number.isFinite(r.signTestP) ? `${r.signTestP.toFixed(3)}${all.length > 1 ? ` (${r.adjustedSignTestP.toFixed(3)})` : ''}` : '—',
        `${r.comparison.wins}/${r.comparison.losses}/${r.comparison.ties}`,
        `${r.costDeltaUsd >= 0 ? '+' : '−'}${fmtUsd(Math.abs(r.costDeltaUsd))}`,
        r.verdict === 'no detectable effect' && r.costDeltaUsd > 0 ? 'no detectable effect (candidate for removal)' : r.verdict,
      ]),
    ),
    '',
  );
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Removal helpers
// ---------------------------------------------------------------------------

const hit = (m: string | RegExp, name: string | undefined) => name !== undefined && (typeof m === 'string' ? m === name : m.test(name));

/** Remove plugins by name. */
export function withoutPlugin(...names: Array<string | RegExp>): ComponentRemoval {
  return (cfg) => ({ ...cfg, plugins: (cfg.plugins ?? []).filter((p: HarnessPlugin) => !names.some((n) => hit(n, p.name))) });
}

/** Remove tools by name (from `tools` and from every plugin). */
export function withoutTools(...names: Array<string | RegExp>): ComponentRemoval {
  const keep = (t: Tool) => !names.some((n) => hit(n, t.name));
  return (cfg) => ({ ...cfg, tools: (cfg.tools ?? []).filter(keep), plugins: (cfg.plugins ?? []).map((p) => (p.tools ? { ...p, tools: p.tools.filter(keep) } : p)) });
}

/** Remove hooks by registration name (from `hooks` and from every plugin). */
export function withoutHooks(...names: Array<string | RegExp>): ComponentRemoval {
  const keep = (h: HookRegistration<any>) => !names.some((n) => hit(n, h.name));
  return (cfg) => ({ ...cfg, hooks: (cfg.hooks ?? []).filter(keep), plugins: (cfg.plugins ?? []).map((p) => (p.hooks ? { ...p, hooks: p.hooks.filter(keep) } : p)) });
}

/** Remove system prompt sections by id (plugin systemSections). */
export function withoutSystemSections(...ids: Array<string | RegExp>): ComponentRemoval {
  return (cfg) => ({ ...cfg, plugins: (cfg.plugins ?? []).map((p) => (p.systemSections ? { ...p, systemSections: p.systemSections.filter((s) => !ids.some((i) => hit(i, s.id))) } : p)) });
}

/** Apply several removals as one component. */
export function composeRemovals(...removals: ComponentRemoval[]): ComponentRemoval {
  return (cfg) => removals.reduce((c, r) => r(c), cfg);
}

/** Replace config fields (e.g. `{ context: undefined }`, `{ maxTurns: 10 }`). */
export function withConfig(patch: Partial<AgentConfig>): ComponentRemoval {
  return (cfg) => ({ ...cfg, ...patch });
}
