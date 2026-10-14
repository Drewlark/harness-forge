/**
 * Selection topologies: spend extra compute on several candidates and pick one.
 *
 * Evidence (research/08 §2.6, §2.12):
 *  - bestOfN: parallel sampling plus selection is the most dependable use of
 *    extra compute, but only with a good verifier. Claude Opus 4 went
 *    72.5% → 79.4% on SWE-bench Verified; codex-1 went 72.1% → 83.8% with 8
 *    attempts. The gain depends on the oracle gap and on verifier fidelity
 *    (arXiv 2607.17531: +8.14 pts with public tests vs +2.70 with generated
 *    tests). Candidates run in forked environments when `env.fork` exists.
 *    Selection is by verifier score, with an LLM pairwise judge breaking ties.
 *    Low-diversity pools and gameable verifiers are the failure modes.
 *  - tournament: when there is no oracle, relative judgments are more
 *    reliable than absolute scores (AI co-scientist Elo tournament, arXiv
 *    2502.18864). Judges have position and verbosity bias, so the LLM judge
 *    evaluates both orders and treats disagreement as a tie.
 */
import type { Verifier, VerificationResult } from '../autonomy/verifiers.ts';
import { runVerifiers } from '../autonomy/verifiers.ts';
import { extractJson } from '../core/schema.ts';
import type { Environment, ModelProvider, ModelRequest, ModelPricing, RunResult, Usage } from '../core/types.ts';
import { costOf, DEFAULT_PRICING, emptyTotals, textOf, truncateMiddle } from '../core/util.ts';
import { MemoryEnvironment } from '../env/memory.ts';
import {
  addSideUsage,
  adoptFiles,
  baseResult,
  emitProgress,
  forkEnvironment,
  mapConcurrent,
  runBranch,
  syntheticResult,
  worstStatus,
  type BranchResult,
  type RunContext,
  type Runner,
  type TopologyRunner,
} from './runner.ts';

// ---------------------------------------------------------------------------
// Pairwise judging
// ---------------------------------------------------------------------------

export interface PairwiseVerdict {
  winner: 'A' | 'B' | 'tie';
  reason?: string;
  usage?: Usage;
  costUsd?: number;
}

export type PairwiseJudge = (a: string, b: string, input: string, ctx: RunContext) => Promise<PairwiseVerdict>;

export interface PairwiseMatch {
  a: number;
  b: number;
  winner: 'A' | 'B' | 'tie';
  reason?: string;
}

export interface LlmPairwiseJudgeOptions {
  provider: ModelProvider;
  model: string;
  /** What "better" means. */
  rubric?: string;
  /** Judge both orders; disagreement → tie (position-bias control). Default true. */
  bothOrders?: boolean;
  maxTokens?: number;
  maxCandidateChars?: number;
  pricing?: Record<string, ModelPricing>;
}

/** LLM pairwise comparison. Routed through `ctx.parent.generate` when a parent exists (hooks + accounting), else the provider directly with usage recorded to `ctx.pool`. */
export function llmPairwiseJudge(opts: LlmPairwiseJudgeOptions): PairwiseJudge {
  const once = async (first: string, second: string, input: string, ctx: RunContext): Promise<PairwiseVerdict> => {
    const cap = opts.maxCandidateChars ?? 40_000;
    const prompt = [
      `<task>\n${input}\n</task>`,
      `<criteria>\n${opts.rubric ?? 'Which response better accomplishes the task: correctness first, then completeness, then clarity. Length is not quality.'}\n</criteria>`,
      `<response_A>\n${truncateMiddle(first, cap).text}\n</response_A>`,
      `<response_B>\n${truncateMiddle(second, cap).text}\n</response_B>`,
      'Compare the two responses against the criteria. Do not favor a response because of its position or length. Respond with JSON only: {"winner": "A" | "B" | "tie", "reason": "one or two sentences"}.',
    ].join('\n\n');
    const req: ModelRequest = {
      model: opts.model,
      system: [{ text: 'You are an impartial judge comparing two candidate responses. Output JSON only.' }],
      messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      tools: [],
      maxTokens: opts.maxTokens ?? 1000,
      signal: ctx.signal,
    };
    let usage: Usage | undefined;
    let costUsd = 0;
    let text: string;
    if (ctx.parent) {
      const res = await ctx.parent.generate(req, { purpose: 'judge:pairwise', provider: opts.provider });
      text = textOf(res.content);
    } else {
      const res = await opts.provider.generate(req);
      usage = res.usage;
      costUsd = costOf(res.model || opts.model, res.usage, { ...DEFAULT_PRICING, ...(opts.pricing ?? {}) });
      ctx.pool?.recordModel(res.usage, costUsd);
      text = textOf(res.content);
    }
    try {
      const v = extractJson(text) as { winner?: unknown; reason?: unknown };
      const w = String(v.winner ?? '').trim().toUpperCase();
      const winner = w === 'A' ? 'A' : w === 'B' ? 'B' : 'tie';
      return { winner, reason: typeof v.reason === 'string' ? v.reason : undefined, usage, costUsd };
    } catch {
      return { winner: 'tie', reason: `unparseable judge output: ${text.slice(0, 200)}`, usage, costUsd };
    }
  };
  return async (a, b, input, ctx) => {
    const v1 = await once(a, b, input, ctx);
    if (opts.bothOrders === false) return v1;
    const v2raw = await once(b, a, input, ctx);
    const v2 = v2raw.winner === 'A' ? 'B' : v2raw.winner === 'B' ? 'A' : 'tie';
    const usage = v1.usage && v2raw.usage ? sumTwo(v1.usage, v2raw.usage) : (v1.usage ?? v2raw.usage);
    const costUsd = (v1.costUsd ?? 0) + (v2raw.costUsd ?? 0);
    if (v1.winner === v2) return { winner: v1.winner, reason: v1.reason, usage, costUsd };
    return { winner: 'tie', reason: `judge disagreed across orderings (${v1.winner} vs ${v2})`, usage, costUsd };
  };
}

function sumTwo(a: Usage, b: Usage): Usage {
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens, cacheReadTokens: (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0), cacheWriteTokens: (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0) };
}

async function safeJudge(judge: PairwiseJudge, a: string, b: string, input: string, ctx: RunContext): Promise<PairwiseVerdict> {
  try {
    return await judge(a, b, input, ctx);
  } catch (e) {
    if (ctx.signal?.aborted) throw e;
    return { winner: 'tie', reason: `judge failed: ${(e as Error).message}` };
  }
}

// ---------------------------------------------------------------------------
// best-of-N
// ---------------------------------------------------------------------------

export interface Candidate {
  index: number;
  branch: BranchResult;
  env?: Environment;
  /** Completed and runnable through selection. */
  eligible: boolean;
  verification?: VerificationResult[];
  /** Mean verifier score (0..1); -1 when ineligible or unverified. */
  score: number;
  pass: boolean;
}

export type SelectFn = (candidates: Candidate[], ctx: RunContext & { input: string }) => number | Promise<number>;

export interface BestOfNOptions {
  n: number;
  /** One runner sampled n times, or several (e.g. different models) used round-robin. */
  candidate: Runner | Runner[];
  /** Default: 'verifier' when verifiers are given, else 'judge'. */
  select?: 'verifier' | 'judge' | SelectFn;
  verifiers?: Verifier[];
  /** Pairwise judge: selection for 'judge', tie-break for 'verifier'. */
  judge?: PairwiseJudge;
  /**
   * Base environment: forked per candidate, verified in, and the adoption target.
   * Without it, candidates run in whatever environment their runner configures (shared if it is the same one),
   * and verifiers run against an empty MemoryEnvironment: only `finalText`-based verifiers are meaningful then.
   * Pass `env` when verifiers read files or run commands.
   */
  env?: Environment;
  /** Fork `env` per candidate. Default true when `env.fork` exists. */
  envFork?: boolean;
  /** Default n. */
  concurrency?: number;
  /** Per-candidate prompt (e.g. diversity hints). */
  varyPrompt?: (input: string, index: number) => string;
  /** Copy the winner's forked workspace into `env` (true = `adoptFiles`), or a custom merge. Default false. */
  adopt?: boolean | ((winner: Candidate, base: Environment) => Promise<void>);
  /** Dispose non-winning forks. Default true. */
  disposeLosers?: boolean;
}

export interface BestOfNResult extends RunResult {
  topology: 'best-of-n';
  /** Index of the selected candidate, -1 when none was eligible. */
  winner: number;
  candidates: Candidate[];
  scores: number[];
  selection: { method: string; tied?: number[]; matches?: PairwiseMatch[] };
  adopted: boolean;
  winnerEnv?: Environment;
}

/** Sequential king-of-the-hill over `indices`; ties keep the incumbent. */
async function knockout(indices: number[], texts: (i: number) => string, judge: PairwiseJudge, input: string, ctx: RunContext, matches: PairwiseMatch[]): Promise<number> {
  let champ = indices[0];
  for (const challenger of indices.slice(1)) {
    const v = await safeJudge(judge, texts(champ), texts(challenger), input, ctx);
    matches.push({ a: champ, b: challenger, winner: v.winner, reason: v.reason });
    if (v.winner === 'B') champ = challenger;
  }
  return champ;
}

export function bestOfN(opts: BestOfNOptions): TopologyRunner<BestOfNResult> {
  if (opts.n < 1) throw new Error('bestOfN requires n >= 1');
  const runners = Array.isArray(opts.candidate) ? opts.candidate : [opts.candidate];
  if (!runners.length) throw new Error('bestOfN requires a candidate runner');
  const method = opts.select ?? (opts.verifiers?.length ? 'verifier' : opts.judge ? 'judge' : undefined);
  if (!method) throw new Error("bestOfN needs `verifiers` (select: 'verifier'), a `judge`, or a custom select function");
  if (method === 'verifier' && !opts.verifiers?.length) throw new Error("bestOfN select 'verifier' requires `verifiers`");
  if (method === 'judge' && !opts.judge) throw new Error("bestOfN select 'judge' requires `judge`");
  const T = 'best-of-n';

  return async (input, ctx = {}) => {
    const startedAt = Date.now();
    const fork = !!opts.env?.fork && (opts.envFork ?? true);
    if (!opts.env && method === 'verifier') emitProgress(ctx, T, 'degraded', { detail: 'no `env`: verifiers run in an empty MemoryEnvironment, so file/command verifiers cannot see candidate work; pass `env`' });
    if (opts.env && !fork && opts.n > 1) emitProgress(ctx, T, 'degraded', { detail: 'candidates share one environment (no fork); environment-based verification cannot tell them apart' });
    emitProgress(ctx, T, 'start', { n: opts.n, fork, select: typeof method === 'function' ? 'custom' : method });

    // 1. Generate candidates
    const candidates = await mapConcurrent(Array.from({ length: opts.n }, (_, i) => i), opts.concurrency ?? opts.n, async (i): Promise<Candidate> => {
      const prompt = opts.varyPrompt ? opts.varyPrompt(input, i) : input;
      const runner = runners[i % runners.length];
      let env: Environment | undefined = opts.env;
      if (fork) {
        try {
          env = await forkEnvironment(opts.env!, `bon-${i}`);
        } catch (e) {
          const branch: BranchResult = { label: `candidate:${i}`, input: prompt, result: syntheticResult('error', (e as Error).message), text: '', startedAt: Date.now(), durationMs: 0, costUsd: 0 };
          return { index: i, branch, eligible: false, score: -1, pass: false };
        }
      }
      const branch = await runBranch(T, `candidate:${i}`, runner, prompt, ctx, fork ? { env } : {});
      return { index: i, branch, env, eligible: branch.result.status === 'completed', score: -1, pass: false };
    });

    // 2. Score / select
    const eligible = candidates.filter((c) => c.eligible);
    const matches: PairwiseMatch[] = [];
    let winner = -1;
    let tied: number[] | undefined;
    const texts = (i: number) => candidates[i].branch.text;
    if (eligible.length) {
      if (method === 'verifier') {
        for (const c of eligible) {
          const env = c.env ?? opts.env ?? new MemoryEnvironment();
          c.verification = await runVerifiers(opts.verifiers!, { env, finalText: c.branch.text, signal: ctx.signal }, 'all');
          const scores = c.verification.map((v) => v.score ?? (v.pass ? 1 : 0));
          c.score = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
          c.pass = c.verification.every((v) => v.pass);
          emitProgress(ctx, T, 'verified', { index: c.index, score: c.score, pass: c.pass });
        }
        const ranked = [...eligible].sort((a, b) => Number(b.pass) - Number(a.pass) || b.score - a.score || a.index - b.index);
        const top = ranked.filter((c) => c.pass === ranked[0].pass && Math.abs(c.score - ranked[0].score) < 1e-9).map((c) => c.index);
        if (top.length > 1 && opts.judge) {
          tied = top;
          winner = await knockout(top, texts, opts.judge, input, ctx, matches);
        } else winner = top[0];
      } else if (method === 'judge') {
        winner = await knockout(eligible.map((c) => c.index), texts, opts.judge!, input, ctx, matches);
      } else {
        const picked = await method(candidates, { ...ctx, input });
        winner = candidates[picked]?.eligible ? picked : -1;
      }
    }
    emitProgress(ctx, T, 'select', { winner, scores: candidates.map((c) => c.score), tied, matches: matches.length });

    // 3. Adopt winner / clean up forks
    const win = winner >= 0 ? candidates[winner] : undefined;
    let adopted = false;
    if (win && fork && opts.adopt && win.env && opts.env) {
      if (typeof opts.adopt === 'function') await opts.adopt(win, opts.env);
      else await adoptFiles(win.env, opts.env);
      adopted = true;
      emitProgress(ctx, T, 'adopt', { winner, from: win.env.cwd, to: opts.env.cwd });
    }
    if (fork && (opts.disposeLosers ?? true)) {
      await Promise.all(candidates.filter((c) => c.index !== winner && c.env && c.env !== opts.env).map((c) => c.env!.dispose().catch(() => {})));
    }

    const results = candidates.map((c) => c.branch.result);
    let status = win ? (method === 'verifier' && !win.pass ? 'unverified' : 'completed') : worstStatus(results.map((r) => r.status));
    if (!win && status === 'completed') status = 'error';
    emitProgress(ctx, T, 'end', { status, winner });
    return {
      ...baseResult(T, results, startedAt),
      topology: T,
      status,
      finalText: win?.branch.text ?? '',
      output: win?.branch.result.output,
      reason: !win ? 'no candidate completed' : status === 'unverified' ? `best candidate #${winner} did not pass all verifiers (score ${win.score.toFixed(2)})` : undefined,
      winner,
      candidates,
      scores: candidates.map((c) => c.score),
      selection: { method: typeof method === 'function' ? 'custom' : method, ...(tied ? { tied } : {}), ...(matches.length ? { matches } : {}) },
      adopted,
      winnerEnv: win?.env,
    };
  };
}

// ---------------------------------------------------------------------------
// tournament
// ---------------------------------------------------------------------------

export interface TournamentOptions {
  /** Fixed texts, runners (run with the input), or a generator of texts. */
  candidates: Array<string | Runner> | ((input: string) => string[] | Promise<string[]>);
  judge: PairwiseJudge;
  /** Default 'round-robin' for ≤ 8 candidates, else 'swiss'. */
  pairing?: 'round-robin' | 'swiss';
  /** Swiss rounds. Default ceil(log2(n)) + 1. */
  swissRounds?: number;
  /** Elo K-factor. Default 32. */
  k?: number;
  /** Concurrent runner candidates / judge calls within a round. Default 4. */
  concurrency?: number;
}

export interface TournamentEntry {
  index: number;
  text: string;
  rating: number;
  wins: number;
  losses: number;
  ties: number;
  branch?: BranchResult;
}

export interface TournamentResult extends RunResult {
  topology: 'tournament';
  /** Best first. Only candidates that produced text. */
  ranking: TournamentEntry[];
  matches: PairwiseMatch[];
  winner: number;
}

export function tournament(opts: TournamentOptions): TopologyRunner<TournamentResult> {
  const T = 'tournament';
  const K = opts.k ?? 32;
  const conc = opts.concurrency ?? 4;
  return async (input, ctx = {}) => {
    const startedAt = Date.now();
    const entries: TournamentEntry[] = [];
    const branchResults: RunResult[] = [];
    const side = { usage: emptyTotals() };

    if (typeof opts.candidates === 'function') {
      (await opts.candidates(input)).forEach((text, index) => entries.push({ index, text, rating: 1000, wins: 0, losses: 0, ties: 0 }));
    } else {
      const list = opts.candidates;
      const made = await mapConcurrent(list, conc, async (c, index) => {
        if (typeof c === 'string') return { index, text: c } as { index: number; text: string; branch?: BranchResult };
        const branch = await runBranch(T, `candidate:${index}`, c, input, ctx);
        branchResults.push(branch.result);
        return { index, text: branch.result.status === 'completed' ? branch.text : '', branch };
      });
      for (const m of made) if (m.text) entries.push({ ...m, rating: 1000, wins: 0, losses: 0, ties: 0 });
    }

    const matches: PairwiseMatch[] = [];
    const byIndex = new Map(entries.map((e) => [e.index, e]));
    const play = async (pairs: Array<[number, number]>) => {
      const verdicts = await mapConcurrent(pairs, conc, async ([a, b]) => {
        const v = await safeJudge(opts.judge, byIndex.get(a)!.text, byIndex.get(b)!.text, input, ctx);
        addSideUsage(side.usage, v.usage, v.costUsd);
        return v;
      });
      // Apply Elo updates in a fixed order so results are deterministic given the verdicts.
      pairs.forEach(([a, b], i) => {
        const v = verdicts[i];
        const A = byIndex.get(a)!;
        const B = byIndex.get(b)!;
        const expectedA = 1 / (1 + 10 ** ((B.rating - A.rating) / 400));
        const scoreA = v.winner === 'A' ? 1 : v.winner === 'B' ? 0 : 0.5;
        A.rating += K * (scoreA - expectedA);
        B.rating += K * (1 - scoreA - (1 - expectedA));
        if (v.winner === 'A') {
          A.wins++;
          B.losses++;
        } else if (v.winner === 'B') {
          B.wins++;
          A.losses++;
        } else {
          A.ties++;
          B.ties++;
        }
        matches.push({ a, b, winner: v.winner, reason: v.reason });
      });
    };

    const idx = entries.map((e) => e.index);
    const mode = opts.pairing ?? (idx.length <= 8 ? 'round-robin' : 'swiss');
    if (idx.length > 1) {
      if (mode === 'round-robin') {
        const pairs: Array<[number, number]> = [];
        // Alternate presentation order to spread position bias.
        for (let i = 0; i < idx.length; i++) for (let j = i + 1; j < idx.length; j++) pairs.push((i + j) % 2 ? [idx[j], idx[i]] : [idx[i], idx[j]]);
        await play(pairs);
      } else {
        const rounds = opts.swissRounds ?? Math.ceil(Math.log2(idx.length)) + 1;
        const played = new Set<string>();
        for (let r = 0; r < rounds; r++) {
          if (ctx.signal?.aborted) break;
          const order = [...entries].sort((x, y) => y.rating - x.rating || x.index - y.index).map((e) => e.index);
          const pairs: Array<[number, number]> = [];
          const used = new Set<number>();
          for (const a of order) {
            if (used.has(a)) continue;
            const b = order.find((c) => c !== a && !used.has(c) && !played.has(`${Math.min(a, c)}:${Math.max(a, c)}`));
            if (b === undefined) continue;
            used.add(a).add(b);
            played.add(`${Math.min(a, b)}:${Math.max(a, b)}`);
            pairs.push(r % 2 ? [b, a] : [a, b]);
          }
          if (!pairs.length) break;
          await play(pairs);
          emitProgress(ctx, T, 'round', { round: r + 1, pairs: pairs.length });
        }
      }
    }

    const ranking = [...entries].sort((x, y) => y.rating - x.rating || y.wins - x.wins || x.index - y.index);
    const top = ranking[0];
    const base = baseResult(T, branchResults, startedAt);
    const usage = base.usage;
    for (const k of ['inputTokens', 'outputTokens', 'costUsd', 'modelCalls'] as const) usage[k] += side.usage[k];
    emitProgress(ctx, T, 'end', { winner: top?.index ?? -1, matches: matches.length });
    return {
      ...base,
      usage,
      topology: T,
      status: top ? 'completed' : branchResults.length ? worstStatus(branchResults.map((r) => r.status)) : 'error',
      finalText: top?.text ?? '',
      reason: top ? undefined : 'no candidate produced text',
      ranking,
      matches,
      winner: top?.index ?? -1,
    };
  };
}
