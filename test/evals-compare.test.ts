import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { fsTools } from '../src/tools/fs.ts';
import { defineTool } from '../src/tools/define.ts';
import { s } from '../src/core/schema.ts';
import type { AgentEvent, HarnessPlugin, RunResult } from '../src/core/types.ts';
import {
  analyzeFailures,
  classifyTrajectory,
  compareHarnesses,
  composeRemovals,
  holmAdjust,
  defineSuite,
  llmClassifyFailures,
  MINIMAL,
  outputMatchGrader,
  fileContainsGrader,
  neverCalledTool,
  paretoFrontier,
  renderEvalSummary,
  renderTrajectoryForJudge,
  runAblation,
  runEval,
  withoutHooks,
  withoutPlugin,
  withoutTools,
  type AnalyzableTrial,
  type EvalTask,
  type HarnessFactory,
} from '../src/evals/index.ts';

// Twelve tasks; each asks for the task's secret token.
const tasks: EvalTask[] = Array.from({ length: 12 }, (_, i) => ({ id: `task-${String(i).padStart(2, '0')}`, prompt: `Report token T${i}.`, graders: [outputMatchGrader(new RegExp(`\\bT${i}\\b`))] }));
const suite = defineSuite('tokens', tasks);
const indexOf = (prompt: string) => Number(prompt.match(/T(\d+)/)![1]);

/** A harness that solves the tasks whose index satisfies `solves`. */
const harness = (solves: (i: number) => boolean, model = 'claude-sonnet-5'): HarnessFactory => (task, env) => ({
  provider: new ScriptedProvider([{ text: solves(indexOf(task.prompt)) ? `The token is T${indexOf(task.prompt)}.` : 'I could not find it.' }]),
  model,
  env,
});

test('compareHarnesses detects a synthetic improvement with paired statistics', async () => {
  const weakSet = new Set([0, 3, 6, 9]);
  const strongMisses = new Set([5, 11]);
  const report = await compareHarnesses({
    suite,
    trials: 2,
    variants: { weak: harness((i) => weakSet.has(i)), strong: harness((i) => !strongMisses.has(i)), strongPricey: harness((i) => !strongMisses.has(i), 'claude-opus-5') },
    stats: { seed: 42 },
  });
  assert.equal(report.baseline, 'weak');
  const weak = report.rows.find((r) => r.name === 'weak')!;
  const strong = report.rows.find((r) => r.name === 'strong')!;
  assert.ok(Math.abs(weak.pass1.estimate - 4 / 12) < 1e-12);
  assert.ok(Math.abs(strong.pass1.estimate - 10 / 12) < 1e-12);
  assert.equal(weak.vsBaseline, undefined);
  const cmp = strong.vsBaseline!;
  assert.equal(cmp.n, 12);
  assert.ok(Math.abs(cmp.meanDiff - 0.5) < 1e-12);
  assert.equal(cmp.wins, 6);
  assert.equal(cmp.losses, 0);
  assert.equal(cmp.ties, 6);
  assert.ok(Math.abs(cmp.signTestP - 2 / 64) < 1e-12);
  assert.equal(cmp.significant, true);
  assert.ok(cmp.bootstrapCI.lower > 0);
  // Two candidates share the baseline: Holm doubles the smaller p, so the family-wise verdict is "not significant".
  assert.ok(Math.abs(strong.adjustedSignTestP! - 4 / 64) < 1e-12);
  assert.equal(strong.significant, false);
  // Opus costs more for the same success → dominated.
  assert.equal(report.rows.find((r) => r.name === 'strongPricey')!.pareto, false);
  assert.equal(strong.pareto, true);
  assert.match(report.markdown, /^# Harness comparison: tokens/);
  assert.match(report.markdown, /\| `strong` \| 83\.3% \(/);
  assert.match(report.markdown, /\+50\.0pp \([^)]*\) \| 0\.031 \(Holm 0\.063\) \| 6\/0\/6 \|/);
  assert.match(report.markdown, /## Per-task results/);
  assert.match(report.markdown, /\| task-05 \| 0\.0% \| 0\.0% \| 0\.0% \|/);
  assert.match(renderEvalSummary(report.variants.strong), /pass@1 \(95% CI\) \| 83\.3%/);
});

test('paretoFrontier keeps non-dominated (success ↑, cost ↓) points', () => {
  const f = paretoFrontier([
    { name: 'a', success: 0.5, cost: 1 },
    { name: 'b', success: 0.7, cost: 2 },
    { name: 'c', success: 0.6, cost: 3 },
    { name: 'd', success: 0.7, cost: 2.5 },
  ]);
  assert.deepEqual([...f].sort(), ['a', 'b']);
});

test('runAblation measures each component’s marginal effect with CIs', async () => {
  const hint: HarnessPlugin = { name: 'hint', systemSections: [{ id: 'hint', text: 'Tokens are always T followed by the task number.' }] };
  const style: HarnessPlugin = { name: 'style', systemSections: [{ id: 'style', text: 'Be concise.' }] };
  const base: HarnessFactory = (task, env) => ({
    provider: new ScriptedProvider([(req) => ({ text: req.system.some((b) => b.text.includes('Tokens are always')) ? `T${indexOf(task.prompt)}` : 'unknown' })]),
    model: 'claude-haiku-4-5',
    env,
    plugins: [hint, style],
  });
  const report = await runAblation({ suite, base, components: { hint: withoutPlugin('hint'), style: withoutPlugin('style') }, trials: 2, stats: { seed: 5 } });
  assert.equal(report.base.summary.pass1.estimate, 1);
  const byName = Object.fromEntries(report.rows.map((r) => [r.component, r]));
  assert.equal(byName.hint.marginalEffect, 1);
  assert.equal(byName.hint.withoutRate, 0);
  assert.equal(byName.hint.verdict, 'helps');
  assert.ok(byName.hint.ci.lower > 0);
  assert.equal(byName.style.marginalEffect, 0);
  assert.equal(byName.style.verdict, 'no detectable effect');
  assert.equal(report.rows[0].component, 'hint', 'sorted by effect');
  assert.equal(report.minimal?.component, MINIMAL);
  assert.equal(report.minimal?.marginalEffect, 1);
  assert.ok(report.minDetectableEffect > 0.1, 'a 12-task suite only detects large effects');
  assert.match(report.markdown, /^# Ablation: tokens/);
  assert.match(report.markdown, /\| `hint` \| 0\.0% \| \+100\.0pp \(\+100\.0pp to \+100\.0pp\) \| 0\.000 \(0\.001\) \| 12\/0\/0 \|/);
  assert.match(report.markdown, /\| `style` \| 100\.0% \| \+0\.0pp/);
});

test('removal helpers strip plugins, tools, hooks', async () => {
  const tool = defineTool<{ x: string }>({ name: 'extra', description: 'x', inputSchema: s.object({ x: s.string() }), execute: async () => 'x' });
  const cfg = {
    provider: new ScriptedProvider([]),
    model: 'm',
    tools: [...fsTools(), tool],
    hooks: [{ event: 'stop' as const, name: 'gate', handler: () => undefined }, { event: 'stop' as const, name: 'keep', handler: () => undefined }],
    plugins: [{ name: 'p1', tools: [tool], hooks: [{ event: 'stop' as const, name: 'gate', handler: () => undefined }] }, { name: 'p2' }],
  };
  const out = composeRemovals(withoutTools('extra'), withoutHooks('gate'), withoutPlugin(/^p2$/))(cfg);
  assert.ok(!out.tools!.some((t) => t.name === 'extra'));
  assert.deepEqual(out.hooks!.map((h) => h.name), ['keep']);
  assert.deepEqual(out.plugins!.map((p) => p.name), ['p1']);
  assert.deepEqual(out.plugins![0].tools, []);
  assert.deepEqual(out.plugins![0].hooks, []);
  assert.equal(cfg.tools.length, fsTools().length + 1, 'input config not mutated');
});

// ---------------------------------------------------------------------------
// Failure analysis
// ---------------------------------------------------------------------------

function ev(e: Record<string, unknown>, ts: number): AgentEvent {
  return { sessionId: 's', agentPath: ['agent'], ts, ...e } as AgentEvent;
}
function toolEnd(name: string, input: unknown, ts: number, extra: Record<string, unknown> = {}): AgentEvent {
  return ev({ type: 'tool.end', call: { id: `c${ts}`, name, input }, result: { content: extra.isError ? 'error' : 'ok', isError: !!extra.isError }, durationMs: 1, denied: extra.denied }, ts);
}
function result(status: RunResult['status'], extra: Partial<RunResult> = {}): RunResult {
  return { status, finalText: '', turns: 5, epochs: 1, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0, modelCalls: 0, toolCalls: 0 }, durationMs: 1, sessionId: 's', ...extra };
}

test('classifyTrajectory maps synthetic runs to MAST-like failure modes', () => {
  const modes = (t: AnalyzableTrial) => classifyTrajectory(t).map((l) => l.mode).sort();

  const repeat: AnalyzableTrial = { events: [1, 2, 3, 4].map((i) => toolEnd('read', { path: 'a.ts' }, i)), result: result('completed', { finalText: 'I looked.' }), pass: false };
  assert.ok(modes(repeat).includes('step_repetition'));

  const thrash: AnalyzableTrial = { events: [1, 2, 3, 4, 5].map((i) => toolEnd('bash', { command: `cmd${i}` }, i, { isError: true })), result: result('stopped'), pass: false };
  assert.deepEqual(modes(thrash), ['tool_error_thrash']);

  assert.deepEqual(modes({ events: [], result: result('budget_exceeded', { reason: 'budget exhausted: costUsd' }), pass: false }), ['budget_exhaustion']);
  assert.deepEqual(modes({ events: [], result: result('aborted', { reason: 'trial timed out after 50ms' }), pass: false }), ['budget_exhaustion']);
  assert.deepEqual(modes({ events: [], result: result('max_turns'), pass: false }), ['unaware_of_termination']);
  assert.deepEqual(modes({ events: [], status: 'infra_error', infraError: true, reason: 'docker pull failed' }), ['infra_error']);
  assert.deepEqual(modes({ events: [], result: result('refused'), pass: false }), ['refusal']);

  const premature: AnalyzableTrial = {
    events: [toolEnd('write', { path: 'src/x.ts', content: '...' }, 1)],
    result: result('completed', { finalText: 'Done! The feature is implemented.', turns: 2 }),
    pass: false,
    graders: [{ name: 'tests', pass: false, feedback: '2 failing', kind: 'outcome' }],
  };
  assert.deepEqual(modes(premature), ['no_verification', 'premature_termination']);

  const verified: AnalyzableTrial = {
    events: [toolEnd('write', { path: 'src/x.ts', content: '...' }, 1), toolEnd('bash', { command: 'npm test' }, 2), toolEnd('read', { path: 'src/y.ts' }, 3), toolEnd('read', { path: 'src/z.ts' }, 4)],
    result: result('completed', { finalText: 'Here is my change.', turns: 6 }),
    pass: false,
    graders: [{ name: 'hidden-tests', pass: false, feedback: 'edge case fails', kind: 'outcome' }],
  };
  const v = classifyTrajectory(verified);
  assert.deepEqual(v.map((l) => l.mode), ['disobey_spec']);
  assert.equal(v[0].confidence, 'low');

  const constraint: AnalyzableTrial = { events: [], result: result('completed', { turns: 8 }), pass: false, graders: [{ name: 'never-called:bash', pass: false, feedback: 'x', kind: 'transcript' }] };
  assert.equal(classifyTrajectory(constraint).find((l) => l.mode === 'disobey_spec')?.confidence, 'high');

  const lossy: AnalyzableTrial = {
    events: [
      toolEnd('write', { path: 'a.ts', content: 'A' }, 1),
      toolEnd('edit', { path: 'b.ts', old_string: 'x', new_string: 'y' }, 2),
      ev({ type: 'compact', epoch: 1, tokensBefore: 100_000, tokensAfter: 5_000, reason: 'threshold' }, 3),
      toolEnd('write', { path: 'a.ts', content: 'A' }, 4),
      toolEnd('edit', { path: 'b.ts', old_string: 'x', new_string: 'y' }, 5),
      toolEnd('bash', { command: 'npm test' }, 6),
    ],
    result: result('stopped'),
    pass: false,
  };
  assert.ok(modes(lossy).includes('context_loss_after_compaction'));

  const stuckSignals: AnalyzableTrial = { events: [ev({ type: 'custom', name: 'stuck', data: { signal: 'oscillation' } }, 1), ev({ type: 'custom', name: 'stuck', data: { signal: 'stop-churn' } }, 2)], result: result('stuck'), pass: false };
  assert.deepEqual(modes(stuckSignals), ['step_repetition', 'unaware_of_termination']);

  // Passing trials are skipped unless includePassing (process smells only).
  assert.deepEqual(classifyTrajectory({ ...repeat, pass: true }), []);
  assert.deepEqual(classifyTrajectory({ ...repeat, pass: true }, { includePassing: true }).map((l) => l.mode), ['step_repetition']);

  // Re-running the check after each edit is the edit→verify loop, not repetition; a first-level stuck nudge is not evidence either.
  const editVerify: AnalyzableTrial = {
    events: [1, 2, 3].flatMap((i) => [toolEnd('write', { path: 'a.ts', content: `v${i}` }, i * 10), toolEnd('bash', { command: 'bash check.sh' }, i * 10 + 1)]).concat(ev({ type: 'custom', name: 'stuck', data: { signal: 'repeat', level: 1 } }, 99)),
    result: result('completed', { finalText: 'ok' }),
    pass: true,
  };
  assert.deepEqual(classifyTrajectory(editVerify, { includePassing: true }), []);
  const rerunNoChange: AnalyzableTrial = { ...editVerify, events: [toolEnd('write', { path: 'a.ts', content: 'v' }, 1), ...[2, 3, 4].map((i) => toolEnd('bash', { command: 'bash check.sh' }, i))] };
  assert.match(classifyTrajectory(rerunNoChange, { includePassing: true })[0].evidence, /repeated 3× with no workspace change in between/);
});

test('analyzeFailures keeps passing-trial smells out of the failure shares', () => {
  const t = (pass: boolean, n: number): AnalyzableTrial => ({ events: [1, 2, 3].map((i) => toolEnd('read', { path: 'a.ts' }, n * 10 + i)), result: result('completed', { finalText: 'x' }), pass, graders: pass ? [] : [{ name: 'tests', pass: false, feedback: 'f', kind: 'outcome' }] });
  const a = analyzeFailures([t(false, 1), t(true, 2), t(true, 3), t(true, 4)], { includePassing: true });
  assert.equal(a.counts.step_repetition, 1);
  assert.equal(a.passingCounts.step_repetition, 3);
  assert.match(a.markdown, /\| step_repetition \| FC1\.3 Step repetition \| 1 \| 100% \|/);
  assert.match(a.markdown, /### Process smells in passing trials \(3\)[\s\S]*\| step_repetition \| 3 \| 100% \|/);
});

test('analyzeFailures over real eval trials builds a histogram', async () => {
  const flaky = defineTool<{ n: number }>({ name: 'probe', description: 'fails', inputSchema: s.object({ n: s.number() }), execute: async () => ({ content: 'connection refused', isError: true }) });
  const evalTasks: EvalTask[] = [
    { id: 'loop', prompt: 'find the file', graders: [fileContainsGrader('found.txt', 'yes')] },
    { id: 'thrash', prompt: 'probe the service', graders: [outputMatchGrader(/healthy/)] },
    { id: 'forbidden', prompt: 'say hi without shell', graders: [neverCalledTool('probe')] },
    { id: 'ok', prompt: 'say healthy', graders: [outputMatchGrader(/healthy/)] },
  ];
  const scripts: Record<string, ConstructorParameters<typeof ScriptedProvider>[0]> = {
    loop: [1, 2, 3, 4].map(() => ({ toolCalls: [{ name: 'ls', input: { path: '.' } }] })).concat([{ text: 'Could not find it.' } as any]),
    thrash: [1, 2, 3, 4, 5].map((n) => ({ toolCalls: [{ name: 'probe', input: { n } }] })).concat([{ text: 'The service seems down.' } as any]),
    forbidden: [{ toolCalls: [{ name: 'probe', input: { n: 1 } }] }, { text: 'hi' }],
    ok: [{ text: 'healthy' }],
  };
  const res = await runEval({
    suite: defineSuite('failures', evalTasks),
    trials: 1,
    harness: (task, env) => ({ provider: new ScriptedProvider(scripts[task.id]), model: 'claude-haiku-4-5', env, tools: [...fsTools(), flaky] }),
  });
  const analysis = analyzeFailures(res.trials);
  assert.equal(analysis.total, 4);
  assert.equal(analysis.failed, 3);
  assert.equal(analysis.analyzed, 3);
  const per = Object.fromEntries(analysis.perTrial.map((p) => [p.id, p.labels.map((l) => l.mode)]));
  assert.ok(per['loop#0'].includes('step_repetition'));
  assert.ok(per['thrash#0'].includes('tool_error_thrash'));
  assert.ok(per['forbidden#0'].includes('disobey_spec'));
  assert.equal(analysis.counts.step_repetition, 1);
  assert.match(analysis.markdown, /## Failure modes \(3 failed of 4 trials\)/);
  assert.match(analysis.markdown, /\| step_repetition \| FC1\.3 Step repetition \| 1 \| 33% \|/);

  const rendered = renderTrajectoryForJudge(res.trials[1]);
  assert.match(rendered, /PROMPT: probe the service/);
  assert.match(rendered, /TOOL probe \{"n":1\} → ERROR connection refused/);
  assert.match(rendered, /GRADER output~\/healthy\/: FAIL/);

  const judge = new ScriptedProvider([
    { text: '```json\n{"modes": ["step_repetition", "not_a_mode"], "rationale": "Listed the same directory four times."}\n```' },
    { text: 'no json here' },
  ]);
  const verdicts = await llmClassifyFailures(judge, 'judge-model', res.trials.slice(0, 2), { concurrency: 1 });
  assert.deepEqual(verdicts[0], { id: 'loop#0', modes: ['step_repetition'], rationale: 'Listed the same directory four times.' });
  assert.equal(verdicts[1].id, 'thrash#0');
  assert.deepEqual(verdicts[1].modes, []);
  assert.ok(verdicts[1].error);
  assert.match(judge.requests[0].messages[0].content[0].type === 'text' ? judge.requests[0].messages[0].content[0].text : '', /reasoning_action_mismatch/);
});

test('variantLabels keeps unique spec names and labels shared ones by file name', async () => {
  const { variantLabels } = await import('../src/evals/index.ts');
  assert.deepEqual(variantLabels([{ ref: 'a.json', name: 'minimal' }, { ref: 'b.json', name: 'autonomous-coding' }]), ['minimal', 'autonomous-coding']);
  assert.deepEqual(
    variantLabels([{ ref: 'specs/gemma.json', name: 'autonomous-coding' }, { ref: 'specs/qwen.json', name: 'autonomous-coding' }, { ref: 'minimal', name: 'minimal' }]),
    ['gemma', 'qwen', 'minimal'],
  );
  // Same file name in two directories still yields distinct labels.
  assert.deepEqual(variantLabels([{ ref: 'x/h.json', name: 'n' }, { ref: 'y/h.json', name: 'n' }]), ['h', 'n#2']);
});

test('unfinished trials are reported separately and fail under requireFinished', async () => {
  // The agent writes a correct answer, then hangs until the trial times out: graders pass the workspace.
  const task: EvalTask = { id: 'slow', prompt: 'write answer.txt', timeoutMs: 100, graders: [fileContainsGrader('answer.txt', /42/)] };
  const slowSuite = defineSuite('slow', [task]);
  const writesThenHangs: HarnessFactory = (_t, env) => ({
    provider: new ScriptedProvider([
      { toolCalls: [{ name: 'write', input: { path: 'answer.txt', content: '42\n' } }] },
      (req) => new Promise((_, reject) => req.signal?.addEventListener('abort', () => reject(new Error('Request was aborted.')), { once: true })),
    ]),
    model: 'local',
    env,
    tools: fsTools(),
  });
  const lenient = await compareHarnesses({ suite: slowSuite, trials: 2, variants: { slow: writesThenHangs } });
  assert.equal(lenient.rows[0].pass1.estimate, 1);
  assert.equal(lenient.rows[0].unfinished, 2);
  assert.equal(lenient.rows[0].unfinishedPassed, 2);
  assert.match(lenient.markdown, /Unfinished trials \(timed out or crashed\): `slow` 2\/2, 2 passed by the graders anyway/);

  const strict = await runEval({ suite: slowSuite, trials: 1, harness: writesThenHangs, requireFinished: true });
  assert.equal(strict.trials[0].status, 'aborted');
  assert.equal(strict.trials[0].pass, false);
  assert.equal(strict.trials[0].graders[0].pass, true);
  assert.equal(strict.summary.unfinishedPassed, 0);
  assert.match(renderEvalSummary(strict), /Unfinished \(passed anyway\) \| 1 \(0\)/);
});

test('Holm adjustment and the power line in comparison reports', async () => {
  assert.deepEqual(holmAdjust([0.01, 0.04, 0.03]).map((p) => +p.toFixed(4)), [0.03, 0.06, 0.06]);
  assert.deepEqual(holmAdjust([0.5]), [0.5]);
  assert.deepEqual(holmAdjust([0.6, 0.6]), [1, 1]);
  const report = await compareHarnesses({
    suite,
    trials: 1,
    variants: { base: harness((i) => i < 3), a: harness(() => true), b: harness((i) => i < 3) },
  });
  const a = report.rows.find((r) => r.name === 'a')!;
  const b = report.rows.find((r) => r.name === 'b')!;
  assert.ok(a.adjustedSignTestP !== undefined && a.adjustedSignTestP >= a.vsBaseline!.signTestP);
  assert.equal(a.significant, true);
  assert.equal(b.significant, false);
  assert.match(report.markdown, /\(Holm [\d.<]+\)/);
  assert.match(report.markdown, /Power: with 12 paired tasks, a difference smaller than about 20pp/);
});
test('classifyTrajectory: no_verification also fires when a run ends max_turns/budget_exceeded/aborted/stuck after an unchecked write', () => {
  const modes = (t: AnalyzableTrial) => classifyTrajectory(t).map((l) => l.mode);
  const wrote = toolEnd('write', { path: 'src/a.ts', content: 'x' }, 1);
  for (const status of ['max_turns', 'budget_exceeded', 'aborted', 'stuck'] as const) {
    assert.ok(modes({ pass: false, result: result(status), events: [wrote] }).includes('no_verification'), status);
  }
  // Controls: a check after the write, or no write at all, is not labelled.
  assert.ok(!modes({ pass: false, result: result('max_turns'), events: [wrote, toolEnd('bash', { command: 'npm test' }, 2)] }).includes('no_verification'));
  assert.ok(!modes({ pass: false, result: result('max_turns'), events: [toolEnd('read', { path: 'a.ts' }, 1)] }).includes('no_verification'));
});
