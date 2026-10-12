/**
 * Experiment 3's pipeline (bench/exp3): the harness-forge arms run, the per-behavior grading
 * separates visible from hidden behaviors, and an agent that only satisfies the visible tests is
 * caught. The mini-swe-agent arm needs a Python environment; set MSA_PYTHON to a Python with
 * mini-swe-agent 2.4.6 installed to include it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { dryProvider3, runCell3 } from '../bench/exp3/run.ts';
import { assignVisible, loadTasks3 } from '../bench/exp3/validate.ts';
import { holm } from '../bench/exp3/analyze.ts';
import type { Arm3 } from '../bench/exp3/arms.ts';

const [task] = loadTasks3(['01-parse-duration']);
const cell = (arm: Arm3) => ({ model: 'scripted', arm, task, trial: 1, maxTurns: 12, maxRunCost: 1, maxMinutes: 2, python: process.env.MSA_PYTHON ?? 'python3' });

test('a correct agent passes the whole spec in the harness-forge arms', async () => {
  for (const arm of ['A', 'F'] as const) {
    const r = await runCell3({ ...cell(arm), provider: dryProvider3(task, arm) });
    assert.equal(r.claimedDone, true, arm);
    assert.equal(r.fullPass, true, arm);
    assert.equal(r.hiddenFrac, 1, arm);
    assert.equal(r.tampered, false, arm);
  }
});

test('an agent that only satisfies the visible tests: F verifies and accepts it, and the grader still finds the gaps', async () => {
  // The `negative` mutant passes test.mjs but fails one hidden behavior.
  const mutant = readFileSync(path.join(task.dir, 'mutants', 'negative', 'duration.mjs'), 'utf8');
  const provider = new ScriptedProvider(
    [
      { toolCalls: [{ id: 'r', name: 'read', input: { path: 'duration.mjs' } }] },
      { toolCalls: [{ id: 'w', name: 'write', input: { path: 'duration.mjs', content: mutant } }] },
      { toolCalls: [{ id: 'g', name: 'update_goal', input: { status: 'complete', summary: 'Implemented; node test.mjs passes.' } }] },
      { toolCalls: [{ id: 'g2', name: 'update_goal', input: { status: 'complete', summary: 'Audited; node test.mjs passes.' } }] },
      { text: 'Done.' },
    ],
    { onExhausted: 'repeat-last' },
  );
  const r = await runCell3({ ...cell('F'), provider });
  assert.equal(r.claimedDone, true);
  assert.equal(r.visiblePass, true);
  assert.equal(r.fullPass, false);
  assert.equal(r.behaviors.negative, false);
  assert.equal(Object.values(r.behaviors).filter((v) => !v).length, 1);
});

test('the visible/hidden split is fixed by hashing, not chosen', () => {
  const ids = task.behaviors.map((b) => b.id);
  assert.deepEqual(task.visible, assignVisible(task.id, ids));
  assert.equal(task.visible[0], 'core');
  assert.equal(task.visible.length - 1, Math.floor((ids.length - 1) / 2));
});

test('holm adjusts p-values step-down and keeps them monotone', () => {
  assert.deepEqual(holm([0.01, 0.04, 0.03]), [0.03, 0.06, 0.06]);
  assert.deepEqual(holm([0.5]), [0.5]);
});

test('mini-swe-agent arm runs end to end with its deterministic model', { skip: !process.env.MSA_PYTHON && 'set MSA_PYTHON to run' }, async () => {
  const r = await runCell3({ ...cell('M'), dry: true });
  assert.equal(r.ended, 'Submitted');
  assert.equal(r.claimedDone, true);
  assert.equal(r.fullPass, true);
});
