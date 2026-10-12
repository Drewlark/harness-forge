/**
 * The benchmarks' budget-capped scheduler (bench/budget.ts): it never starts a run that could
 * take spending over the budget, winds down instead of stopping every worker at the first
 * shortfall, charges runs that started but were never recorded, and resumes without repeating.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readRecords, runWithBudget, type BudgetedRecord } from '../bench/budget.ts';

const cells = Array.from({ length: 30 }, (_, i) => i);
const fakeRun = (cost: number) => async (i: number): Promise<BudgetedRecord> => {
  await new Promise((r) => setTimeout(r, 2 + (i % 3)));
  return { runId: `run${i}`, costUsd: cost, inputTokens: 10, outputTokens: 10 };
};

test('runs until the budget is nearly used, never past it, with all workers winding down', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hf-budget-'));
  const out = path.join(dir, 'r.jsonl');
  const r = await runWithBudget({ cells, idOf: (i) => `run${i}`, run: fakeRun(0.1), out, budget: 1, maxRunCost: 0.2, concurrency: 4, log: () => {} });
  const recs = readRecords<BudgetedRecord>(out);
  const spent = recs.reduce((s, x) => s + x.costUsd, 0);
  assert.equal(r.stop, 'budget');
  assert.ok(spent <= 1 + 1e-9, `spent ${spent}`);
  // Each run needs 0.25 of room, so runs keep starting until spend passes 0.75.
  assert.ok(recs.length >= 8, `only ${recs.length} runs before stopping`);
  rmSync(dir, { recursive: true, force: true });
});

test('a run that started but was never recorded is charged the per-run cap, and resuming skips recorded runs', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hf-budget-'));
  const out = path.join(dir, 'r.jsonl');
  appendFileSync(out, JSON.stringify({ runId: 'run0', costUsd: 0.1, inputTokens: 1, outputTokens: 1 }) + '\n');
  appendFileSync(path.join(dir, 'r.started'), 'run0#1\nrun1#1\n');
  const seen: number[] = [];
  const r = await runWithBudget({
    cells: [0, 1, 2],
    idOf: (i) => `run${i}`,
    run: async (i) => (seen.push(i), { runId: `run${i}`, costUsd: 0.05, inputTokens: 1, outputTokens: 1 }),
    out,
    budget: 5,
    maxRunCost: 0.2,
    concurrency: 2,
    log: () => {},
  });
  assert.deepEqual(seen.sort(), [1, 2]);
  assert.equal(readRecords<{ id: string }>(path.join(dir, 'r.lost.jsonl')).map((l) => l.id).join(), 'run1#1');
  assert.ok(Math.abs(r.spentUsd - (0.1 + 0.2 + 0.05 + 0.05)) < 1e-9);
  rmSync(dir, { recursive: true, force: true });
});

test('a provider failure is rerun once and the first attempt is kept as superseded', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hf-budget-'));
  const out = path.join(dir, 'r.jsonl');
  await runWithBudget({
    cells: [0],
    idOf: (i) => `run${i}`,
    run: async (i, attempt) => ({ runId: `run${i}`, costUsd: 0.01, inputTokens: 1, outputTokens: 1, providerError: !attempt, ...(attempt ? { attempt } : {}) }),
    out,
    budget: 5,
    maxRunCost: 0.2,
    concurrency: 1,
    log: () => {},
  });
  const recs = readRecords<BudgetedRecord>(out);
  assert.deepEqual(recs.map((x) => [x.attempt, !!x.superseded, !!x.providerError]), [[1, true, true], [2, false, false]]);
  rmSync(dir, { recursive: true, force: true });
});

test('a run with tokens but no cost is rerun as a provider failure; three of them stop scheduling', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hf-budget-'));
  const out = path.join(dir, 'r.jsonl');
  let calls = 0;
  // The first call is billed at $0 (an upstream error), every later call normally.
  const r1 = await runWithBudget({ cells: [0, 1], idOf: (i) => `run${i}`, run: async (i, attempt) => ({ runId: `run${i}`, costUsd: calls++ === 0 ? 0 : 0.01, inputTokens: 5, outputTokens: 5, ...(attempt ? { attempt } : {}) }), out, budget: 5, maxRunCost: 0.2, concurrency: 1, log: () => {} });
  assert.equal(r1.stop, undefined);
  assert.deepEqual(readRecords<BudgetedRecord>(out).map((x) => [x.runId, !!x.superseded]), [['run0', true], ['run0', false], ['run1', false]]);

  const out2 = path.join(dir, 'r2.jsonl');
  const r2 = await runWithBudget({ cells: [0, 1, 2, 3], idOf: (i) => `run${i}`, run: async (i) => ({ runId: `run${i}`, costUsd: 0, inputTokens: 5, outputTokens: 5 }), out: out2, budget: 5, maxRunCost: 0.2, concurrency: 1, log: () => {} });
  assert.match(r2.stop ?? '', /no cost/);
  rmSync(dir, { recursive: true, force: true });
});
