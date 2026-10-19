import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { llmPairwiseJudge } from '../src/orchestration/selection.ts';
import {
  agreementWithReference,
  bradleyTerry,
  circularTriads,
  cohensKappa,
  compareWith,
  comparisonsFromAudit,
  comparisonsFromOrders,
  positionBiasAudit,
  renderJudgeAuditMarkdown,
  rotationStability,
  scaleUse,
  scoreAgreement,
  spearman,
  spearmanCI,
  type CompareFn,
  type RankFn,
} from '../src/evals/index.ts';
import { mulberry32 } from '../src/evals/stats.ts';

// Items whose true quality is their index: q0 < q1 < … < q9.
const ITEMS: Record<string, string> = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`q${i}`, `item of quality ${i}`]));
const quality = (text: string) => Number(/quality (\d+)/.exec(text)![1]);
const allPairs = (ids: string[]) => ids.flatMap((a, i) => ids.slice(i + 1).map((b) => [a, b] as const));

test('spearman: perfect, reversed, ties and constant input', () => {
  assert.equal(spearman([1, 2, 3, 4], [10, 20, 30, 40]), 1);
  assert.equal(spearman([1, 2, 3, 4], [4, 3, 2, 1]), -1);
  assert.ok(Math.abs(spearman([1, 2, 2, 3], [1, 2, 3, 4]) - 0.9487) < 1e-3);
  assert.ok(Number.isNaN(spearman([1, 1, 1], [1, 2, 3])));
  assert.throws(() => spearman([1], [1, 2]), /length mismatch/);
});

test('spearmanCI is deterministic for a seed and brackets the estimate', () => {
  const rand = mulberry32(3);
  const a = Array.from({ length: 40 }, (_, i) => i);
  const b = a.map((x) => x + 15 * rand());
  const ci1 = spearmanCI(a, b, { seed: 9 });
  const ci2 = spearmanCI(a, b, { seed: 9 });
  assert.deepEqual(ci1, ci2);
  assert.ok(ci1.lower <= ci1.estimate && ci1.estimate <= ci1.upper, JSON.stringify(ci1));
  assert.ok(ci1.lower > 0.5);
  // Small n: the interval must be wide, which is the point of reporting it.
  const small = spearmanCI([1, 2, 3, 4, 5], [2, 1, 4, 3, 5], { seed: 9 });
  assert.ok(small.upper - small.lower > 0.5, JSON.stringify(small));
});

test('cohensKappa: perfect agreement, chance agreement, and systematic disagreement', () => {
  assert.equal(cohensKappa(['a', 'b', 'a', 'b'], ['a', 'b', 'a', 'b']), 1);
  assert.equal(cohensKappa(['a', 'a', 'b', 'b'], ['a', 'b', 'a', 'b']), 0);
  assert.ok(cohensKappa(['a', 'b', 'a', 'b'], ['b', 'a', 'b', 'a']) < 0);
});

test('bradleyTerry recovers the true order from noisy pairwise outcomes and stays finite for an undefeated item', () => {
  const rand = mulberry32(5);
  const ids = Object.keys(ITEMS);
  const comps = [];
  for (let rep = 0; rep < 6; rep++)
    for (const [a, b] of allPairs(ids)) {
      const qa = quality(ITEMS[a]);
      const qb = quality(ITEMS[b]);
      const pA = 1 / (1 + Math.exp(-(qa - qb) / 2));
      comps.push(rand() < pA ? { winner: a, loser: b } : { winner: b, loser: a });
    }
  const s = bradleyTerry(comps);
  const rho = spearman(ids.map((id) => quality(ITEMS[id])), ids.map((id) => s[id]));
  assert.ok(rho > 0.9, `rho ${rho}`);
  assert.ok(Math.abs(Object.values(s).reduce((a, v) => a + v, 0)) < 1e-6, 'log-strengths centred');
  const undefeated = bradleyTerry([{ winner: 'x', loser: 'y' }, { winner: 'x', loser: 'z' }]);
  assert.ok(Number.isFinite(undefeated.x) && undefeated.x > undefeated.y);
});

test('circularTriads: transitive tournament has none, a rock-paper-scissors cycle is found', () => {
  const transitive = comparisonsFromOrders([['a', 'b', 'c', 'd']]);
  const t = circularTriads(transitive);
  assert.equal(t.triads, 0);
  assert.equal(t.triples, 4);
  assert.equal(t.zeta, 1);
  const cyc = circularTriads([
    { winner: 'r', loser: 's' },
    { winner: 's', loser: 'p' },
    { winner: 'p', loser: 'r' },
  ]);
  assert.equal(cyc.triads, 1);
  assert.equal(cyc.zeta, 0, 'three items, one cycle = maximally inconsistent');
  assert.deepEqual(new Set(cyc.examples[0]), new Set(['r', 's', 'p']));
  // An incomplete tournament reports a rate but no zeta.
  const partial = circularTriads([...transitive, { winner: 'e', loser: 'a' }]);
  assert.ok(Number.isNaN(partial.zeta));
});

test('positionBiasAudit: an unbiased judge is consistent; a first-slot judge is caught and sign-tested', async () => {
  const fair: CompareFn = async (x, y) => (quality(x) > quality(y) ? 'A' : 'B');
  const pairs = allPairs(Object.keys(ITEMS));
  const ok = await positionBiasAudit(fair, pairs, ITEMS);
  assert.equal(ok.pairs, 45);
  assert.equal(ok.flipRate, 0);
  assert.equal(ok.firstSlotRate, 0.5);
  assert.ok(ok.firstSlotP > 0.5);

  // Content matters only when the gap is large; otherwise it picks slot A.
  const lazy: CompareFn = async (x, y) => (Math.abs(quality(x) - quality(y)) >= 5 ? (quality(x) > quality(y) ? 'A' : 'B') : 'A');
  const bad = await positionBiasAudit(lazy, pairs, ITEMS);
  const closePairs = pairs.filter(([a, b]) => Math.abs(quality(ITEMS[a]) - quality(ITEMS[b])) < 5).length;
  assert.equal(bad.pairs - bad.consistent, closePairs);
  assert.ok(bad.firstSlotRate > 0.8);
  assert.ok(bad.firstSlotP < 1e-6, `p ${bad.firstSlotP}`);
  // Only the order-consistent pairs feed aggregation.
  const comps = comparisonsFromAudit(bad);
  assert.equal(comps.length, bad.consistent);
  assert.ok(comps.every((c) => quality(ITEMS[c.winner]) > quality(ITEMS[c.loser])));
});

test('positionBiasAudit through llmPairwiseJudge: bothOrders hides the bias the audit is meant to find', async () => {
  // A scripted model that always answers "A".
  const alwaysA = () => new ScriptedProvider(Array.from({ length: 20 }, () => ({ text: '{"winner":"A","reason":"first"}' })));
  const raw = await positionBiasAudit(compareWith(llmPairwiseJudge({ provider: alwaysA(), model: 'm', bothOrders: false }), 'task'), [['q1', 'q2'], ['q3', 'q4']], ITEMS, { concurrency: 1 });
  assert.equal(raw.flipRate, 1);
  assert.equal(raw.firstSlotRate, 1);
  const masked = await positionBiasAudit(compareWith(llmPairwiseJudge({ provider: alwaysA(), model: 'm' }), 'task'), [['q1', 'q2'], ['q3', 'q4']], ITEMS, { concurrency: 1 });
  assert.equal(masked.flipRate, 0, 'disagreement became a tie in both readings');
  assert.equal(masked.ties, 4);
});

test('rotationStability: a content judge is stable, a judge that echoes presentation order is not', async () => {
  const groups = [
    ['q1', 'q5', 'q9'],
    ['q2', 'q3', 'q8'],
    ['q0', 'q4', 'q7'],
  ];
  const content: RankFn = async (ids) => [...ids].sort((a, b) => quality(ITEMS[b]) - quality(ITEMS[a]));
  const good = await rotationStability(content, groups);
  assert.equal(good.stableRate, 1);
  assert.deepEqual(good.distinctOrders, { 1: 3 });
  assert.ok(good.topPickBySlot.every((x) => Math.abs(x - 1 / 3) < 1e-9), 'top items rotate through every slot');

  const echo: RankFn = async (ids) => [...ids];
  const bad = await rotationStability(echo, groups);
  assert.equal(bad.stableRate, 0);
  assert.deepEqual(bad.distinctOrders, { 3: 3 });
  assert.deepEqual(bad.topPickBySlot, [1, 0, 0]);

  // A judge that drops an item or gives no answer is counted, not fatal.
  let calls = 0;
  const flaky: RankFn = async (ids) => (calls++ % 3 === 0 ? null : calls % 3 === 2 ? ids.slice(1) : content(ids));
  const partial = await rotationStability(flaky, groups);
  assert.equal(partial.unanswered, 6);
  assert.equal(partial.undetermined, 3, 'one answered reading per group cannot show stability');
  assert.ok(Number.isNaN(partial.stableRate));
  assert.match(renderJudgeAuditMarkdown({ judge: 'flaky', rotation: partial }), /unanswered readings \(no usable ranking\): 6/);
});

test('agreementWithReference: chance baselines, top pick and full order against a human ordering', () => {
  const reference = [
    ['q9', 'q5', 'q1'],
    ['q8', 'q3', 'q2'],
    undefined,
  ];
  const judge = [
    [['q9', 'q5', 'q1'], ['q9', 'q1', 'q5'], ['q5', 'q9', 'q1']],
    [['q8', 'q3', 'q2'], ['q8', 'q3', 'q2'], ['q8', 'q2', 'q3']],
    [['q7', 'q4', 'q0']],
  ];
  const g = agreementWithReference(judge, reference, { seed: 2 });
  assert.equal(g.readings, 6, 'the group without a reference is skipped');
  assert.equal(g.topPick, 5 / 6);
  assert.equal(g.fullOrder, 3 / 6);
  assert.deepEqual(g.chance, { topPick: 1 / 3, fullOrder: 1 / 6 });
  assert.ok(g.rho.estimate > 0.8);
  assert.equal(g.rho.n, 6);
});

test('scoreAgreement and scaleUse flag a judge that compresses everything into the middle of the scale', () => {
  const ref = Object.fromEntries(Object.keys(ITEMS).map((id) => [id, quality(ITEMS[id])]));
  const compressed = Object.fromEntries(Object.keys(ITEMS).map((id) => [id, 4 + (quality(ITEMS[id]) >= 5 ? 1 : 0)]));
  const r = scoreAgreement(compressed, { ...ref, extra: 3 }, { seed: 1 });
  assert.equal(r.n, 10, 'items the judge did not score are dropped');
  assert.ok(r.estimate > 0.8 && r.estimate < 1, 'ties cost rank information');
  const u = scaleUse(Object.values(compressed));
  assert.equal(u.distinct, 2);
  assert.equal(u.rangeUsed, 0.1);
  assert.equal(scaleUse(Object.values(ref)).rangeUsed, 0.9);
});

test('renderJudgeAuditMarkdown reports each section that was measured', async () => {
  const lazy: CompareFn = async () => 'A';
  const position = await positionBiasAudit(lazy, allPairs(['q1', 'q2', 'q3', 'q4']), ITEMS);
  const md = renderJudgeAuditMarkdown({ judge: 'always-A', position, transitivity: circularTriads(comparisonsFromOrders([['a', 'b', 'c']])) });
  assert.match(md, /Judge audit: always-A/);
  assert.match(md, /flip rate: 100%/);
  assert.match(md, /first-slot preference: 100%/);
  assert.match(md, /0 circular triads in 1 decided triples/);
  assert.doesNotMatch(md, /Rotation stability|Agreement with reference/);
});
