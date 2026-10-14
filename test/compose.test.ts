import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLUEPRINTS, getBlueprint } from '../src/compose/blueprints.ts';
import { buildHarness } from '../src/compose/build.ts';
import { listComponents } from '../src/compose/registry.ts';
import { recommendHarness, specFromRecommendation } from '../src/compose/recommend.ts';
import { profileFor } from '../src/compose/profiles.ts';
import { mergeSpec, validateSpec } from '../src/compose/spec.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { AnthropicProvider } from '../src/providers/anthropic.ts';
import { OpenAICompatibleProvider } from '../src/providers/openai-compatible.ts';

const ok = { exitCode: 0, stdout: 'ok', stderr: '', durationMs: 1 };

test('every blueprint validates and builds with a scripted provider', async () => {
  for (const b of BLUEPRINTS) {
    const spec = b.build({ verify: ['npm test'], outputFile: 'OUT.md' });
    assert.deepEqual(validateSpec(spec), [], b.name);
    const env = new MemoryEnvironment().onExec(() => ok);
    const h = await buildHarness({ ...spec, telemetry: { console: false } }, { provider: new ScriptedProvider([{ text: 'done' }]), env, task: 'do it' });
    assert.ok(h.config.tools!.length >= 0);
    assert.match(h.describe(), new RegExp(`Harness: ${b.name}`));
  }
});

test('autonomous-coding harness runs to verified completion via goal tool', async () => {
  const env = new MemoryEnvironment().onExec((cmd) => (cmd.startsWith('npm test') ? ok : cmd.startsWith('git') ? { exitCode: 128, stdout: '', stderr: 'not a repo', durationMs: 1 } : undefined));
  const spec = getBlueprint('autonomous-coding').build({ verify: ['npm test'] });
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'write', input: { path: 'src/f.ts', content: 'export const f = () => 1;\n' } }] },
    { toolCalls: [{ name: 'update_goal', input: { status: 'complete', summary: 'implemented f', evidence: ['npm test'] } }] },
    { text: 'Implemented f; tests pass.' },
  ]);
  const h = await buildHarness({ ...spec, telemetry: {} }, { provider, env, task: 'implement f' });
  assert.ok(h.components.includes('autonomy/goal'));
  assert.ok(h.config.tools!.some((t) => t.name === 'update_goal') || h.config.plugins!.some((p) => p.tools?.some((t) => t.name === 'update_goal')));
  const r = await h.run('implement f');
  assert.equal(r.status, 'completed', r.reason ?? '');
  const sys = JSON.stringify(provider.requests[0].system);
  assert.match(sys, /running autonomously/);
  assert.match(sys, /<objective>/);
});

test('model profiles select edit format per family', () => {
  assert.equal(profileFor('gpt-5.3-codex').editFormat, 'apply_patch');
  assert.equal(profileFor('claude-opus-5').id, 'claude-frontier');
  assert.equal(profileFor('claude-haiku-4-5').id, 'claude');
  assert.equal(profileFor('qwen3-coder').thinkTool, true);
  // Ollama-style tags for open-weights families must not fall back to the Claude profile.
  assert.equal(profileFor('gemma4:26b-nvfp4').id, 'open-weights');
  assert.equal(profileFor('hf.co/unsloth/Qwen3.8-27B-GGUF:UD-IQ4_XS').id, 'open-weights');
  assert.equal(profileFor('phi4-mini').id, 'open-weights');
  assert.equal(profileFor('gemini-3-pro').id, 'gemini');
});

test('recommendHarness maps task shapes to blueprints', () => {
  assert.equal(recommendHarness('Fix the crash when parsing empty CSV files', { verifyCommands: ['npm test'] }).blueprint, 'bugfix-repro');
  assert.equal(recommendHarness('Investigate why the checkout service had an outage last night').blueprint, 'ops-investigation');
  assert.equal(recommendHarness('Write a README and architecture guide for this repo').blueprint, 'doc-writer');
  assert.equal(recommendHarness('Burn down the backlog in PLAN.md', { planFile: 'PLAN.md' }).blueprint, 'overnight-backlog');
  assert.equal(recommendHarness('Speed up the test suite', { metricCommand: './bench.sh' }).blueprint, 'metric-optimizer');
  assert.equal(recommendHarness('Review the last commit for bugs').blueprint, 'code-review');
  assert.equal(recommendHarness('Research how competitors price their API and write a report').blueprint, 'research-report');
  assert.equal(recommendHarness('Investigate the codebase and explain how auth works').blueprint, 'research-report');
  assert.equal(recommendHarness('Add a section on deployment to the README').blueprint, 'doc-writer');
});

test('recommendHarness keeps coding blueprints when a task mixes research verbs with code changes', () => {
  // Research verbs inside coding tasks must not switch the harness to a read-only report.
  assert.equal(recommendHarness('Analyze why the login form crashes on empty input and fix it', { verifyCommands: ['npm test'] }).blueprint, 'bugfix-repro');
  assert.equal(recommendHarness('Find out why tests are flaky and make them pass').blueprint, 'bugfix-repro');
  assert.equal(recommendHarness('Add a CSV export command and a summary report to the CLI').blueprint, 'autonomous-coding');
  assert.equal(recommendHarness('Implement rate limiting in the API client; explain the trade-offs in a comment').blueprint, 'autonomous-coding');
  assert.equal(recommendHarness('Understand the parser module and refactor it to remove duplication').blueprint, 'autonomous-coding');
  assert.equal(recommendHarness('Compare the two sort implementations and replace the slower one').blueprint, 'autonomous-coding');
  assert.equal(recommendHarness('Implement the feature and document it in the README').blueprint, 'autonomous-coding');
  // An explicit readOnly hint still wins, with a warning that the task wanted changes.
  const ro = recommendHarness('Analyze the crash and fix it', { readOnly: true });
  assert.equal(ro.blueprint, 'research-report');
  assert.ok(ro.warnings.some((w) => /readOnly/.test(w)));
  const rec = recommendHarness('Add OAuth login', { humanAvailable: false });
  assert.equal(rec.blueprint, 'autonomous-coding');
  assert.ok(rec.warnings.some((w) => /No verification commands/.test(w)));
  const spec = specFromRecommendation(recommendHarness('Add OAuth login', { verifyCommands: ['npm test'], highRisk: true }));
  assert.equal(spec.permissions?.approver, 'model');
  assert.equal(spec.environment.network, 'none');
});

test('mergeSpec merges components by name and registry has documented components', () => {
  const base = getBlueprint('minimal').build();
  const merged = mergeSpec(base, { components: [{ use: 'autonomy/budget', with: { maxTurns: 3 } }, { use: 'providers/resilience', with: { maxAttempts: 2 } }] });
  assert.equal(merged.components.filter((c) => c.use === 'providers/resilience').length, 1);
  assert.equal(merged.components.find((c) => c.use === 'providers/resilience')!.with!.maxAttempts, 2);
  for (const c of listComponents()) {
    assert.ok(c.summary.length > 20 && c.whenToUse.length > 10, c.name);
  }
});

test('unknown models get the generic profile (no reasoning effort); Claude effort is gated per model', async () => {
  for (const m of ['gpt-4.1', 'gpt-4o', 'some-local-model']) {
    assert.equal(profileFor(m).id, 'generic', m);
    assert.equal(profileFor(m).reasoning, undefined, m);
  }
  const bodies: any[] = [];
  const fake = { chat: { completions: { create: async (b: any) => (bodies.push(b), { id: 'x', model: b.model, choices: [{ finish_reason: 'stop', message: { content: 'done' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) } } };
  const h = await buildHarness({ name: 't', model: { provider: 'openai-compatible', model: 'gpt-4.1' }, environment: { kind: 'memory' }, tools: { preset: 'none' }, components: [], telemetry: { console: false } }, { provider: new OpenAICompatibleProvider({ client: fake }) });
  await h.run('hi');
  assert.equal(bodies[0].reasoning_effort, undefined);

  const claude = await buildHarness({ name: 't', model: { provider: 'anthropic', model: 'claude-sonnet-4-5' }, environment: { kind: 'memory' }, tools: { preset: 'none' }, components: [], telemetry: { console: false } }, { provider: new AnthropicProvider({ apiKey: 'x' }) });
  const body: any = new AnthropicProvider().toBody({ model: 'claude-sonnet-4-5', system: [], tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], reasoning: claude.config.reasoning });
  assert.equal(body.output_config?.effort, undefined, 'effort errors on Sonnet 4.5');
});

test('recommendation hints merge into permissions: read-only blueprints stay in plan mode', () => {
  const task = 'Investigate why the checkout service had an outage last night';
  const risky = specFromRecommendation(recommendHarness(task, { highRisk: true }));
  assert.deepEqual(risky.permissions, { mode: 'plan', approver: 'model' });
  assert.equal(risky.environment.network, 'none');
  assert.equal(specFromRecommendation(recommendHarness(task, { humanAvailable: true })).permissions?.mode, 'plan');
  // Writable blueprints still get the hint's mode, and only the approver changes for highRisk.
  const coding = specFromRecommendation(recommendHarness('Implement login throttling', { highRisk: true, verifyCommands: ['npm test'] }));
  assert.deepEqual(coding.permissions, { mode: 'autonomous', approver: 'model' });
  assert.equal(specFromRecommendation(recommendHarness('Implement login throttling', { humanAvailable: true, verifyCommands: ['npm test'] })).permissions?.mode, 'interactive');
  // mergeSpec deep-merges permissions (rules too).
  const base = getBlueprint('ops-investigation').build({});
  const merged = mergeSpec({ ...base, permissions: { mode: 'plan', approver: 'deny', rules: { deny: ['rm'] } } }, { permissions: { approver: 'model', rules: { ask: ['git push'] } } });
  assert.deepEqual(merged.permissions, { mode: 'plan', approver: 'model', rules: { deny: ['rm'], ask: ['git push'] } });
});
