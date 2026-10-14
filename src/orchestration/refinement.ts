/**
 * Refinement topologies: improve an answer through external feedback or critique.
 *
 * Evidence (research/08 §2.7, §2.8):
 *  - evaluatorOptimizer: the gain comes from a separate, fresh-context evaluator
 *    grounded in real checks. Anthropic's GAN-style harness turned a broken $9
 *    solo run into a working $200 build. Devin Review finds ~2 bugs per PR
 *    without shared context. Self-correction without external feedback does
 *    not reliably help (arXiv 2310.01798). The loop keeps the BEST-scoring
 *    round, not the last, because later "fixes" can regress, and restores the
 *    environment to that round's snapshot when possible.
 *  - debate: across 7 benchmarks, majority voting explains most of debate's
 *    gains, and debate alone is a martingale over beliefs (arXiv 2508.17536).
 *    Budget-matched single agents beat it on multi-hop QA (arXiv 2604.02460).
 *    Use it for hypotheses that can be tested against the environment. The
 *    critique prompt asks for corrective updates rather than conformity, and
 *    'majority' judging is built in.
 */
import type { Verifier, VerificationResult } from '../autonomy/verifiers.ts';
import { runVerifiers } from '../autonomy/verifiers.ts';
import { extractJson } from '../core/schema.ts';
import type { Environment, RunResult } from '../core/types.ts';
import { truncateMiddle } from '../core/util.ts';
import { MemoryEnvironment } from '../env/memory.ts';
import { EVALUATOR_SKEPTICISM } from '../prompts/library.ts';
import {
  baseResult,
  emitProgress,
  mapConcurrent,
  outputText,
  runBranch,
  worstStatus,
  type BranchResult,
  type Runner,
  type TopologyRunner,
} from './runner.ts';

// ---------------------------------------------------------------------------
// evaluator–optimizer
// ---------------------------------------------------------------------------

export interface Evaluation {
  score: number;
  pass: boolean;
  feedback: string;
}

export interface RoundRecord {
  round: number;
  branch: BranchResult;
  evaluation: Evaluation;
  evaluatorBranch?: BranchResult;
  verification?: VerificationResult[];
  snapshot?: string;
}

export interface EvaluatorOptimizerOptions {
  generator: Runner;
  /** A Verifier (programmatic checks, LLM judge verifier) or a fresh-context evaluator Runner returning {score, pass, feedback} JSON. */
  evaluator: Verifier | Runner;
  /** Default 3. */
  maxRounds?: number;
  /** Return the best-scoring round rather than the last. Default true. */
  keepBest?: boolean;
  /** Pass additionally requires score >= threshold. */
  threshold?: number;
  /** Stop after this many consecutive rounds without a better score. */
  patience?: number;
  /** Environment for Verifier evaluators; snapshotted per round so the best round can be restored. */
  env?: Environment;
  /** Criteria for a Runner evaluator. */
  rubric?: string;
  revisePrompt?: (a: { input: string; previous: RoundRecord; best: RoundRecord; round: number }) => string;
  evaluatePrompt?: (a: { input: string; candidate: string; rubric?: string; round: number }) => string;
}

export interface EvaluatorOptimizerResult extends RunResult {
  topology: 'evaluator-optimizer';
  rounds: RoundRecord[];
  best: RoundRecord | null;
  /** Snapshot restored into `env` because the best round was not the last. */
  restoredSnapshot?: string;
}

function isVerifier(x: Verifier | Runner): x is Verifier {
  return typeof x === 'object' && x !== null && typeof (x as Verifier).verify === 'function';
}

export function parseEvaluation(result: RunResult, threshold = 0.8): Evaluation {
  let v: unknown = result.output;
  if (v === undefined) {
    try {
      v = extractJson(result.finalText);
    } catch {
      return { score: 0, pass: false, feedback: `Evaluator output was not JSON: ${truncateMiddle(result.finalText, 500).text}` };
    }
  }
  const o = (v ?? {}) as { score?: unknown; pass?: unknown; feedback?: unknown; issues?: unknown };
  const score = typeof o.score === 'number' && Number.isFinite(o.score) ? Math.min(1, Math.max(0, o.score)) : 0;
  const pass = typeof o.pass === 'boolean' ? o.pass : score >= threshold;
  const issues = Array.isArray(o.issues) ? o.issues.map((i) => `- ${String(i)}`).join('\n') : '';
  const feedback = [typeof o.feedback === 'string' ? o.feedback : '', issues].filter(Boolean).join('\n') || (pass ? 'approved' : 'no feedback given');
  return { score, pass, feedback };
}

function defaultEvaluatePrompt(a: { input: string; candidate: string; rubric?: string; round: number }): string {
  return [
    EVALUATOR_SKEPTICISM.text,
    `<task>\n${a.input}\n</task>`,
    a.rubric ? `<criteria>\n${a.rubric}\n</criteria>` : '',
    `<candidate>\n${a.candidate}\n</candidate>`,
    'Grade the candidate against the task and criteria. Respond with JSON only: {"score": number 0..1, "pass": boolean, "feedback": "specific, actionable problems to fix (empty if none)"}.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function defaultRevisePrompt(a: { input: string; previous: RoundRecord; best: RoundRecord; round: number }): string {
  return [
    `<task>\n${a.input}\n</task>`,
    `<previous_attempt round="${a.previous.round}" score="${a.previous.evaluation.score.toFixed(2)}">\n${a.previous.branch.text}\n</previous_attempt>`,
    `<evaluator_feedback>\n${a.previous.evaluation.feedback}\n</evaluator_feedback>`,
    a.best !== a.previous ? `Note: round ${a.best.round} scored higher (${a.best.evaluation.score.toFixed(2)}); do not lose what worked there.` : '',
    'Produce an improved, complete version that addresses every point of the feedback without regressing anything that already worked.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function evaluatorOptimizer(opts: EvaluatorOptimizerOptions): TopologyRunner<EvaluatorOptimizerResult> {
  const T = 'evaluator-optimizer';
  const maxRounds = Math.max(1, opts.maxRounds ?? 3);
  const keepBest = opts.keepBest ?? true;
  // Rank by (pass, generation completed, score); ties keep the earlier round.
  const rank = (r: RoundRecord) => [Number(r.evaluation.pass), Number(r.branch.result.status === 'completed'), r.evaluation.score];
  const better = (a: RoundRecord, b: RoundRecord | null) => {
    if (!b) return true;
    const [x, y] = [rank(a), rank(b)];
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
    return false;
  };

  return async (input, ctx = {}) => {
    const startedAt = Date.now();
    const rounds: RoundRecord[] = [];
    let best: RoundRecord | null = null;
    let sinceImprovement = 0;
    emitProgress(ctx, T, 'start', { maxRounds, keepBest });

    for (let round = 1; round <= maxRounds; round++) {
      const prev = rounds[rounds.length - 1];
      const prompt = !prev ? input : (opts.revisePrompt ?? defaultRevisePrompt)({ input, previous: prev, best: best ?? prev, round });
      const branch = await runBranch(T, `generate:${round}`, opts.generator, prompt, ctx);
      const rec: RoundRecord = { round, branch, evaluation: { score: 0, pass: false, feedback: '' } };
      if (branch.result.status !== 'completed') {
        rec.evaluation = { score: 0, pass: false, feedback: `Generation ended with status ${branch.result.status}: ${branch.result.reason ?? ''}` };
      } else if (isVerifier(opts.evaluator)) {
        const env = opts.env ?? new MemoryEnvironment();
        const [v] = await runVerifiers([opts.evaluator], { env, finalText: branch.text, signal: ctx.signal }, 'all');
        rec.verification = [v];
        rec.evaluation = { score: v.score ?? (v.pass ? 1 : 0), pass: v.pass, feedback: v.feedback };
      } else {
        const evalPrompt = (opts.evaluatePrompt ?? defaultEvaluatePrompt)({ input, candidate: branch.text, rubric: opts.rubric, round });
        rec.evaluatorBranch = await runBranch(T, `evaluate:${round}`, opts.evaluator, evalPrompt, ctx);
        rec.evaluation =
          rec.evaluatorBranch.result.status === 'completed'
            ? parseEvaluation(rec.evaluatorBranch.result, opts.threshold ?? 0.8)
            : { score: 0, pass: false, feedback: `Evaluator ended with status ${rec.evaluatorBranch.result.status}` };
      }
      if (opts.threshold !== undefined && rec.evaluation.score < opts.threshold) rec.evaluation.pass = false;
      if (keepBest && opts.env?.snapshot && branch.result.status === 'completed') {
        rec.snapshot = await opts.env.snapshot(`eo-round-${round}`).catch(() => undefined);
      }
      rounds.push(rec);
      if (better(rec, best)) {
        best = rec;
        sinceImprovement = 0;
      } else sinceImprovement++;
      emitProgress(ctx, T, 'round', { round, score: rec.evaluation.score, pass: rec.evaluation.pass, best: best?.round });

      if (rec.evaluation.pass) break;
      const st = branch.result.status;
      if (st === 'aborted' || st === 'budget_exceeded' || ctx.signal?.aborted || ctx.pool?.exhausted()) break;
      if (opts.patience !== undefined && sinceImprovement >= opts.patience) break;
    }

    const chosen = keepBest ? best : rounds[rounds.length - 1];
    let restoredSnapshot: string | undefined;
    const last = rounds[rounds.length - 1];
    if (keepBest && chosen && chosen !== last && chosen.snapshot && opts.env?.restore) {
      await opts.env.restore(chosen.snapshot);
      restoredSnapshot = chosen.snapshot;
      emitProgress(ctx, T, 'restore', { round: chosen.round, snapshot: chosen.snapshot });
    }
    const results = rounds.flatMap((r) => (r.evaluatorBranch ? [r.branch.result, r.evaluatorBranch.result] : [r.branch.result]));
    const genStatuses = rounds.map((r) => r.branch.result.status);
    const status = chosen?.evaluation.pass
      ? 'completed'
      : genStatuses.includes('aborted') || ctx.signal?.aborted
        ? 'aborted'
        : genStatuses.includes('budget_exceeded')
          ? 'budget_exceeded'
          : chosen && chosen.branch.result.status === 'completed'
            ? 'unverified'
            : worstStatus(genStatuses);
    emitProgress(ctx, T, 'end', { status, best: chosen?.round });
    return {
      ...baseResult(T, results, startedAt),
      topology: T,
      status,
      finalText: chosen ? outputText(chosen.branch.result) : '',
      output: chosen?.branch.result.output,
      reason: status === 'completed' ? undefined : `best round ${chosen?.round ?? '-'} scored ${chosen?.evaluation.score.toFixed(2) ?? '-'} without passing: ${truncateMiddle(chosen?.evaluation.feedback ?? '', 500).text}`,
      rounds,
      best: chosen,
      restoredSnapshot,
    };
  };
}


// ---------------------------------------------------------------------------
// debate
// ---------------------------------------------------------------------------

export interface DebateOptions {
  agents: Runner[];
  /** Total rounds including the independent first answers. Default 2. */
  rounds?: number;
  /** Runner that reads all final answers, or 'majority' vote over normalized answers. */
  judge: Runner | 'majority';
  normalize?: (text: string) => string;
  /** Stop early when all normalized answers agree. Default true. */
  stopOnConsensus?: boolean;
  critiquePrompt?: (a: { input: string; own: string; others: string[]; round: number }) => string;
  judgePrompt?: (input: string, answers: string[]) => string;
}

export interface DebateResult extends RunResult {
  topology: 'debate';
  rounds: BranchResult[][];
  consensus: boolean;
  votes?: Record<string, number>;
  verdict?: BranchResult;
}

export function normalizeAnswer(text: string): string {
  // Prefer the last line-anchored "Answer:" line, then the last inline one, so a quoted
  // peer answer ("Agent 2's answer: 41") earlier in the text doesn't decide the vote.
  const last = (re: RegExp) => [...text.matchAll(re)].at(-1);
  const m = last(/^[\s*_>#-]*(?:final answer|answer)[\s*_]*[:\-]\s*(.+?)\s*$/gim) ?? last(/^.*(?:final answer|answer)\s*[:\-]\s*(.+?)\s*$/gim);
  const core = m ? m[1] : text.trim().split('\n').filter((l) => l.trim()).pop() ?? '';
  return core.toLowerCase().replace(/\s+/g, ' ').replace(/[.!?\s]+$/, '').trim();
}

function defaultCritique(a: { input: string; own: string; others: string[]; round: number }): string {
  return [
    `<task>\n${a.input}\n</task>`,
    '',
    `<your_previous_answer>\n${a.own || '(none)'}\n</your_previous_answer>`,
    '',
    ...a.others.map((o, i) => `<other_answer n="${i + 1}">\n${o || '(none)'}\n</other_answer>`),
    '',
    'Examine every answer, yours included, for concrete errors. Change your answer only when you find a specific flaw or better evidence. Agreeing with the majority is not evidence, and neither is a confident tone. End with a line "Answer: <your answer>".',
  ].join('\n');
}

export function debate(opts: DebateOptions): TopologyRunner<DebateResult> {
  if (opts.agents.length < 2) throw new Error('debate requires at least two agents');
  const T = 'debate';
  const normalize = opts.normalize ?? normalizeAnswer;
  return async (input, ctx = {}) => {
    const startedAt = Date.now();
    const totalRounds = Math.max(1, opts.rounds ?? 2);
    const rounds: BranchResult[][] = [];
    let latest: string[] = opts.agents.map(() => '');
    let consensus = false;
    for (let r = 1; r <= totalRounds; r++) {
      const round = await mapConcurrent(opts.agents, opts.agents.length, (agent, i) => {
        const prompt = r === 1 ? input : (opts.critiquePrompt ?? defaultCritique)({ input, own: latest[i], others: latest.filter((_, j) => j !== i), round: r });
        return runBranch(T, `r${r}:a${i}`, agent, prompt, ctx);
      });
      rounds.push(round);
      latest = round.map((b, i) => (b.result.status === 'completed' ? b.text : latest[i]));
      const norm = latest.map(normalize).filter(Boolean);
      consensus = norm.length === opts.agents.length && new Set(norm).size === 1;
      emitProgress(ctx, T, 'round', { round: r, consensus });
      if (ctx.signal?.aborted || ctx.pool?.exhausted()) break;
      if (consensus && (opts.stopOnConsensus ?? true)) break;
    }
    const roundResults = rounds.flat().map((b) => b.result);

    if (opts.judge === 'majority') {
      const votes: Record<string, number> = {};
      latest.forEach((t) => {
        const k = normalize(t);
        if (k) votes[k] = (votes[k] ?? 0) + 1;
      });
      // Ties go to the answer given by the earliest agent.
      let winner = '';
      for (const t of latest) {
        const k = normalize(t);
        if (k && (!winner || votes[k] > votes[winner])) winner = k;
      }
      const text = latest.find((t) => normalize(t) === winner) ?? '';
      const status = winner ? 'completed' : worstStatus(roundResults.map((x) => x.status));
      emitProgress(ctx, T, 'end', { status, votes });
      return { ...baseResult(T, roundResults, startedAt), topology: T, status, finalText: text, output: winner || undefined, reason: winner ? undefined : 'no agent produced an answer', rounds, consensus, votes };
    }

    const judgePrompt = opts.judgePrompt
      ? opts.judgePrompt(input, latest)
      : [`<task>\n${input}\n</task>`, '', ...latest.map((t, i) => `<answer n="${i + 1}">\n${t || '(none)'}\n</answer>`), '', 'Decide which answer is correct, based on the evidence and reasoning in the answers rather than on how many agents agree. Give the final answer.'].join('\n');
    const verdict = await runBranch(T, 'judge', opts.judge, judgePrompt, ctx);
    emitProgress(ctx, T, 'end', { status: verdict.result.status });
    return {
      ...baseResult(T, [...roundResults, verdict.result], startedAt),
      topology: T,
      status: verdict.result.status,
      finalText: verdict.text,
      output: verdict.result.output,
      reason: verdict.result.reason,
      rounds,
      consensus,
      verdict,
    };
  };
}
