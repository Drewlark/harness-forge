/**
 * Eval statistics — pass@k, pass^k, confidence intervals, paired comparisons, power.
 *
 * Formulas (research/08 §6 step 4; Anthropic "Demystifying evals" and "A statistical
 * approach to model evals"; Chen et al. 2021 for pass@k):
 *  - pass@1          = mean over tasks of cᵢ/nᵢ (per-task success rate, then averaged,
 *                      so every task weighs the same regardless of trial count).
 *  - pass@k (unbiased) per task = 1 − C(n−c, k)/C(n, k), computed as the numerically
 *                      stable product 1 − ∏_{i=n−c+1}^{n} (1 − k/i). Right when a verifier
 *                      or human picks among k attempts.
 *  - pass^k per task  = C(c, k)/C(n, k) = ∏_{i=0}^{k−1} (c−i)/(n−i) — probability that k
 *                      draws without replacement all succeed; right for unattended
 *                      reliability (τ-bench). `passHatKFromP(p,k)` = p^k (75% → pass^3 ≈ 42%).
 *  - Mean with CI     = percentile bootstrap over tasks (seeded, deterministic) plus the
 *                      normal approximation mean ± z·SEM.
 *  - Cost per success = total $ / successes (Infinity with zero successes).
 *  - Paired comparison of harness A vs B on the same tasks: dᵢ = candidateᵢ − baselineᵢ,
 *                      SE = sd(d)/√n, normal CI, paired bootstrap CI (resampling tasks),
 *                      exact two-sided sign test on non-zero dᵢ; `significant` requires the
 *                      bootstrap CI to exclude 0 AND sign-test p < α. Pairing is far more
 *                      efficient because per-task outcomes correlate (0.3–0.7).
 *  - Power            = n ≈ ((z₁₋α/₂ + z₁₋β)·σ_d/Δ)²; σ_d=0.25, α=0.05, 80% power gives
 *                      ≈49 tasks for Δ=10pp, ≈196 for 5pp, ≈544 for 3pp.
 *  - Several candidates vs one baseline: Holm–Bonferroni step-down adjustment of the
 *                      sign-test p-values (controls the family-wise error rate without
 *                      Bonferroni's loss of power; Holm 1979).
 *  - Cluster-robust SE for a mean over units grouped by task family (clustered SEs can
 *                      be >3× naive ones).
 * Infra errors are excluded from success denominators by default and reported
 * separately (research/08 §6 step 2).
 */

// ---------------------------------------------------------------------------
// pass@k / pass^k
// ---------------------------------------------------------------------------

function checkNck(n: number, c: number, k: number): void {
  if (![n, c, k].every((x) => Number.isInteger(x) && x >= 0)) throw new RangeError(`n, c, k must be non-negative integers (got n=${n}, c=${c}, k=${k})`);
  if (c > n) throw new RangeError(`c (${c}) cannot exceed n (${n})`);
  if (k < 1 || k > n) throw new RangeError(`k must be in 1..n (got k=${k}, n=${n})`);
}

/** Unbiased pass@k estimator for one task with n trials and c successes (Chen et al. 2021). */
export function passAtK(n: number, c: number, k: number): number {
  checkNck(n, c, k);
  if (n - c < k) return 1;
  let prod = 1;
  for (let i = n - c + 1; i <= n; i++) prod *= 1 - k / i;
  return 1 - prod;
}

/** pass^k for one task: C(c,k)/C(n,k), the chance k trials drawn without replacement all succeed. */
export function passHatK(n: number, c: number, k: number): number {
  checkNck(n, c, k);
  if (c < k) return 0;
  let prod = 1;
  for (let i = 0; i < k; i++) prod *= (c - i) / (n - i);
  return prod;
}

/** pass^k from a per-trial success probability (independent trials): p^k. */
export function passHatKFromP(p: number, k: number): number {
  return Math.pow(p, k);
}

export interface TaskCounts {
  taskId?: string;
  n: number;
  c: number;
}

/** Mean pass@k over tasks with at least k trials (NaN if none). */
export function suitePassAtK(tasks: readonly TaskCounts[], k: number): number {
  const ok = tasks.filter((t) => t.n >= k);
  return ok.length ? ok.reduce((a, t) => a + passAtK(t.n, t.c, k), 0) / ok.length : Number.NaN;
}

/** Mean pass^k over tasks with at least k trials (NaN if none). */
export function suitePassHatK(tasks: readonly TaskCounts[], k: number): number {
  const ok = tasks.filter((t) => t.n >= k);
  return ok.length ? ok.reduce((a, t) => a + passHatK(t.n, t.c, k), 0) / ok.length : Number.NaN;
}

// ---------------------------------------------------------------------------
// Descriptive stats, normal distribution
// ---------------------------------------------------------------------------

export function mean(xs: readonly number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : Number.NaN;
}

/** Sample variance (n−1 denominator); 0 for fewer than 2 values. */
export function variance(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1);
}

export function sd(xs: readonly number[]): number {
  return Math.sqrt(variance(xs));
}

export function sem(xs: readonly number[]): number {
  return xs.length ? sd(xs) / Math.sqrt(xs.length) : Number.NaN;
}

/** Standard normal CDF (Abramowitz & Stegun 7.1.26 erf, |error| < 1.5e-7). */
export function normalCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/** Inverse standard normal CDF (Acklam's algorithm, relative error < 1.2e-9). */
export function normalQuantile(p: number): number {
  if (!(p > 0 && p < 1)) {
    if (p === 0) return -Infinity;
    if (p === 1) return Infinity;
    return Number.NaN;
  }
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const plow = 0.02425;
  if (p < plow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - plow) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

function lnGamma(x: number): number {
  // Lanczos approximation (g=7, n=9).
  const g = 7;
  const coef = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61503916999185, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  x -= 1;
  let a = coef[0];
  const t = x + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += coef[i] / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}

export function logChoose(n: number, k: number): number {
  if (k < 0 || k > n) return -Infinity;
  return lnGamma(n + 1) - lnGamma(k + 1) - lnGamma(n - k + 1);
}

/** Exact two-sided sign test p-value for `wins` vs `losses` (ties excluded), H0: p = 0.5. */
export function signTest(wins: number, losses: number): number {
  const n = wins + losses;
  if (n === 0) return 1;
  const k = Math.min(wins, losses);
  // pmf recurrence in log space: log P(0) = −n·ln2, P(i+1) = P(i)·(n−i)/(i+1). Exact to ~1e-15.
  let logPmf = -n * Math.LN2;
  let tail = 0;
  for (let i = 0; i <= k; i++) {
    tail += Math.exp(logPmf);
    logPmf += Math.log((n - i) / (i + 1));
  }
  return Math.min(1, 2 * tail);
}

// ---------------------------------------------------------------------------
// Confidence intervals
// ---------------------------------------------------------------------------

/** Small, fast, seedable PRNG (mulberry32). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Estimate {
  estimate: number;
  lower: number;
  upper: number;
  n: number;
  /** Standard error (normal approximation) when meaningful. */
  se?: number;
}

export interface BootstrapOptions {
  statistic?: (xs: number[]) => number;
  /** Resamples. Default 2000. */
  iterations?: number;
  /** Two-sided alpha. Default 0.05 (95% CI). */
  alpha?: number;
  seed?: number;
}

function percentileOfSorted(sorted: number[], q: number): number {
  if (!sorted.length) return Number.NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Percentile bootstrap CI of a statistic (default: mean). Deterministic for a given seed. */
export function bootstrapCI(values: readonly number[], opts: BootstrapOptions = {}): Estimate {
  const stat = opts.statistic ?? mean;
  const xs = [...values];
  const n = xs.length;
  if (!n) return { estimate: Number.NaN, lower: Number.NaN, upper: Number.NaN, n: 0 };
  const estimate = stat(xs);
  const iters = opts.iterations ?? 2000;
  const alpha = opts.alpha ?? 0.05;
  const rand = mulberry32(opts.seed ?? 12345);
  const stats: number[] = new Array(iters);
  const sample = new Array<number>(n);
  for (let b = 0; b < iters; b++) {
    for (let i = 0; i < n; i++) sample[i] = xs[Math.floor(rand() * n)];
    stats[b] = stat(sample);
  }
  stats.sort((a, b) => a - b);
  return { estimate, lower: percentileOfSorted(stats, alpha / 2), upper: percentileOfSorted(stats, 1 - alpha / 2), n, se: sem(xs) };
}

/** Normal-approximation CI: mean ± z·SEM. */
export function normalMeanCI(values: readonly number[], alpha = 0.05): Estimate {
  const m = mean(values);
  const se = sem(values);
  const z = normalQuantile(1 - alpha / 2);
  return { estimate: m, lower: m - z * se, upper: m + z * se, n: values.length, se };
}

/**
 * Cluster-robust CI for a mean where `clusters[i]` labels the group of `values[i]`
 * (e.g. task family). SE² = G/(G−1) · Σ_g (Σ_{i∈g}(xᵢ − x̄))² / n².
 */
export function clusteredMeanCI(values: readonly number[], clusters: readonly string[], alpha = 0.05): Estimate & { clusters: number } {
  const n = values.length;
  const m = mean(values);
  const sums = new Map<string, number>();
  values.forEach((x, i) => sums.set(clusters[i] ?? `#${i}`, (sums.get(clusters[i] ?? `#${i}`) ?? 0) + (x - m)));
  const G = sums.size;
  let acc = 0;
  for (const s of sums.values()) acc += s * s;
  const se = G > 1 && n ? Math.sqrt((G / (G - 1)) * acc) / n : Number.NaN;
  const z = normalQuantile(1 - alpha / 2);
  return { estimate: m, lower: m - z * se, upper: m + z * se, n, se, clusters: G };
}

// ---------------------------------------------------------------------------
// Paired comparison
// ---------------------------------------------------------------------------

export interface PairedComparison {
  /** Tasks present in both inputs. */
  n: number;
  meanBaseline: number;
  meanCandidate: number;
  /** mean(candidate − baseline); positive = candidate better. */
  meanDiff: number;
  sdDiff: number;
  se: number;
  normalCI: { lower: number; upper: number };
  bootstrapCI: { lower: number; upper: number };
  /** Two-sided z-test p-value on the mean difference (normal approximation). */
  pValue: number;
  wins: number;
  losses: number;
  ties: number;
  signTestP: number;
  /**
   * Conservative: the paired bootstrap CI excludes 0 AND the exact sign test is below alpha.
   * (Percentile bootstrap intervals under-cover with few tasks; research/08 §5.2 warns that
   * small gaps are often noise.)
   */
  significant: boolean;
  perTask: Array<{ taskId: string; baseline: number; candidate: number; diff: number }>;
}

/**
 * Paired comparison on the same tasks. Inputs map taskId → per-task mean outcome
 * (success rate or mean score). Tasks missing from either side are ignored.
 */
export function pairedComparison(baseline: Readonly<Record<string, number>>, candidate: Readonly<Record<string, number>>, opts: { alpha?: number; iterations?: number; seed?: number } = {}): PairedComparison {
  const alpha = opts.alpha ?? 0.05;
  const perTask = Object.keys(baseline)
    .filter((id) => id in candidate && Number.isFinite(baseline[id]) && Number.isFinite(candidate[id]))
    .sort()
    .map((taskId) => ({ taskId, baseline: baseline[taskId], candidate: candidate[taskId], diff: candidate[taskId] - baseline[taskId] }));
  const diffs = perTask.map((t) => t.diff);
  const n = diffs.length;
  const m = mean(diffs);
  const s = sd(diffs);
  const se = n ? s / Math.sqrt(n) : Number.NaN;
  const z = normalQuantile(1 - alpha / 2);
  const boot = bootstrapCI(diffs, { alpha, iterations: opts.iterations, seed: opts.seed });
  const eps = 1e-12;
  const wins = diffs.filter((d) => d > eps).length;
  const losses = diffs.filter((d) => d < -eps).length;
  const pValue = n === 0 ? 1 : se > 0 ? 2 * (1 - normalCdf(Math.abs(m / se))) : Math.abs(m) > eps ? 0 : 1;
  return {
    n,
    meanBaseline: mean(perTask.map((t) => t.baseline)),
    meanCandidate: mean(perTask.map((t) => t.candidate)),
    meanDiff: m,
    sdDiff: s,
    se,
    normalCI: { lower: m - z * se, upper: m + z * se },
    bootstrapCI: { lower: boot.lower, upper: boot.upper },
    pValue,
    wins,
    losses,
    ties: n - wins - losses,
    signTestP: signTest(wins, losses),
    significant: n > 0 && (boot.lower > 0 || boot.upper < 0) && signTest(wins, losses) < alpha,
    perTask,
  };
}

/**
 * Holm–Bonferroni adjusted p-values, in input order. Sort ascending, multiply the i-th
 * smallest (0-based) by (m − i), enforce monotonicity, cap at 1. Comparing m variants
 * against one baseline at α each gives up to an m·α chance of at least one false "win";
 * comparing adjusted p-values to α keeps that family-wise rate at α.
 */
export function holmAdjust(pValues: readonly number[]): number[] {
  const m = pValues.length;
  const order = pValues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const out = new Array<number>(m);
  let running = 0;
  order.forEach(({ p, i }, rank) => {
    running = Math.max(running, Math.min(1, (m - rank) * p));
    out[i] = running;
  });
  return out;
}

// ---------------------------------------------------------------------------
// Power / sample size
// ---------------------------------------------------------------------------

export interface PowerOptions {
  /** Two-sided significance level. Default 0.05. */
  alpha?: number;
  /** Desired power. Default 0.8. */
  power?: number;
  /** SD of per-task paired differences. Default 0.25 (research/08 §6 step 4). */
  sdDiff?: number;
}

/** Tasks needed to detect a paired difference `delta` (absolute, e.g. 0.05 = 5pp). */
export function minTasksForEffect(delta: number, opts: PowerOptions = {}): number {
  const zA = normalQuantile(1 - (opts.alpha ?? 0.05) / 2);
  const zB = normalQuantile(opts.power ?? 0.8);
  const s = opts.sdDiff ?? 0.25;
  return Math.ceil(((zA + zB) * s / Math.abs(delta)) ** 2);
}

/** Smallest paired difference detectable with `nTasks` tasks. */
export function detectableEffect(nTasks: number, opts: PowerOptions = {}): number {
  const zA = normalQuantile(1 - (opts.alpha ?? 0.05) / 2);
  const zB = normalQuantile(opts.power ?? 0.8);
  return ((zA + zB) * (opts.sdDiff ?? 0.25)) / Math.sqrt(nTasks);
}

/** Trials per task to estimate a success rate near `p` within ±halfWidth (normal approximation). */
export function trialsForPrecision(halfWidth: number, opts: { p?: number; alpha?: number } = {}): number {
  const p = opts.p ?? 0.5;
  const z = normalQuantile(1 - (opts.alpha ?? 0.05) / 2);
  return Math.ceil((z * z * p * (1 - p)) / (halfWidth * halfWidth));
}

/** Guidance from research/08 §6 step 4: k ≥ 3 for development, 5–10 for release decisions. */
export const RECOMMENDED_TRIALS = { development: 3, release: 5, releaseHigh: 10 } as const;

// ---------------------------------------------------------------------------
// Trial summaries
// ---------------------------------------------------------------------------

/**
 * Statuses where the harness lost control of the run: the trial timed out or the loop
 * crashed. Graders still score whatever the workspace holds, so an unfinished trial can
 * pass (the agent wrote correct code and was still checking it). Reports show these
 * separately; `requireFinished` counts them as failures.
 */
export const UNFINISHED_STATUSES: ReadonlySet<string> = new Set(['aborted', 'error']);

/** Minimal trial shape the summaries need (EvalResults trials satisfy it). */
export interface TrialLike {
  taskId: string;
  pass: boolean;
  score: number;
  costUsd: number;
  durationMs: number;
  turns: number;
  status: string;
  infraError?: boolean;
}

export interface EvalSummary {
  tasks: number;
  trials: number;
  minTrialsPerTask: number;
  successes: number;
  infraErrors: number;
  infraErrorRate: number;
  /** Mean per-task success rate with bootstrap CI over tasks. */
  pass1: Estimate;
  passAtK: Record<number, number>;
  passHatK: Record<number, number>;
  meanScore: Estimate;
  totalCostUsd: number;
  meanCostUsd: number;
  costPerSuccess: number;
  meanTurns: number;
  durationMs: { mean: number; p50: number; p95: number };
  statusCounts: Record<string, number>;
  /** Trials that timed out or crashed (UNFINISHED_STATUSES), infra errors excluded. */
  unfinished: number;
  /** Of those, how many the graders passed anyway. */
  unfinishedPassed: number;
}

export function groupByTask<T extends { taskId: string }>(trials: readonly T[]): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const t of trials) {
    const list = m.get(t.taskId);
    if (list) list.push(t);
    else m.set(t.taskId, [t]);
  }
  return m;
}

/** Per-task mean of pass (0/1) or score, excluding infra errors unless asked. */
export function taskRates(trials: readonly TrialLike[], metric: 'pass' | 'score' = 'pass', opts: { includeInfraErrors?: boolean } = {}): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, list] of groupByTask(trials)) {
    const usable = opts.includeInfraErrors ? list : list.filter((t) => !t.infraError);
    if (!usable.length) continue;
    out[id] = mean(usable.map((t) => (metric === 'pass' ? (t.pass ? 1 : 0) : t.score)));
  }
  return out;
}

export function costPerSuccess(trials: readonly Pick<TrialLike, 'pass' | 'costUsd'>[]): number {
  const total = trials.reduce((a, t) => a + (t.costUsd ?? 0), 0);
  const wins = trials.filter((t) => t.pass).length;
  return wins ? total / wins : Number.POSITIVE_INFINITY;
}

export function summarizeTrials(trials: readonly TrialLike[], opts: { ks?: number[]; includeInfraErrors?: boolean; seed?: number; iterations?: number; alpha?: number } = {}): EvalSummary {
  const usable = opts.includeInfraErrors ? [...trials] : trials.filter((t) => !t.infraError);
  const groups = groupByTask(usable);
  const counts: TaskCounts[] = [...groups].map(([taskId, list]) => ({ taskId, n: list.length, c: list.filter((t) => t.pass).length }));
  const minN = counts.length ? Math.min(...counts.map((c) => c.n)) : 0;
  const ks = [...new Set(opts.ks ?? [1, 3, 5, 10, minN])].filter((k) => k >= 1 && k <= minN).sort((a, b) => a - b);
  const passAtKOut: Record<number, number> = {};
  const passHatKOut: Record<number, number> = {};
  for (const k of ks) {
    passAtKOut[k] = suitePassAtK(counts, k);
    passHatKOut[k] = suitePassHatK(counts, k);
  }
  const rates = counts.map((c) => c.c / c.n);
  const scores = [...groups.values()].map((list) => mean(list.map((t) => t.score)));
  const durations = usable.map((t) => t.durationMs).sort((a, b) => a - b);
  const statusCounts: Record<string, number> = {};
  for (const t of trials) statusCounts[t.status] = (statusCounts[t.status] ?? 0) + 1;
  const totalCost = trials.reduce((a, t) => a + (t.costUsd ?? 0), 0);
  const successes = usable.filter((t) => t.pass).length;
  const infraErrors = trials.filter((t) => t.infraError).length;
  const bopts = { seed: opts.seed, iterations: opts.iterations, alpha: opts.alpha };
  return {
    tasks: groups.size,
    trials: trials.length,
    minTrialsPerTask: minN,
    successes,
    infraErrors,
    infraErrorRate: trials.length ? infraErrors / trials.length : 0,
    pass1: bootstrapCI(rates, bopts),
    passAtK: passAtKOut,
    passHatK: passHatKOut,
    meanScore: bootstrapCI(scores, bopts),
    totalCostUsd: totalCost,
    meanCostUsd: trials.length ? totalCost / trials.length : 0,
    costPerSuccess: successes ? totalCost / successes : Number.POSITIVE_INFINITY,
    meanTurns: usable.length ? mean(usable.map((t) => t.turns)) : 0,
    durationMs: { mean: durations.length ? mean(durations) : 0, p50: durations.length ? percentileOfSorted(durations, 0.5) : 0, p95: durations.length ? percentileOfSorted(durations, 0.95) : 0 },
    statusCounts,
    unfinished: usable.filter((t) => UNFINISHED_STATUSES.has(t.status)).length,
    unfinishedPassed: usable.filter((t) => UNFINISHED_STATUSES.has(t.status) && t.pass).length,
  };
}
