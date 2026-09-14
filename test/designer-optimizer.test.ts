import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../src/compose/components-extra.ts';
import { designHarness, checkDesignedSpec } from '../src/compose/designer.ts';
import { getBlueprint } from '../src/compose/blueprints.ts';
import { optimizeHarness, applyPatch } from '../src/evals/optimizer.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { defineSuite } from '../src/evals/suite.ts';
import { outputMatchGrader } from '../src/evals/graders.ts';

test('designHarness: repairs an invalid LLM spec using validation feedback', async () => {
  const base = getBlueprint('autonomous-coding').build({ verify: ['npm test'] });
  const bad = { ...base, components: [...base.components, { use: 'autonomy/does-not-exist' }] };
  const good = { ...base, name: 'designed', components: base.components.filter((c) => c.use !== 'autonomy/git-checkpoints') };
  const provider = new ScriptedProvider([
    (req) => {
      assert.match(JSON.stringify(req.messages[0].content), /autonomy\/stuck-detector/, 'catalog is in the prompt');
      return { text: JSON.stringify({ rationale: 'first try', spec: bad }) };
    },
    (req) => {
      assert.match(JSON.stringify(req.messages.at(-1)!.content), /unknown component .{0,2}autonomy\/does-not-exist/);
      return { text: JSON.stringify({ rationale: 'fixed: dropped checkpoints (not a git repo)', spec: good }) };
    },
  ]);
  const r = await designHarness('Implement login throttling', { provider, model: 'x', hints: { verifyCommands: ['npm test'] } });
  assert.equal(r.attempts, 2);
  assert.deepEqual(r.problems, []);
  assert.equal(r.spec.name, 'designed');
  assert.match(r.rationale, /dropped checkpoints/);
});

test('checkDesignedSpec enforces limits and verifiers for unattended writers', () => {
  const spec = getBlueprint('minimal').build();
  const problems = checkDesignedSpec({ ...spec, limits: {}, verifiers: [] });
  assert.ok(problems.some((p) => /limits/.test(p)));
  assert.ok(problems.some((p) => /verifier/.test(p)));
});

test('optimizeHarness keeps the best candidate and reports holdout comparison', async () => {
  // The harness under test "passes" a task only if its system prompt includes the anti-reward-hacking snippet.
  const harnessProvider = new ScriptedProvider(
    [(req) => ({ text: JSON.stringify(req.system).includes('Never delete, skip, weaken') ? 'SOLVED' : 'gave up' })],
    { onExhausted: 'repeat-last' },
  );
  const grader = outputMatchGrader('SOLVED');
  const mk = (n: number) => defineSuite(`s${n}`, [1, 2, 3].map((i) => ({ id: `t${n}-${i}`, prompt: 'do it', graders: [grader] })));
  const base = { ...getBlueprint('minimal').build({ verify: ['true'], maxCostUsd: 1 }), components: [], telemetry: {} };
  const proposer = new ScriptedProvider([
    { text: JSON.stringify({ candidates: [{ hypothesis: 'add a useless component', patch: { components: [{ use: 'context/awareness' }] } }, { hypothesis: 'add integrity guidance', patch: { prompts: ['anti-reward-hacking'] } }] }) },
    { text: JSON.stringify({ candidates: [{ hypothesis: 'invalid', patch: { components: [{ use: 'nope/nope' }] } }] }) },
  ]);
  const res = await optimizeHarness({ base, train: mk(1), holdout: mk(2), proposer: { provider: proposer, model: 'p' }, harnessProvider, rounds: 2, candidatesPerRound: 2, trials: 1 });
  assert.equal(res.baseline.pass1, 0);
  assert.equal(res.best.pass1, 1);
  assert.deepEqual(res.best.spec.prompts, ['anti-reward-hacking']);
  assert.ok(res.rounds[1].candidates.some((c) => c.problems?.length));
  assert.ok(res.holdout);
  assert.equal(res.holdout!.adopted, true);
  assert.ok(res.holdout!.comparison.meanDiff > 0);
  assert.deepEqual(applyPatch(base, { removeComponents: ['x'] }).components, []);
});
