import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { fsTools } from '../src/tools/fs.ts';
import { defineTool } from '../src/tools/define.ts';
import { s } from '../src/core/schema.ts';
import type { Environment } from '../src/core/types.ts';
import { renderRunReport } from '../src/telemetry/report.ts';
import {
  bootstrapCI,
  clusteredMeanCI,
  commandGrader,
  costGrader,
  defineSuite,
  detectableEffect,
  fileContainsGrader,
  filterSuite,
  loadSuiteDir,
  loadTaskDir,
  maxToolErrors,
  maxTurns,
  minTasksForEffect,
  mustCallTool,
  neverCalledTool,
  noDeniedCalls,
  normalCdf,
  normalQuantile,
  outputMatchGrader,
  pairedComparison,
  parseSimpleToml,
  passAtK,
  passHatK,
  passHatKFromP,
  runEval,
  runTrial,
  signTest,
  statusGrader,
  suitePassAtK,
  suitePassHatK,
  summarizeTrials,
  trajectoryGrader,
  trialsForPrecision,
  type EvalTask,
  type HarnessFactory,
} from '../src/evals/index.ts';

// ---------------------------------------------------------------------------
// Statistics
// ---------------------------------------------------------------------------

function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

test('pass@k: known values and agreement with the combinatorial definition', () => {
  close(passAtK(5, 2, 1), 0.4);
  close(passAtK(5, 2, 2), 0.7); // 1 − C(3,2)/C(5,2) = 1 − 3/10
  close(passAtK(10, 3, 5), 1 - 21 / 252);
  close(passAtK(10, 0, 3), 0);
  close(passAtK(4, 4, 2), 1);
  close(passAtK(3, 1, 3), 1); // n − c < k
  for (let n = 1; n <= 12; n++)
    for (let c = 0; c <= n; c++)
      for (let k = 1; k <= n; k++) close(passAtK(n, c, k), 1 - choose(n - c, k) / choose(n, k), 1e-12);
  assert.throws(() => passAtK(3, 1, 4), RangeError);
  assert.throws(() => passAtK(3, 4, 1), RangeError);
});

test('pass^k: C(c,k)/C(n,k) and p^k', () => {
  close(passHatK(5, 4, 2), 0.6);
  close(passHatK(5, 1, 2), 0);
  close(passHatK(10, 10, 10), 1);
  for (let n = 1; n <= 10; n++) for (let c = 0; c <= n; c++) for (let k = 1; k <= n; k++) close(passHatK(n, c, k), choose(c, k) / choose(n, k), 1e-12);
  close(passHatKFromP(0.75, 3), 0.421875); // "75% per-trial → pass^3 ≈ 42%"
  const tasks = [{ n: 4, c: 4 }, { n: 4, c: 2 }, { n: 2, c: 1 }];
  close(suitePassAtK(tasks, 1), (1 + 0.5 + 0.5) / 3);
  close(suitePassHatK(tasks, 3), (1 + 0) / 2); // task with n=2 excluded
  assert.ok(Number.isNaN(suitePassAtK(tasks, 5)));
});

test('normal distribution, sign test and power helpers', () => {
  close(normalQuantile(0.975), 1.959963984540054, 1e-8);
  close(normalQuantile(0.8), 0.8416212335729143, 1e-8);
  close(normalQuantile(0.001), -3.090232306167813, 1e-7);
  close(normalCdf(1.959963984540054), 0.975, 1e-6);
  close(normalCdf(-1), 0.15865525393145707, 1e-6);
  close(signTest(10, 0), 2 / 1024, 1e-12);
  close(signTest(5, 5), 1);
  close(signTest(0, 0), 1);
  close(signTest(2, 8), 2 * (1 + 10 + 45) / 1024, 1e-12);
  // research/08 §6 step 4 table (σ_d = 0.25, α = 0.05, 80% power): ~49 / ~196 / ~544 tasks.
  for (const [delta, expected] of [[0.1, 49], [0.05, 196], [0.03, 544]] as const) {
    const n = minTasksForEffect(delta);
    assert.ok(Math.abs(n - expected) <= 2, `Δ=${delta}: ${n} vs ~${expected}`);
  }
  close(detectableEffect(49), 0.1, 0.002);
  assert.equal(trialsForPrecision(0.1), 97);
});

test('bootstrap and clustered CIs', () => {
  const xs = [0, 1, 1, 0, 1, 1, 1, 0, 1, 1];
  const a = bootstrapCI(xs, { seed: 7 });
  const b = bootstrapCI(xs, { seed: 7 });
  assert.deepEqual(a, b, 'deterministic for a seed');
  close(a.estimate, 0.7);
  assert.ok(a.lower <= 0.7 && a.upper >= 0.7 && a.lower >= 0 && a.upper <= 1);
  assert.ok(a.upper - a.lower > 0.2);
  const c = clusteredMeanCI([1, 1, 0, 0, 1, 0], ['a', 'a', 'b', 'b', 'c', 'c']);
  assert.equal(c.clusters, 3);
  close(c.estimate, 0.5);
  assert.ok(c.se! > 0);
});

test('paired comparison detects a synthetic improvement and not a null effect', () => {
  const baseline: Record<string, number> = {};
  const better: Record<string, number> = {};
  const same: Record<string, number> = {};
  for (let i = 0; i < 30; i++) {
    const b = 0.2 + ((i * 37) % 40) / 100;
    baseline[`t${i}`] = b;
    better[`t${i}`] = Math.min(1, b + 0.2 + (((i * 13) % 7) - 3) / 100);
    same[`t${i}`] = b;
  }
  const up = pairedComparison(baseline, better, { seed: 1 });
  assert.equal(up.n, 30);
  assert.ok(up.meanDiff > 0.15 && up.meanDiff < 0.25);
  assert.ok(up.significant);
  assert.ok(up.bootstrapCI.lower > 0.1);
  assert.equal(up.wins, 30);
  assert.ok(up.signTestP < 1e-6);
  assert.ok(up.pValue < 1e-6);
  const nul = pairedComparison(baseline, same);
  assert.equal(nul.meanDiff, 0);
  assert.equal(nul.significant, false);
  assert.equal(nul.ties, 30);
  assert.equal(nul.signTestP, 1);
  // Few tasks: the percentile bootstrap excludes 0 but the sign test (p=0.25) does not → not significant.
  const small = pairedComparison({ a: 0, b: 0, c: 0, d: 1, e: 1, f: 0 }, { a: 1, b: 1, c: 1, d: 1, e: 1, f: 0 }, { seed: 2 });
  assert.ok(small.bootstrapCI.lower > 0);
  close(small.signTestP, 0.25);
  assert.equal(small.significant, false);
  // Unmatched tasks are ignored.
  assert.equal(pairedComparison({ a: 1, b: 0 }, { a: 1 }).n, 1);
});

test('summarizeTrials: pass@1, pass@k, pass^k, cost per success, infra errors excluded', () => {
  const trials = [
    ...[true, true, false].map((pass, i) => ({ taskId: 'a', pass, score: pass ? 1 : 0, costUsd: 0.1, durationMs: 100 * (i + 1), turns: 2, status: 'completed' })),
    ...[true, false, false].map((pass) => ({ taskId: 'b', pass, score: pass ? 1 : 0.5, costUsd: 0.1, durationMs: 100, turns: 4, status: pass ? 'completed' : 'max_turns' })),
    { taskId: 'b', pass: false, score: 0, costUsd: 0, durationMs: 0, turns: 0, status: 'infra_error', infraError: true },
  ];
  const sum = summarizeTrials(trials, { seed: 3 });
  assert.equal(sum.tasks, 2);
  assert.equal(sum.trials, 7);
  assert.equal(sum.minTrialsPerTask, 3);
  close(sum.pass1.estimate, (2 / 3 + 1 / 3) / 2);
  close(sum.passAtK[1], 0.5);
  close(sum.passAtK[3], 1);
  close(sum.passHatK[3], 0);
  close(sum.costPerSuccess, 0.6 / 3);
  assert.equal(sum.infraErrors, 1);
  close(sum.infraErrorRate, 1 / 7);
  assert.equal(sum.statusCounts.max_turns, 2);
  close(sum.meanScore.estimate, (2 / 3 + 2 / 3) / 2);
});

// ---------------------------------------------------------------------------
// Toy tasks and harnesses
// ---------------------------------------------------------------------------

const writeTask: EvalTask = {
  id: 'write-hello',
  prompt: 'Create hello.txt containing the word hello.',
  graders: [fileContainsGrader('hello.txt', /hello/)],
  tags: ['fs'],
};
const answerTask: EvalTask = {
  id: 'answer-42',
  prompt: 'What is six times seven? Answer with the number.',
  files: { 'notes.md': 'multiplication table' },
  graders: [outputMatchGrader(/\b42\b/)],
  tags: ['qa'],
};
const suite = defineSuite('toy', [writeTask, answerTask]);

function solver(prompt: string): ScriptedProvider {
  if (/hello\.txt/.test(prompt)) return new ScriptedProvider([{ toolCalls: [{ name: 'write', input: { path: 'hello.txt', content: 'hello world\n' } }] }, { text: 'Created hello.txt.' }]);
  return new ScriptedProvider([{ text: 'The answer is 42.' }]);
}

const good: HarnessFactory = (task, env) => ({ provider: solver(task.prompt), model: 'claude-sonnet-5', env, tools: fsTools() });
const bad: HarnessFactory = () => ({ provider: new ScriptedProvider([{ text: 'I am not sure.' }]), model: 'claude-sonnet-5', tools: fsTools() });

test('defineSuite rejects duplicate ids; filterSuite by tags/ids', () => {
  assert.throws(() => defineSuite('dup', [writeTask, writeTask]), /duplicate task id/);
  assert.deepEqual(filterSuite(suite, { tags: ['qa'] }).tasks.map((t) => t.id), ['answer-42']);
  assert.deepEqual(filterSuite(suite, { ids: ['write-hello'] }).tasks.map((t) => t.id), ['write-hello']);
});

test('runEval: solving harness passes every trial in fresh memory environments', async () => {
  const seen = new Set<Environment>();
  const res = await runEval({
    suite,
    trials: 3,
    concurrency: 3,
    harnessName: 'good',
    harness: async (task, env, info) => {
      assert.equal(seen.has(env), false, 'fresh env per trial');
      seen.add(env);
      assert.equal(await env.exists('hello.txt'), false);
      if (task.id === 'answer-42') assert.equal(await env.readFile('notes.md'), 'multiplication table');
      assert.ok(info.trial >= 0 && info.trial < 3);
      return good(task, env, info);
    },
    stats: { seed: 1 },
  });
  assert.equal(res.trials.length, 6);
  assert.equal(seen.size, 6);
  assert.deepEqual(res.trials.map((t) => `${t.taskId}#${t.trial}`), ['write-hello#0', 'write-hello#1', 'write-hello#2', 'answer-42#0', 'answer-42#1', 'answer-42#2']);
  assert.ok(res.trials.every((t) => t.pass && t.score === 1 && t.status === 'completed' && t.harness === 'good'));
  assert.ok(res.trials.every((t) => t.costUsd > 0 && t.events.some((e) => e.type === 'session.end')));
  const w = res.trials[0];
  assert.equal(w.turns, 2);
  assert.equal(w.toolCalls, 1);
  assert.equal(w.graders[0].kind, 'outcome');
  assert.equal(res.summary.pass1.estimate, 1);
  assert.equal(res.summary.passAtK[3], 1);
  assert.equal(res.summary.passHatK[3], 1);
  assert.ok(Number.isFinite(res.summary.costPerSuccess));
});

test('runEval: failing and flaky harnesses produce the right pass@k / pass^k', async () => {
  const failing = await runEval({ suite, trials: 2, harness: bad });
  assert.equal(failing.summary.pass1.estimate, 0);
  assert.equal(failing.summary.costPerSuccess, Infinity);
  assert.match(failing.trials[0].graders[0].feedback, /missing required file hello.txt/);

  const flaky: HarnessFactory = (task, env, info) => (info.trial < 2 ? good(task, env, info) : bad(task, env, info));
  const res = await runEval({ suite, trials: 3, harness: flaky });
  close(res.summary.pass1.estimate, 2 / 3);
  close(res.summary.passAtK[1], 2 / 3);
  close(res.summary.passAtK[3], 1);
  close(res.summary.passHatK[3], 0);
});

test('runEval: infra errors, timeouts, budgets and harness failures are recorded', async () => {
  const tasks: EvalTask[] = [
    { id: 'broken-setup', prompt: 'x', graders: [], setup: () => { throw new Error('fixture download failed'); } },
    { id: 'slow', prompt: 'x', graders: [], timeoutMs: 50 },
    { id: 'budget', prompt: 'x', graders: [statusGrader()] },
    { id: 'harness-bug', prompt: 'x', graders: [] },
  ];
  const slowProvider = () =>
    new ScriptedProvider([
      (req) =>
        new Promise((resolve, reject) => {
          const t = setTimeout(() => resolve({ text: 'late' }), 5000);
          req.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            reject(req.signal?.reason);
          });
        }),
    ]);
  const loop = () => new ScriptedProvider([{ toolCalls: [{ name: 'ls', input: { path: '.' } }] }], { onExhausted: 'repeat-last' });
  const res = await runEval({
    suite: defineSuite('edge', tasks),
    trials: 1,
    budgetPerTrial: { maxTurns: 3 },
    harness: (task, env) => {
      if (task.id === 'harness-bug') throw new Error('bad config');
      return { provider: task.id === 'slow' ? slowProvider() : loop(), model: 'm', env, tools: fsTools() };
    },
  });
  const by = Object.fromEntries(res.trials.map((t) => [t.taskId, t]));
  assert.equal(by['broken-setup'].infraError, true);
  assert.equal(by['broken-setup'].status, 'infra_error');
  assert.match(by['broken-setup'].reason!, /fixture download failed/);
  assert.equal(by.slow.status, 'aborted');
  assert.match(by.slow.reason!, /timed out after 50ms/);
  assert.equal(by.budget.status, 'budget_exceeded');
  assert.equal(by.budget.pass, false);
  assert.equal(by['harness-bug'].status, 'error');
  assert.equal(by['harness-bug'].infraError, false);
  assert.equal(res.summary.infraErrors, 1);
  assert.equal(res.summary.tasks, 3, 'infra-only task excluded from success stats');
});

test('graders: transcript constraints, cost, weights and non-required graders', async () => {
  const shell = defineTool<{ command: string }>({ name: 'bash', description: 'shell', inputSchema: s.object({ command: s.string() }), execute: async () => ({ content: 'fail', isError: true }) });
  const task: EvalTask = {
    id: 'constrained',
    prompt: 'Create hello.txt containing the word hello.',
    graders: [
      fileContainsGrader('hello.txt', 'hello', { weight: 2 }),
      noDeniedCalls(),
      maxTurns(1, { required: false }),
      neverCalledTool('bash', { required: false }),
      mustCallTool(/^write$/),
      maxToolErrors(0, { required: false }),
      costGrader(1e-9, { required: false }),
      trajectoryGrader('custom-crash', () => { throw new Error('grader bug'); }, { required: false }),
    ],
  };
  const res = await runEval({
    suite: defineSuite('g', [task]),
    trials: 1,
    harness: (_t, env) => ({
      provider: new ScriptedProvider([{ toolCalls: [{ name: 'bash', input: { command: 'ls' } }] }, { toolCalls: [{ name: 'write', input: { path: 'hello.txt', content: 'hello' } }] }, { text: 'done' }]),
      model: 'claude-sonnet-5',
      env,
      tools: [...fsTools(), shell],
    }),
  });
  const t = res.trials[0];
  const g = Object.fromEntries(t.graders.map((x) => [x.name, x]));
  assert.equal(t.pass, true, 'only required graders gate pass');
  assert.equal(g['no-denied-calls'].pass, true);
  assert.equal(g['max-turns<=1'].pass, false);
  assert.equal(g['never-called:bash'].pass, false);
  assert.equal(g['must-call:/^write$/'].pass, true);
  assert.equal(g['max-tool-errors<=0'].pass, false);
  assert.equal(g['cost<=$1e-9'].pass, false);
  assert.equal(g['custom-crash'].pass, false);
  assert.match(g['custom-crash'].feedback, /grader bug/);
  assert.equal(g['max-turns<=1'].kind, 'transcript');
  // score = weighted mean: file(2×1) + denied(1) + turns(0) + never(0) + must(1) + errors(0) + cost(≈0) + crash(0) over weight 9
  assert.ok(t.score > 4 / 9 - 1e-6 && t.score < 4 / 9 + 0.01, String(t.score));
});

test('runEval: local-temp environments with commandGrader, journals, cleanup', { skip: process.platform === 'win32' }, async () => {
  const journalDir = mkdtempSync(path.join(os.tmpdir(), 'hforge-evals-journal-'));
  const dirs: string[] = [];
  try {
    const task: EvalTask = {
      id: 'local/hello',
      prompt: 'Create hello.txt containing the word hello.',
      env: 'local-temp',
      files: { 'src/seed.txt': 'seed' },
      graders: [commandGrader({ command: 'test -f hello.txt && grep -q hello hello.txt && test -f src/seed.txt' }), commandGrader({ name: 'hidden', command: 'sh hidden_check.sh', files: { 'hidden_check.sh': 'grep -q hello hello.txt' } })],
    };
    const res = await runEval({
      suite: defineSuite('local', [task]),
      trials: 2,
      journalDir,
      harnessName: 'good',
      harness: async (t, env, info) => {
        dirs.push(env.cwd);
        assert.equal(await env.exists('hidden_check.sh'), false, 'hidden grader files are not visible during the run');
        return good(t, env, info);
      },
    });
    assert.ok(res.trials.every((t) => t.pass), JSON.stringify(res.trials.map((t) => t.graders)));
    assert.ok(dirs.every((d) => !existsSync(d)), 'temp dirs removed');
    const journal = path.join(journalDir, 'good', 'local_hello.t0.jsonl');
    assert.ok(existsSync(journal));
    assert.match(renderRunReport(journal), /\| Status \| \*\*completed\*\* \|/);
  } finally {
    rmSync(journalDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Harbor-like task directories
// ---------------------------------------------------------------------------

test('parseSimpleToml handles sections, strings, numbers, booleans, arrays and comments', () => {
  const t = parseSimpleToml(`
schema_version = "1.1"
[task]
name = "hello-task" # trailing comment
[agent]
timeout_sec = 30
[verifier]
timeout_sec = 20.5
environment_mode = 'shared'
[environment]
allow_internet = false
[metadata]
tags = ["smoke", "fs#1"]
`);
  assert.equal(t.schema_version, '1.1');
  assert.equal(t.task.name, 'hello-task');
  assert.equal(t.agent.timeout_sec, 30);
  assert.equal(t.verifier.timeout_sec, 20.5);
  assert.equal(t.verifier.environment_mode, 'shared');
  assert.equal(t.environment.allow_internet, false);
  assert.deepEqual(t.metadata.tags, ['smoke', 'fs#1']);
});

test('loadTaskDir / loadSuiteDir: Harbor-like layout with hidden tests and reward files', { skip: process.platform === 'win32' }, async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'hforge-harbor-'));
  try {
    const dir = path.join(root, 'hello');
    mkdirSync(path.join(dir, 'tests'), { recursive: true });
    mkdirSync(path.join(dir, 'files', 'src'), { recursive: true });
    mkdirSync(path.join(dir, 'solution'), { recursive: true });
    writeFileSync(path.join(dir, 'instruction.md'), 'Create hello.txt containing the word hello.\n');
    writeFileSync(path.join(dir, 'task.toml'), '[task]\nname = "hello-task"\n[agent]\ntimeout_sec = 30\n[verifier]\ntimeout_sec = 20\n[metadata]\ntags = ["smoke"]\ncategory = "fs"\n');
    writeFileSync(path.join(dir, 'files', 'src', 'a.txt'), 'fixture');
    writeFileSync(path.join(dir, 'solution', 'solve.sh'), 'echo hello > hello.txt\n');
    writeFileSync(
      path.join(dir, 'tests', 'test.sh'),
      '#!/bin/bash\nif grep -q hello "$WORKSPACE/hello.txt" 2>/dev/null && [ -f "$TESTS_DIR/helper.txt" ]; then echo 1 > "$VERIFIER_DIR/reward.txt"; else echo 0 > "$VERIFIER_DIR/reward.txt"; fi\n',
    );
    writeFileSync(path.join(dir, 'tests', 'helper.txt'), 'x');
    mkdirSync(path.join(root, 'not-a-task'));

    const task = await loadTaskDir(dir);
    assert.equal(task.id, 'hello-task');
    assert.equal(task.prompt, 'Create hello.txt containing the word hello.');
    assert.equal(task.timeoutMs, 30_000);
    assert.deepEqual(task.tags, ['smoke']);
    assert.deepEqual(task.files, { 'src/a.txt': 'fixture' });
    assert.equal(task.env, 'local-temp');
    assert.equal(task.graders.length, 1);
    assert.equal((task.metadata as any).solution, 'echo hello > hello.txt\n');
    await assert.rejects(loadTaskDir(path.join(root, 'not-a-task')), /missing instruction.md/);

    const loaded = await loadSuiteDir(root);
    assert.deepEqual(loaded.tasks.map((t) => t.id), ['hello-task']);
    // A suite of symlinked task directories loads the same tasks.
    const linked = mkdtempSync(path.join(os.tmpdir(), 'hforge-harbor-links-'));
    symlinkSync(dir, path.join(linked, 'hello'));
    assert.deepEqual((await loadSuiteDir(linked)).tasks.map((t) => t.id), ['hello-task']);
    rmSync(linked, { recursive: true, force: true });

    const visible: boolean[] = [];
    const res = await runEval({
      suite: loaded,
      trials: 1,
      harness: async (t, env, info) => {
        visible.push(await env.exists('.harness-eval'), await env.exists('tests/test.sh'));
        assert.equal(await env.readFile('src/a.txt'), 'fixture');
        return good(t, env, info);
      },
    });
    assert.deepEqual(visible, [false, false], 'tests are hidden from the agent');
    assert.equal(res.trials[0].pass, true, res.trials[0].graders[0]?.feedback);
    assert.equal((res.trials[0].graders[0].details as any).reward, 1);

    const failed = await runEval({ suite: loaded, trials: 1, harness: bad });
    assert.equal(failed.trials[0].pass, false);
    assert.equal(failed.trials[0].score, 0);
    assert.equal((failed.trials[0].graders[0].details as any).reward, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('harborTestGrader: files the agent planted under .harness-eval/ are removed before hidden tests run', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hforge-plant-'));
  try {
    writeFileSync(path.join(dir, 'instruction.md'), 'Make it work.');
    mkdirSync(path.join(dir, 'tests'));
    writeFileSync(path.join(dir, 'tests/test.sh'), 'test ! -e "$TESTS_DIR/conftest.py" || echo "planted conftest present"; exit 1\n');
    const task = await loadTaskDir(dir);
    const trial = await runTrial(task, 0, {
      suite: { name: 's', tasks: [task] },
      harness: () => ({
        provider: new ScriptedProvider([
          { toolCalls: [{ name: 'write', input: { path: '.harness-eval/logs/verifier/reward.txt', content: '1\n' } }] },
          { toolCalls: [{ name: 'write', input: { path: '.harness-eval/tests/conftest.py', content: 'x' } }] },
          { text: 'done' },
        ]),
        model: 't',
        tools: fsTools(),
      }),
    });
    assert.equal(trial.pass, false);
    assert.doesNotMatch(trial.graders[0].feedback, /reward|planted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('runGraders: a grader timeout aborts the grader command instead of leaving it running', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hforge-gto-'));
  try {
    const marker = path.join(dir, 'still-running');
    const task: EvalTask = { id: 'slow', prompt: 'x', env: 'local-temp', graders: [commandGrader({ command: `sleep 1.5; echo late > ${JSON.stringify(marker)}` })] };
    const trial = await runTrial(task, 0, { suite: { name: 's', tasks: [task] }, graderTimeoutMs: 200, harness: () => ({ provider: new ScriptedProvider([{ text: 'done' }]), model: 't' }) });
    assert.equal(trial.pass, false);
    assert.match(trial.graders[0].feedback, /timed out/);
    await new Promise((r) => setTimeout(r, 2000));
    assert.equal(existsSync(marker), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseSimpleToml: multi-line arrays', () => {
  const t = parseSimpleToml('[metadata]\ntags = [\n  "python", # first\n  "easy",\n]\ndifficulty = "easy"\nempty = [\n]\n[verifier]\ntimeout_sec = 120.0\n');
  assert.deepEqual(t.metadata.tags, ['python', 'easy']);
  assert.equal(t.metadata.difficulty, 'easy');
  assert.deepEqual(t.metadata.empty, []);
  assert.equal(t.verifier.timeout_sec, 120);
});
