/**
 * Budget-capped, resumable scheduling of paid benchmark runs, shared by bench/run.ts
 * (experiments 1 and 2) and bench/exp3/run.ts.
 *
 * - Every run's record is appended to `out` (JSONL). A cell whose run is already recorded there
 *   (and not superseded) is skipped, so an interrupted run resumes with the same command.
 * - A run starts only if the spend so far plus 1.25 × maxRunCost for every run in flight
 *   (including the new one) stays within the budget; the margin covers a wrap-up turn. Near the
 *   budget, workers that do not fit retire one by one; scheduling stops when none fits.
 * - `<out>.started` lists every run as it starts. A run that started but was never recorded (the
 *   process died mid-run) is charged the full per-run cap, permanently, in `<out>.lost.jsonl`.
 * - A run that ended because the provider failed (after its own retries) is rerun once; both
 *   records are kept and the first is marked superseded. Its cost still counts.
 * - A run that reports tokens but no cost is treated as a provider failure (an upstream error
 *   can be billed at $0, as OpenRouter does for a 502) and rerun once. If that happens 3 times,
 *   scheduling stops: cost reporting may be broken, so the budget could not be enforced.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

export interface BudgetedRecord {
  runId: string;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  providerError?: boolean;
  /** Present on rerun cells: 1 for the superseded first attempt, 2 for the rerun. */
  attempt?: number;
  /** A first attempt replaced by a rerun. Its cost counts; analyses exclude it. */
  superseded?: boolean;
}

export function readRecords<T = unknown>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as T);
}

/** Records used in an analysis: superseded first attempts are excluded. */
export const analyzable = <R extends BudgetedRecord>(records: R[]) => records.filter((r) => !r.superseded);

/** Deterministic shuffle (mulberry32), so arms are interleaved in time in a reproducible order. */
export function shuffle<T>(items: T[], seed: number): T[] {
  let a = seed >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export interface BudgetedRunOptions<C, R extends BudgetedRecord> {
  /** All cells of the design, in the order to run them. Recorded cells are skipped. */
  cells: C[];
  idOf: (cell: C) => string;
  run: (cell: C, attempt?: number) => Promise<R>;
  out: string;
  budget: number;
  maxRunCost: number;
  concurrency: number;
  /** Scripted (free) runs: skip the tokens-without-cost check. */
  dry?: boolean;
  onRecord?: (rec: R, spentUsd: number) => void;
  log?: (line: string) => void;
}

export async function runWithBudget<C, R extends BudgetedRecord>(o: BudgetedRunOptions<C, R>): Promise<{ stop?: string; notStarted: number; spentUsd: number }> {
  const log = o.log ?? console.log;
  const base = o.out.replace(/\.jsonl$/, '');
  const startedLog = `${base}.started`;
  const lostLog = `${base}.lost.jsonl`;
  const reserve = o.maxRunCost * 1.25;

  // Spend so far: recorded runs, plus a full per-run cap for each run that started but never finished.
  const records = readRecords<R>(o.out);
  const recorded = new Set(records.map((r) => `${r.runId}#${r.attempt ?? 1}`));
  const charged = new Set(readRecords<{ id: string }>(lostLog).map((l) => l.id));
  const newlyLost: string[] = [];
  for (const id of existsSync(startedLog) ? readFileSync(startedLog, 'utf8').split('\n').filter(Boolean) : []) {
    if (!recorded.has(id) && !charged.has(id)) {
      appendFileSync(lostLog, JSON.stringify({ id, chargedUsd: o.maxRunCost, at: new Date().toISOString() }) + '\n');
      charged.add(id);
      newlyLost.push(id);
    }
  }
  const lostUsd = readRecords<{ chargedUsd: number }>(lostLog).reduce((s, l) => s + l.chargedUsd, 0);
  let spent = records.reduce((s, r) => s + r.costUsd, 0) + lostUsd;
  if (newlyLost.length) log(`${newlyLost.length} run(s) started earlier were never recorded; charged $${(newlyLost.length * o.maxRunCost).toFixed(2)} for them.`);

  const done = new Set(analyzable(records).map((r) => r.runId));
  const cells = o.cells.filter((c) => !done.has(o.idOf(c)));
  log(`${cells.length} runs to do (${done.size} already recorded), spent so far $${spent.toFixed(4)}, budget $${o.budget}`);

  let next = 0;
  let inFlight = 0;
  let stop: string | undefined;
  const fits = (extra: number) => spent + (inFlight + extra) * reserve <= o.budget;
  let unpriced = 0;
  const unpricedRun = (rec: R) => !o.dry && rec.inputTokens + rec.outputTokens > 0 && rec.costUsd === 0;
  const record = (rec: R) => {
    spent += rec.costUsd;
    appendFileSync(o.out, JSON.stringify(rec) + '\n');
    if (unpricedRun(rec) && ++unpriced >= 3) stop = `${unpriced} runs reported tokens but no cost, so the budget cannot be enforced`;
    o.onRecord?.(rec, spent);
  };
  const worker = async () => {
    while (next < cells.length && !stop) {
      if (!fits(1)) {
        // Not enough room for another run while others are in flight: this worker retires and the
        // rest finish, so concurrency winds down near the budget. With nothing in flight, stop.
        if (inFlight === 0) stop ??= 'budget';
        return;
      }
      const c = cells[next++];
      inFlight++;
      try {
        const id = o.idOf(c);
        appendFileSync(startedLog, `${id}#1\n`);
        const run1 = await o.run(c);
        const first = unpricedRun(run1) ? { ...run1, providerError: true } : run1;
        if (first.providerError && spent + first.costUsd + inFlight * reserve <= o.budget) {
          record({ ...first, attempt: 1, superseded: true });
          appendFileSync(startedLog, `${id}#2\n`);
          record(await o.run(c, 2));
        } else record(first);
      } catch (e) {
        stop = `runner error: ${(e as Error)?.message ?? e}`;
      } finally {
        inFlight--;
      }
    }
  };
  const settled = await Promise.allSettled(Array.from({ length: o.concurrency }, worker));
  for (const s of settled) if (s.status === 'rejected') console.error('worker failed:', s.reason);
  const notStarted = cells.length - next;
  if (notStarted && !stop) stop = 'budget';
  log(`${stop === 'budget' ? 'STOPPED at the budget limit' : stop ? `STOPPED: ${stop}` : 'finished'}; ${notStarted} run(s) not started; spent $${spent.toFixed(4)}`);
  return { stop, notStarted, spentUsd: spent };
}
