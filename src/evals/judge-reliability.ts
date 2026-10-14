/**
 * Judge reliability: measure an LLM judge before trusting its verdicts.
 *
 * Every selection topology (bestOfN, tournament), rubric grader and
 * evaluator-optimizer loop in this library is only as good as the judge
 * behind it. This module audits a judge against itself and, when there is
 * one, against a human reference.
 *
 * Evidence:
 *  - Position bias: judges prefer one slot independent of content (Zheng et
 *    al. 2023, MT-Bench, arXiv 2306.05685; Shi et al. 2024, arXiv
 *    2406.07791). Measure it by judging every pair in both orders: the
 *    flip rate and the first-slot preference (sign-tested) are the figures.
 *    `llmPairwiseJudge` hides this by default (`bothOrders: true` turns
 *    disagreement into a tie), so audit a judge built with `bothOrders: false`.
 *  - Self-consistency over orderings: an N-way ranking asked in each
 *    rotation should come back the same. The share of items whose ranking
 *    changes with rotation is a cheap noise floor that needs no labels.
 *  - Transitivity: a judge with a latent quality scale makes few circular
 *    triads (A>B, B>C, C>A). Kendall & Babington Smith's count, against the
 *    maximum, gives a coefficient of consistency.
 *  - Aggregation: pairwise wins are fitted with Bradley–Terry (MM
 *    algorithm, Hunter 2004) and compared to a reference by Spearman's rho
 *    with an item-bootstrap CI. On small sets (n < 30) the CI is wide;
 *    report it rather than the point estimate.
 *  - Field experience: in an LLM research market built on this library, a
 *    judge forced to pick between near-identical forks still picked, and
 *    scores clustered around the middle of the scale. Both show up here as
 *    a high flip rate and low rotation stability.
 */
import type { PairwiseJudge } from '../orchestration/selection.ts';
import type { RunContext } from '../orchestration/runner.ts';
import { bootstrapCI, mulberry32, signTest, type Estimate } from './stats.ts';

export type Verdict = 'A' | 'B' | 'tie';

/** Compare two items; 'A' means the first argument wins. Must not apply its own order-swapping. */
export type CompareFn = (first: string, second: string) => Promise<Verdict>;

/**
 * Rank items best-first; returns a permutation of the given ids, or null when the judge gave no
 * usable answer (unparseable, wrong ids, or out of output). A judge that cannot answer in format
 * is itself a reliability problem, so audits count these instead of failing.
 */
export type RankFn = (ids: readonly string[]) => Promise<string[] | null>;

export interface Comparison {
  winner: string;
  loser: string;
}

/**
 * Adapt a library `PairwiseJudge` for auditing. Build the judge with
 * `bothOrders: false`: the default both-orders judge already converts
 * order disagreement into ties, which would make the audit measure the
 * mitigation rather than the model.
 */
export function compareWith(judge: PairwiseJudge, input: string, ctx: RunContext = {}): CompareFn {
  return async (first, second) => (await judge(first, second, input, ctx)).winner;
}

// ---------------------------------------------------------------------------
// Rank statistics
// ---------------------------------------------------------------------------

/** Fractional ranks (0-based), ties get the mean of the ranks they span. */
export function fractionalRanks(values: readonly number[]): number[] {
  const order = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++;
    for (let k = i; k <= j; k++) ranks[order[k][1]] = (i + j) / 2;
    i = j + 1;
  }
  return ranks;
}

/** Spearman's rho (Pearson on fractional ranks). NaN when either side is constant or n < 2. */
export function spearman(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) throw new Error(`spearman: length mismatch (${a.length} vs ${b.length})`);
  const n = a.length;
  if (n < 2) return Number.NaN;
  const x = fractionalRanks(a);
  const y = fractionalRanks(b);
  const mx = x.reduce((s, v) => s + v, 0) / n;
  const my = y.reduce((s, v) => s + v, 0) / n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    cov += (x[i] - mx) * (y[i] - my);
    vx += (x[i] - mx) ** 2;
    vy += (y[i] - my) ** 2;
  }
  return vx && vy ? cov / Math.sqrt(vx * vy) : Number.NaN;
}

/** Spearman's rho with a percentile bootstrap CI over items (pairs resampled together). */
export function spearmanCI(a: readonly number[], b: readonly number[], opts: { iterations?: number; alpha?: number; seed?: number } = {}): Estimate {
  const n = a.length;
  const estimate = spearman(a, b);
  if (n < 3) return { estimate, lower: Number.NaN, upper: Number.NaN, n };
  const iters = opts.iterations ?? 2000;
  const alpha = opts.alpha ?? 0.05;
  const rand = mulberry32(opts.seed ?? 1);
  const stats: number[] = [];
  const xa = new Array<number>(n);
  const xb = new Array<number>(n);
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < n; i++) {
      const k = Math.floor(rand() * n);
      xa[i] = a[k];
      xb[i] = b[k];
    }
    const r = spearman(xa, xb);
    if (!Number.isNaN(r)) stats.push(r);
  }
  stats.sort((p, q) => p - q);
  const pick = (q: number) => (stats.length ? stats[Math.min(stats.length - 1, Math.max(0, Math.floor(q * stats.length)))] : Number.NaN);
  return { estimate, lower: pick(alpha / 2), upper: pick(1 - alpha / 2), n };
}

/** Cohen's kappa for two raters' categorical labels on the same items. */
export function cohensKappa(a: readonly string[], b: readonly string[]): number {
  if (a.length !== b.length) throw new Error(`cohensKappa: length mismatch (${a.length} vs ${b.length})`);
  const n = a.length;
  if (!n) return Number.NaN;
  const ca = new Map<string, number>();
  const cb = new Map<string, number>();
  let agree = 0;
  for (let i = 0; i < n; i++) {
    if (a[i] === b[i]) agree++;
    ca.set(a[i], (ca.get(a[i]) ?? 0) + 1);
    cb.set(b[i], (cb.get(b[i]) ?? 0) + 1);
  }
  const po = agree / n;
  let pe = 0;
  for (const [k, v] of ca) pe += (v / n) * ((cb.get(k) ?? 0) / n);
  return pe === 1 ? (po === 1 ? 1 : Number.NaN) : (po - pe) / (1 - pe);
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

/** Expand best-first orderings into all implied pairwise comparisons. */
export function comparisonsFromOrders(orders: readonly (readonly string[])[]): Comparison[] {
  const out: Comparison[] = [];
  for (const o of orders) for (let i = 0; i < o.length; i++) for (let j = i + 1; j < o.length; j++) out.push({ winner: o[i], loser: o[j] });
  return out;
}

export interface BradleyTerryOptions {
  /**
   * Pseudo-games against a virtual opponent of strength 1, one won and one
   * lost per item. Keeps undefeated and winless items finite. Default 1.
   */
  prior?: number;
  iterations?: number;
  /** Item ids to include even if they appear in no comparison. */
  items?: readonly string[];
}

/**
 * Bradley–Terry log-strengths by the MM algorithm (Hunter 2004), normalised
 * to geometric mean 1 (so log-strengths sum to 0). Ties are not modelled;
 * drop them or count them as half a win each way before calling.
 */
export function bradleyTerry(comparisons: readonly Comparison[], opts: BradleyTerryOptions = {}): Record<string, number> {
  const ids = [...new Set([...(opts.items ?? []), ...comparisons.flatMap((c) => [c.winner, c.loser])])];
  const idx = new Map(ids.map((id, i) => [id, i]));
  const n = ids.length;
  const wins = new Array<number>(n).fill(0);
  const games = ids.map(() => new Map<number, number>());
  for (const c of comparisons) {
    const w = idx.get(c.winner)!;
    const l = idx.get(c.loser)!;
    if (w === l) continue;
    wins[w]++;
    games[w].set(l, (games[w].get(l) ?? 0) + 1);
    games[l].set(w, (games[l].get(w) ?? 0) + 1);
  }
  const prior = opts.prior ?? 1;
  let s = new Array<number>(n).fill(1);
  for (let it = 0; it < (opts.iterations ?? 500); it++) {
    const next = s.map((si, i) => {
      let denom = (2 * prior) / (si + 1);
      for (const [j, g] of games[i]) denom += g / (si + s[j]);
      return (wins[i] + prior) / denom;
    });
    const g = Math.exp(next.reduce((acc, v) => acc + Math.log(v), 0) / n);
    const normalised = next.map((v) => v / g);
    const delta = normalised.reduce((m, v, i) => Math.max(m, Math.abs(Math.log(v) - Math.log(s[i]))), 0);
    s = normalised;
    if (delta < 1e-10) break;
  }
  return Object.fromEntries(ids.map((id, i) => [id, Math.log(s[i])]));
}

/**
 * Circular triads (A>B>C>A) in the tournament of pairwise majorities.
 * Pairs that tie or were never compared are skipped, so `rate` is over
 * fully decided triples. Kendall & Babington Smith's coefficient of
 * consistency zeta = 1 − d / d_max is given only when every pair was decided
 * (d_max = (n³−n)/24 for odd n, (n³−4n)/24 for even n); otherwise NaN.
 */
export function circularTriads(comparisons: readonly Comparison[]): { triads: number; triples: number; rate: number; zeta: number; examples: [string, string, string][] } {
  const net = new Map<string, number>();
  const key = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);
  const ids = new Set<string>();
  for (const c of comparisons) {
    ids.add(c.winner);
    ids.add(c.loser);
    const k = key(c.winner, c.loser);
    net.set(k, (net.get(k) ?? 0) + (c.winner < c.loser ? 1 : -1));
  }
  const beats = (a: string, b: string): boolean | undefined => {
    const v = net.get(key(a, b));
    if (!v) return undefined;
    return a < b ? v > 0 : v < 0;
  };
  const list = [...ids].sort();
  let triads = 0;
  let triples = 0;
  const examples: [string, string, string][] = [];
  for (let i = 0; i < list.length; i++)
    for (let j = i + 1; j < list.length; j++)
      for (let k = j + 1; k < list.length; k++) {
        const [a, b, c] = [list[i], list[j], list[k]];
        const ab = beats(a, b);
        const bc = beats(b, c);
        const ca = beats(c, a);
        if (ab === undefined || bc === undefined || ca === undefined) continue;
        triples++;
        if (ab === bc && bc === ca) {
          triads++;
          if (examples.length < 5) examples.push(ab ? [a, b, c] : [a, c, b]);
        }
      }
  const n = list.length;
  const complete = n >= 3 && triples === (n * (n - 1) * (n - 2)) / 6;
  const maxTriads = n % 2 ? (n ** 3 - n) / 24 : (n ** 3 - 4 * n) / 24;
  return { triads, triples, rate: triples ? triads / triples : Number.NaN, zeta: complete ? 1 - triads / maxTriads : Number.NaN, examples };
}

// ---------------------------------------------------------------------------
// Audits that call the judge
// ---------------------------------------------------------------------------

export interface PositionBiasReport {
  pairs: number;
  /** Pairs where the verdict named the same item in both orders (ties in both count as consistent). */
  consistent: number;
  /** Share of pairs whose winner changed when the order was swapped. */
  flipRate: number;
  /** Of decisive single readings, the share that picked the first slot. 0.5 is unbiased. */
  firstSlotRate: number;
  /** Two-sided sign-test p-value for firstSlotRate ≠ 0.5 over decisive readings. */
  firstSlotP: number;
  ties: number;
  /** Per-pair detail, in input order. */
  rows: { a: string; b: string; ab: Verdict; ba: Verdict; consistent: boolean }[];
}

/**
 * Judge every pair in both orders. `items` maps id → text so verdicts can be
 * reported by id. Runs at most `concurrency` judge calls at once (default 4).
 */
export async function positionBiasAudit(compare: CompareFn, pairs: readonly (readonly [string, string])[], items: Readonly<Record<string, string>>, opts: { concurrency?: number } = {}): Promise<PositionBiasReport> {
  const text = (id: string) => {
    const t = items[id];
    if (t === undefined) throw new Error(`positionBiasAudit: no text for item "${id}"`);
    return t;
  };
  const rows = await mapLimited(pairs, opts.concurrency ?? 4, async ([a, b]) => {
    const [ab, ba] = await Promise.all([compare(text(a), text(b)), compare(text(b), text(a))]);
    // In the swapped reading 'A' means b won.
    const winnerAb = ab === 'A' ? a : ab === 'B' ? b : 'tie';
    const winnerBa = ba === 'A' ? b : ba === 'B' ? a : 'tie';
    return { a, b, ab, ba, consistent: winnerAb === winnerBa };
  });
  let first = 0;
  let second = 0;
  let ties = 0;
  for (const r of rows)
    for (const v of [r.ab, r.ba]) {
      if (v === 'A') first++;
      else if (v === 'B') second++;
      else ties++;
    }
  const consistent = rows.filter((r) => r.consistent).length;
  return {
    pairs: rows.length,
    consistent,
    flipRate: rows.length ? 1 - consistent / rows.length : Number.NaN,
    firstSlotRate: first + second ? first / (first + second) : Number.NaN,
    firstSlotP: signTest(first, second),
    ties,
    rows,
  };
}

/** The pairwise wins implied by a position-bias audit, counting only pairs that agreed across orders. */
export function comparisonsFromAudit(report: PositionBiasReport): Comparison[] {
  const out: Comparison[] = [];
  for (const r of report.rows) {
    if (!r.consistent || r.ab === 'tie') continue;
    out.push(r.ab === 'A' ? { winner: r.a, loser: r.b } : { winner: r.b, loser: r.a });
  }
  return out;
}

export interface RotationReport {
  groups: number;
  /** Histogram: number of distinct orderings returned across rotations → count of groups. 1 = fully stable. */
  distinctOrders: Record<number, number>;
  /** Readings where the judge returned no usable ranking (null, or not a permutation of the shown ids). */
  unanswered: number;
  /** Groups with fewer than two answered readings; excluded from `distinctOrders` and `stableRate`. */
  undetermined: number;
  /** Share of groups ranked identically in every rotation. */
  stableRate: number;
  /** For each presentation slot, the share of readings whose top pick sat in that slot. Uniform is unbiased. */
  topPickBySlot: number[];
  /** Every reading, best-first, keyed by group index. */
  readings: string[][][];
}

/**
 * Ask the judge to rank each group once per cyclic rotation of its
 * presentation order (k rotations for k items). A judge that reads content
 * returns the same order every time.
 */
export async function rotationStability(rank: RankFn, groups: readonly (readonly string[])[], opts: { concurrency?: number } = {}): Promise<RotationReport> {
  const jobs = groups.flatMap((g, gi) => g.map((_, r) => ({ gi, shown: [...g.slice(r), ...g.slice(0, r)] })));
  const raw = await mapLimited(jobs, opts.concurrency ?? 4, async (j) => {
    const order = await rank(j.shown);
    const want = [...j.shown].sort().join('\u0000');
    return { ...j, order: order && [...order].sort().join('\u0000') === want ? order : null };
  });
  const results = raw.filter((r): r is typeof r & { order: string[] } => r.order !== null);
  const readings: string[][][] = groups.map(() => []);
  const width = Math.max(0, ...groups.map((g) => g.length));
  const slotHits = new Array<number>(width).fill(0);
  for (const r of results) {
    readings[r.gi].push(r.order);
    slotHits[r.shown.indexOf(r.order[0])]++;
  }
  const distinctOrders: Record<number, number> = {};
  let stable = 0;
  let determined = 0;
  for (const rs of readings) {
    if (rs.length < 2) continue;
    determined++;
    const d = new Set(rs.map((o) => o.join('\u0000'))).size;
    distinctOrders[d] = (distinctOrders[d] ?? 0) + 1;
    if (d === 1) stable++;
  }
  return {
    groups: groups.length,
    distinctOrders,
    unanswered: raw.length - results.length,
    undetermined: groups.length - determined,
    stableRate: determined ? stable / determined : Number.NaN,
    topPickBySlot: slotHits.map((h) => (results.length ? h / results.length : Number.NaN)),
    readings,
  };
}

export interface ReferenceAgreement {
  /** Spearman between judge and reference Bradley–Terry strengths over shared items, with bootstrap CI. */
  rho: Estimate;
  /** Share of judge readings whose top pick matches the reference ordering of that group. */
  topPick: number;
  /** Share of judge readings that match the reference ordering exactly. */
  fullOrder: number;
  /** Chance levels for groups of the observed size: 1/k and 1/k!. */
  chance: { topPick: number; fullOrder: number };
  readings: number;
}

/**
 * Agreement with a reference ranker (usually a human) over the same groups.
 * `judge[g]` holds one or more best-first readings of group g; `reference[g]`
 * holds the reference order for g, or undefined if the reference skipped it.
 */
export function agreementWithReference(judge: readonly (readonly (readonly string[])[])[], reference: readonly (readonly string[] | undefined)[], opts: { iterations?: number; seed?: number } = {}): ReferenceAgreement {
  const sj = bradleyTerry(comparisonsFromOrders(judge.flat()));
  const sr = bradleyTerry(comparisonsFromOrders(reference.filter((r): r is readonly string[] => !!r)));
  const shared = Object.keys(sr).filter((id) => id in sj);
  const rho = spearmanCI(
    shared.map((id) => sr[id]),
    shared.map((id) => sj[id]),
    opts,
  );
  let readings = 0;
  let top = 0;
  let full = 0;
  let k = 0;
  judge.forEach((rs, g) => {
    const ref = reference[g];
    if (!ref) return;
    k = Math.max(k, ref.length);
    for (const o of rs) {
      readings++;
      if (o[0] === ref[0]) top++;
      if (o.length === ref.length && o.every((id, i) => id === ref[i])) full++;
    }
  });
  let fact = 1;
  for (let i = 2; i <= k; i++) fact *= i;
  return {
    rho,
    topPick: readings ? top / readings : Number.NaN,
    fullOrder: readings ? full / readings : Number.NaN,
    chance: { topPick: k ? 1 / k : Number.NaN, fullOrder: k ? 1 / fact : Number.NaN },
    readings,
  };
}

/** Score-based judges: Spearman of judge scores against reference scores, with CI. Items missing from either side are dropped. */
export function scoreAgreement(judge: Readonly<Record<string, number>>, reference: Readonly<Record<string, number>>, opts: { iterations?: number; seed?: number } = {}): Estimate {
  const ids = Object.keys(reference).filter((id) => Number.isFinite(judge[id]) && Number.isFinite(reference[id]));
  return spearmanCI(
    ids.map((id) => reference[id]),
    ids.map((id) => judge[id]),
    opts,
  );
}

/** How much of the scale a numeric judge uses: a judge that gives everything 4–6 cannot rank. */
export function scaleUse(scores: readonly number[], lo = 0, hi = 10): { distinct: number; iqr: number; rangeUsed: number; sd: number } {
  if (!scores.length) return { distinct: 0, iqr: Number.NaN, rangeUsed: Number.NaN, sd: Number.NaN };
  const s = [...scores].sort((a, b) => a - b);
  const q = (p: number) => {
    const pos = (s.length - 1) * p;
    const f = Math.floor(pos);
    return s[f] + (s[Math.ceil(pos)] - s[f]) * (pos - f);
  };
  const m = s.reduce((a, v) => a + v, 0) / s.length;
  const sd = Math.sqrt(s.reduce((a, v) => a + (v - m) ** 2, 0) / Math.max(1, s.length - 1));
  return { distinct: new Set(s).size, iqr: q(0.75) - q(0.25), rangeUsed: (s[s.length - 1] - s[0]) / (hi - lo), sd };
}

/** Bootstrap CI of a judge's first-slot rate from per-reading 0/1 outcomes, for reports. */
export function firstSlotCI(report: PositionBiasReport, opts: { seed?: number } = {}): Estimate {
  const xs: number[] = [];
  for (const r of report.rows) for (const v of [r.ab, r.ba]) if (v !== 'tie') xs.push(v === 'A' ? 1 : 0);
  return bootstrapCI(xs, { seed: opts.seed ?? 7 });
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

export interface JudgeAudit {
  judge: string;
  position?: PositionBiasReport;
  rotation?: RotationReport;
  transitivity?: ReturnType<typeof circularTriads>;
  reference?: ReferenceAgreement;
}

const pct = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(0)}%` : 'n/a');
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : 'n/a');

export function renderJudgeAuditMarkdown(a: JudgeAudit): string {
  const lines = [`## Judge audit: ${a.judge}`, ''];
  if (a.position) {
    const p = a.position;
    const ci = firstSlotCI(p);
    lines.push(
      `**Position bias** (${p.pairs} pairs, each judged in both orders)`,
      `- flip rate: ${pct(p.flipRate)} (${p.pairs - p.consistent}/${p.pairs} pairs changed winner when swapped)`,
      `- first-slot preference: ${pct(p.firstSlotRate)} [95% ${pct(ci.lower)}, ${pct(ci.upper)}] of decisive readings, sign test p = ${p.firstSlotP.toPrecision(2)}; ${p.ties} tie readings`,
      '',
    );
  }
  if (a.rotation) {
    const r = a.rotation;
    lines.push(
      `**Rotation stability** (${r.groups} groups, every cyclic rotation)`,
      `- identical in every rotation: ${pct(r.stableRate)}; distinct orders per group: ${JSON.stringify(r.distinctOrders)}`,
      ...(r.unanswered ? [`- unanswered readings (no usable ranking): ${r.unanswered}; groups with < 2 answers excluded: ${r.undetermined}`] : []),
      `- top pick by presentation slot: ${r.topPickBySlot.map(pct).join(' / ')} (uniform = ${pct(1 / Math.max(1, r.topPickBySlot.length))} each)`,
      '',
    );
  }
  if (a.transitivity) {
    const t = a.transitivity;
    lines.push(`**Transitivity**: ${t.triads} circular triads in ${t.triples} decided triples (${pct(t.rate)}${Number.isFinite(t.zeta) ? `; Kendall ζ = ${f2(t.zeta)}` : ''})${t.examples.length ? `; e.g. ${t.examples[0].join(' > ')} > ${t.examples[0][0]}` : ''}`, '');
  }
  if (a.reference) {
    const g = a.reference;
    lines.push(
      `**Agreement with reference** (${g.readings} readings)`,
      `- Spearman ρ (Bradley–Terry strengths): ${f2(g.rho.estimate)} [95% ${f2(g.rho.lower)}, ${f2(g.rho.upper)}], n = ${g.rho.n} items`,
      `- same top pick: ${pct(g.topPick)} (chance ${pct(g.chance.topPick)}); same full order: ${pct(g.fullOrder)} (chance ${pct(g.chance.fullOrder)})`,
      '',
    );
  }
  return lines.join('\n');
}

async function mapLimited<T, R>(xs: readonly T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(xs.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, xs.length)) }, async () => {
    while (next < xs.length) {
      const i = next++;
      out[i] = await fn(xs[i]);
    }
  });
  await Promise.all(workers);
  return out;
}
