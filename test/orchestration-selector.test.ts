import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { llmProfileTask, profileTask, recommendTopology, selectTopology, type ProfileHints } from '../src/orchestration/index.ts';

const pick = (hints: ProfileHints, description = 'task') => selectTopology(profileTask(description, hints));

test('selector: sequential/coupled work with a ≥45% baseline stays a single agent', () => {
  const r = pick({ decomposability: 0.2, baseline: 0.6, writes: 'write', consistencyNeed: 'medium' });
  assert.equal(r.topology, 'single-agent');
  assert.ok(r.wrappers.includes('verification-middleware'));
  assert.ok(r.rationale.some((x) => /45%/.test(x) && /2512\.08296/.test(x)));
  assert.ok(r.avoid.some((x) => /coordination/.test(x)));

  const plan = recommendTopology('Plan a 5-city itinerary that satisfies all budget and timing constraints');
  assert.equal(plan.profile.sequentialPlanning, true);
  assert.equal(plan.topology, 'single-agent');
  assert.ok(plan.avoid.some((x) => /−39% to −70%/.test(x)));
});

test('selector: wide read-only research → orchestrator–workers (heuristic profile)', () => {
  const r = recommendTopology('Research the pricing pages of 50 SaaS companies across multiple markets and summarize differences');
  assert.equal(r.profile.writes, 'read');
  assert.ok(r.profile.decomposability >= 0.6, `decomposability ${r.profile.decomposability}`);
  assert.equal(r.profile.sources.decomposability, 'heuristic');
  assert.equal(r.topology, 'orchestrator-workers');
  assert.ok(r.rationale.some((x) => /\+90\.2%/.test(x)));
  assert.ok(r.avoid.some((x) => /17\.2×/.test(x)));
  assert.equal(r.params.readOnlyWorkers, true);
});

test('selector: verifiable with an oracle gap → best-of-N; small gap → avoid ensembles', () => {
  const r = pick({ verifierFidelity: 0.9, oracleGap: 0.15, decomposability: 0.2, writes: 'write', budgetUsd: 20, costPerTrialUsd: 4 });
  assert.equal(r.topology, 'best-of-n');
  assert.equal(r.params.n, 5);
  assert.equal(r.params.select, 'verifier');

  const high = pick({ verifierFidelity: 0.9, oracleGap: 0.12, baseline: 0.7, decomposability: 0.2 });
  assert.equal(high.topology, 'best-of-n', 'independent sampling still pays at a high baseline (Claude 4: 72.5→79.4%)');

  const small = pick({ verifierFidelity: 0.9, oracleGap: 0.02, decomposability: 0.2 });
  assert.equal(small.topology, 'single-agent');
  assert.ok(small.avoid.some((x) => /best-of-N/.test(x)));

  const unmeasured = pick({ verifierFidelity: 0.9, decomposability: 0.2 });
  assert.ok(unmeasured.rationale.some((x) => /pass@5/.test(x)));
});

test('selector: oversized corpus → map-reduce; coupled writes → single writer + reviewers; separable writes + dense tests → worktree workers', () => {
  const corpus = recommendTopology('Extract obligations from all the contracts in the data room', { contextTokens: 3_000_000, contextWindow: 200_000 });
  assert.equal(corpus.profile.contextRatio, 15);
  assert.equal(corpus.topology, 'map-reduce');

  const coupled = pick({ writes: 'write', consistencyNeed: 'high', decomposability: 0.5 });
  assert.equal(coupled.topology, 'single-writer-reviewers');
  assert.ok(coupled.avoid.some((x) => /parallel writers/.test(x)));

  const sep = pick({ writes: 'write', separableWrites: true, denseTests: true, consistencyNeed: 'medium', decomposability: 0.8 });
  assert.equal(sep.topology, 'worktree-workers');
  assert.ok(sep.wrappers.includes('merge-gate'));
  assert.ok(sep.wrappers.includes('hierarchical-planner'));
  assert.ok(sep.avoid.some((x) => /throughput of 2–3/.test(x)));

  const noTests = pick({ writes: 'write', separableWrites: true, denseTests: false, consistencyNeed: 'medium', decomposability: 0.8 });
  assert.equal(noTests.topology, 'single-agent');
});

test('selector: subjective → generator–evaluator; long horizon → relay; high risk → single writer + verifier gate', () => {
  const ui = recommendTopology('Design a polished landing page for our product');
  assert.equal(ui.profile.subjective, true);
  assert.equal(ui.topology, 'generator-evaluator');
  assert.ok(ui.avoid.some((x) => /2310\.01798/.test(x)));

  const long = pick({ horizonWindows: 4, decomposability: 0.2 });
  assert.ok(long.wrappers.includes('relay'));

  const risky = recommendTopology('Run the database migration on production and fix any failing tests');
  assert.equal(risky.profile.risk, 'high');
  assert.equal(risky.topology, 'single-writer-verifier');
  assert.ok(risky.wrappers.includes('verifier-gate') && risky.wrappers.includes('human-gate'));

  const riskyParallel = pick({ risk: 'high', writes: 'write', separableWrites: true, denseTests: true, decomposability: 0.9, verifierFidelity: 0.9, oracleGap: 0.3 });
  assert.equal(riskyParallel.topology, 'single-writer-verifier', 'no parallel writers or N-fold sampling on irreversible actions');

  const tools = pick({ toolCount: 30, decomposability: 0.2 });
  assert.ok(tools.wrappers.includes('tool-search'));
  assert.match(tools.validate, /Baseline/);
  assert.match(pick({ decomposability: 0.9, writes: 'read' }).validate, /matched \$/);
});

test('selector: hints override heuristics; debugging, ideation and request mixes', () => {
  const p = profileTask('Research competitors', { writes: 'write', toolCount: 3 });
  assert.equal(p.writes, 'write');
  assert.equal(p.sources.writes, 'hint');
  assert.equal(p.sources.toolCount, 'hint');
  assert.equal(p.sources.risk, 'default');

  assert.equal(recommendTopology('Find the root cause of the flaky login failure').topology, 'competing-hypotheses');
  assert.equal(recommendTopology('Brainstorm names for the new product').topology, 'tournament');
  assert.equal(recommendTopology('Triage incoming support tickets').topology, 'router');
});

test('llmProfileTask: model fills fields, invalid values ignored, hints win', async () => {
  const provider = new ScriptedProvider([{ text: '```json\n{"decomposability": 0.9, "writes": "read", "risk": "extreme", "toolCount": 7, "subjective": "yes"}\n```' }]);
  const p = await llmProfileTask(provider, 'm', 'Look into things', { toolCount: 2 });
  assert.equal(p.decomposability, 0.9);
  assert.equal(p.sources.decomposability, 'llm');
  assert.equal(p.writes, 'read');
  assert.equal(p.risk, 'low', 'invalid enum ignored');
  assert.equal(p.subjective, false, 'non-boolean ignored');
  assert.equal(p.toolCount, 2, 'hint wins over the model');
  assert.equal(provider.requests[0].tools.length, 0);

  const junk = new ScriptedProvider([{ text: 'no idea' }]);
  const fallback = await llmProfileTask(junk, 'm', 'Research competitors');
  assert.equal(fallback.sources.writes, 'heuristic');
});

test('llmProfileTask: the model cannot override fields derived from hints (contextRatio)', async () => {
  const provider = new ScriptedProvider([{ text: JSON.stringify({ contextRatio: 0.1, toolCount: 3 }) }]);
  const p = await llmProfileTask(provider, 'm', 'summarize the docs', { contextTokens: 3_000_000, contextWindow: 200_000 });
  assert.equal(p.contextRatio, 15);
  assert.equal(p.sources.contextRatio, 'hint');
  assert.equal(p.toolCount, 3, 'non-hint fields still come from the model');
  assert.equal(p.sources.toolCount, 'llm');
});
