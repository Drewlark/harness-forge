/**
 * Overlay generators: Claude Code settings merge / idempotency / removal, generated hooks working
 * end to end, the Ralph loop against a fake `claude`, Codex AGENTS.md + config.toml + hooks.json,
 * and presets.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeHookRegistrations, generateClaudeCodeOverlay, planClaudeCodeOverlay, removeClaudeCodeOverlay, renderSkill, renderSubagent } from '../src/overlays/claude-code/generate.ts';
import { generateCodexOverlay, removeCodexOverlay, tomlUserDefinitions } from '../src/overlays/codex/generate.ts';
import { buildHookConfig, formatPlan, upsertSection, type OverlaySpec } from '../src/overlays/spec.ts';
import { overlaySpecFromHarnessSpec } from '../src/overlays/from-harness-spec.ts';
import { renderRalphScript } from '../src/overlays/claude-code/ralph.ts';
import { renderCodexLoop } from '../src/overlays/codex/loop.ts';
import type { HarnessSpec } from '../src/compose/spec.ts';
import { goalRun, overnightBuilder, researchReadOnly, safeAutonomousCoding } from '../src/overlays/presets.ts';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'hforge-gen-'));
const read = (dir: string, rel: string) => readFileSync(path.join(dir, rel), 'utf8');
const hasGit = spawnSync('git', ['--version']).status === 0;

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('HFORGE_') || k.startsWith('CLAUDE_CODE_') || k === 'CLAUDE_PROJECT_DIR') delete env[k];
  return { ...env, ...extra };
}

function baseSpec(over: Partial<OverlaySpec> = {}): OverlaySpec {
  return {
    name: 'test-overlay',
    objective: 'Ship the parser',
    verifiers: [{ name: 'tests', command: 'test -f ok.txt || (echo "FAIL parser.spec"; exit 1)', timeoutSec: 60 }],
    protectedPaths: ['tests/**'],
    autonomy: { autoContinue: { maxNudges: 2 }, loopDetect: true, budget: { maxToolCalls: 500 }, maxStopBlocks: 4 },
    permissions: { defaultMode: 'acceptEdits', allow: ['Bash(npm test)', 'Read'], deny: ['Bash(git push *)'] },
    subagents: [{ name: 'reviewer', description: 'Reviews diffs: returns PASS or problems', prompt: 'Review the diff.', tools: ['Read', 'Grep'], maxTurns: 20, model: 'sonnet' }],
    skills: [{ name: 'run-checks', description: 'Run all checks before finishing', body: 'Run `npm test`.', allowedTools: ['Bash(npm test)'], files: { 'scripts/check.sh': '#!/bin/sh\nnpm test\n' } }],
    ...over,
  };
}

const USER_SETTINGS = {
  model: 'opus',
  hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-hook' }] }], Stop: [{ hooks: [{ type: 'command', command: '~/bin/notify-me' }] }] },
  permissions: { allow: ['Read', 'Bash(ls *)'], defaultMode: 'plan' },
  env: { FOO: 'bar' },
};

function assertHookStructure(settings: any) {
  for (const [event, groups] of Object.entries(settings.hooks)) {
    assert.ok(Array.isArray(groups), event);
    for (const g of groups as any[]) {
      assert.ok(Array.isArray(g.hooks) && g.hooks.length > 0, `${event} group has handlers`);
      if ('matcher' in g) assert.equal(typeof g.matcher, 'string');
      for (const h of g.hooks) {
        assert.equal(h.type, 'command');
        assert.equal(typeof h.command, 'string');
        if ('timeout' in h) assert.equal(typeof h.timeout, 'number');
      }
    }
  }
}

test('Claude Code overlay merges into existing settings without clobbering user content; idempotent', async () => {
  const dir = tmp();
  try {
    mkdirSync(path.join(dir, '.claude'), { recursive: true });
    writeFileSync(path.join(dir, '.claude/settings.json'), JSON.stringify(USER_SETTINGS, null, 4) + '\n');
    writeFileSync(path.join(dir, 'CLAUDE.md'), '# Project\n\nUse pnpm.\n');
    const spec = baseSpec();

    const dry = await planClaudeCodeOverlay(spec, dir);
    assert.ok(dry.operations.some((o) => o.path === '.claude/settings.json' && o.action === 'update'));
    assert.ok(!existsSync(path.join(dir, '.claude/hooks/harness-forge/stop-gate.mjs')), 'planning writes nothing');
    assert.match(formatPlan(dry), /update\s+\.claude\/settings\.json/);

    const plan = await generateClaudeCodeOverlay(spec, dir);
    const settings = JSON.parse(read(dir, '.claude/settings.json'));
    assertHookStructure(settings);
    assert.equal(settings.model, 'opus');
    assert.deepEqual(settings.hooks.PreToolUse[0], USER_SETTINGS.hooks.PreToolUse[0]);
    assert.deepEqual(settings.hooks.Stop[0], USER_SETTINGS.hooks.Stop[0]);
    const commands = Object.values(settings.hooks).flatMap((gs: any) => gs.flatMap((g: any) => g.hooks.map((h: any) => h.command)));
    for (const s of ['kill-switch', 'protect-paths', 'budget', 'loop-detect', 'steer', 'stop-gate', 'auto-continue']) assert.ok(commands.some((c: string) => c.includes(`harness-forge/${s}.mjs`)), s);
    assert.ok(!commands.some((c: string) => c.includes('goal-continue')));
    assert.deepEqual(settings.permissions.allow, ['Read', 'Bash(ls *)', 'Bash(npm test)']);
    assert.deepEqual(settings.permissions.deny, ['Bash(git push *)']);
    assert.equal(settings.permissions.defaultMode, 'plan', 'user defaultMode kept');
    assert.ok(plan.warnings.some((w) => /defaultMode/.test(w)));
    assert.equal(settings.env.FOO, 'bar');
    assert.equal(read(dir, '.claude/settings.json').split('\n')[1].match(/^ */)![0].length, 4, 'indent preserved');

    assert.match(read(dir, 'CLAUDE.md'), /^# Project\n\nUse pnpm\.\n\n<!-- harness-forge:begin -->/);
    assert.match(read(dir, '.claude/agents/reviewer.md'), /^---\nname: reviewer\ndescription: "Reviews diffs: returns PASS or problems"\ntools: Read, Grep\nmodel: sonnet\nmaxTurns: 20\n---\n\nReview the diff\.\n$/);
    assert.match(read(dir, '.claude/skills/run-checks/SKILL.md'), /allowed-tools: Bash\(npm test\)/);
    assert.ok(existsSync(path.join(dir, '.claude/skills/run-checks/scripts/check.sh')));
    const cfg = JSON.parse(read(dir, '.claude/hooks/harness-forge/config.json'));
    assert.equal(cfg.stopGate.maxBlocks, 4);
    assert.equal(cfg.autoContinue.maxNudges, 2);
    assert.match(read(dir, '.gitignore'), /\.claude\/harness-state\//);

    const again = await generateClaudeCodeOverlay(spec, dir);
    assert.deepEqual(again.operations.filter((o) => o.action !== 'unchanged').map((o) => `${o.action} ${o.path}`), []);
    assert.equal((read(dir, 'CLAUDE.md').match(/harness-forge:begin/g) ?? []).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('changing the spec removes stale hooks, permissions and generated files; user-edited files are never clobbered', async () => {
  const dir = tmp();
  try {
    await generateClaudeCodeOverlay(baseSpec(), dir);
    writeFileSync(path.join(dir, '.claude/skills/run-checks/SKILL.md'), '---\nname: run-checks\n---\nMy edited skill\n');
    const next = baseSpec({ autonomy: { autoContinue: false, loopDetect: false, maxStopBlocks: 4 }, permissions: { allow: ['Read'] }, subagents: [], skills: [] });
    const plan = await generateClaudeCodeOverlay(next, dir);
    const settings = JSON.parse(read(dir, '.claude/settings.json'));
    const commands = JSON.stringify(settings.hooks);
    assert.ok(!commands.includes('loop-detect') && !commands.includes('auto-continue') && !commands.includes('budget.mjs'));
    assert.ok(commands.includes('stop-gate'));
    assert.deepEqual(settings.permissions.allow, ['Read']);
    assert.equal(settings.permissions.deny, undefined);
    assert.ok(!existsSync(path.join(dir, '.claude/agents/reviewer.md')), 'untouched generated subagent removed');
    assert.equal(read(dir, '.claude/skills/run-checks/SKILL.md'), '---\nname: run-checks\n---\nMy edited skill\n');
    assert.ok(plan.warnings.some((w) => /SKILL\.md.*edited/.test(w)));

    // a pre-existing user agent with the same name is never overwritten
    mkdirSync(path.join(dir, '.claude/agents'), { recursive: true });
    writeFileSync(path.join(dir, '.claude/agents/reviewer.md'), 'mine');
    const p2 = await generateClaudeCodeOverlay(baseSpec(), dir);
    assert.equal(read(dir, '.claude/agents/reviewer.md'), 'mine');
    assert.ok(p2.operations.some((o) => o.path === '.claude/agents/reviewer.md' && o.action === 'skip'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('removeClaudeCodeOverlay restores the user settings and files exactly', async () => {
  const dir = tmp();
  try {
    mkdirSync(path.join(dir, '.claude'), { recursive: true });
    writeFileSync(path.join(dir, '.claude/settings.json'), JSON.stringify(USER_SETTINGS, null, 2) + '\n');
    writeFileSync(path.join(dir, 'CLAUDE.md'), '# Project\n\nUse pnpm.\n');
    await generateClaudeCodeOverlay(baseSpec({ ralph: { maxIterations: 3 }, autonomy: { goal: { maxContinuations: 12 }, loopDetect: true } }), dir);
    assert.ok(existsSync(path.join(dir, 'harness/ralph.sh')));
    assert.equal(JSON.parse(read(dir, '.claude/settings.json')).env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP, '14'); // 12 continuations + 2 slack
    await removeClaudeCodeOverlay(dir);
    assert.deepEqual(JSON.parse(read(dir, '.claude/settings.json')), USER_SETTINGS);
    assert.equal(read(dir, 'CLAUDE.md'), '# Project\n\nUse pnpm.\n');
    assert.ok(!existsSync(path.join(dir, '.claude/hooks/harness-forge')));
    assert.ok(!existsSync(path.join(dir, '.claude/agents/reviewer.md')));
    assert.ok(!existsSync(path.join(dir, 'harness/ralph.sh')));
    assert.ok(!existsSync(path.join(dir, '.gitignore')), 'gitignore created by the overlay is removed');
    assert.ok(existsSync(path.join(dir, 'IMPLEMENTATION_PLAN.md')), 'plan file is user data after creation');

    // overlay into an empty project: removal deletes files it created
    const empty = tmp();
    await generateClaudeCodeOverlay(baseSpec(), empty);
    await removeClaudeCodeOverlay(empty);
    assert.ok(!existsSync(path.join(empty, '.claude/settings.json')));
    assert.ok(!existsSync(path.join(empty, 'CLAUDE.md')));
    rmSync(empty, { recursive: true, force: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('invalid existing settings.json aborts the plan without writing anything', async () => {
  const dir = tmp();
  try {
    mkdirSync(path.join(dir, '.claude'), { recursive: true });
    writeFileSync(path.join(dir, '.claude/settings.json'), '{ "hooks": ');
    await assert.rejects(generateClaudeCodeOverlay(baseSpec(), dir), /not valid JSON/);
    assert.ok(!existsSync(path.join(dir, '.claude/hooks')));
    assert.ok(!existsSync(path.join(dir, 'CLAUDE.md')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generated hook commands run as Claude Code would invoke them (CLAUDE_PROJECT_DIR + stdin)', async () => {
  const dir = tmp();
  try {
    await generateClaudeCodeOverlay(baseSpec(), dir);
    const settings = JSON.parse(read(dir, '.claude/settings.json'));
    const run = (event: string, script: string, payload: Record<string, unknown>) => {
      const group = settings.hooks[event].find((g: any) => g.hooks[0].command.includes(script));
      return spawnSync('/bin/sh', ['-c', group.hooks[0].command], { input: JSON.stringify({ session_id: 's', cwd: dir, hook_event_name: event, ...payload }), env: cleanEnv({ CLAUDE_PROJECT_DIR: dir }), encoding: 'utf8' });
    };
    const stop = run('Stop', 'stop-gate.mjs', { stop_hook_active: false });
    assert.equal(stop.status, 0, stop.stderr);
    assert.equal(JSON.parse(stop.stdout).decision, 'block');
    assert.match(JSON.parse(stop.stdout).reason, /FAIL parser\.spec/);
    const group = settings.hooks.PreToolUse.find((g: any) => g.hooks[0].command.includes('protect-paths'));
    assert.equal(group.matcher, 'Write|Edit|MultiEdit|NotebookEdit|Bash');
    const deny = run('PreToolUse', 'protect-paths.mjs', { tool_name: 'Write', tool_input: { file_path: 'tests/x.test.ts', content: '' } });
    assert.equal(JSON.parse(deny.stdout).hookSpecificOutput.permissionDecision, 'deny');
    assert.ok(existsSync(path.join(dir, '.claude/harness-state/stop-gate-s.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('goal overlays register goal-continue instead of stop-gate (verifiers run once per stop)', () => {
  const regs = claudeHookRegistrations(baseSpec({ autonomy: { goal: true } }));
  const stop = JSON.stringify(regs.Stop);
  assert.ok(stop.includes('goal-continue.mjs'));
  assert.ok(!stop.includes('stop-gate.mjs'));
  assert.ok(!('PostToolUse' in regs && JSON.stringify(regs.PostToolUse).includes('loop-detect')));
});

test('subagent and skill renderers quote YAML-unsafe values', () => {
  const a = renderSubagent({ name: 'x', description: 'Use when: tests fail # hard', prompt: 'p', permissionMode: 'plan', isolation: 'worktree', background: true });
  assert.match(a, /description: "Use when: tests fail # hard"/);
  assert.match(a, /permissionMode: plan\nisolation: worktree\nbackground: true/);
  const s = renderSkill({ name: 'y', description: 'd', body: 'b', disableModelInvocation: true, userInvocable: false, whenToUse: 'before commits' });
  assert.match(s, /when_to_use: before commits\ndisable-model-invocation: true\nuser-invocable: false/);
});

test('upsertSection replaces in place and removes cleanly', () => {
  const doc = 'intro\n\n<!-- harness-forge:begin -->\nold\n<!-- harness-forge:end -->\n\noutro\n';
  const up = upsertSection(doc, 'new $& body');
  assert.equal(up, 'intro\n\n<!-- harness-forge:begin -->\nnew $& body\n<!-- harness-forge:end -->\n\noutro\n');
  assert.equal(upsertSection(up, null), 'intro\n\noutro\n');
  assert.equal(upsertSection('', null), '');
});

test('ralph.sh drives a fake claude: verifies, commits per iteration, exits 0 when the plan is done', { skip: !hasGit || process.platform === 'win32' }, async () => {
  const dir = tmp();
  try {
    const git = (...args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    git('init', '-q');
    git('config', 'user.email', 't@t');
    git('config', 'user.name', 't');
    const spec = baseSpec({ ralph: { maxIterations: 4, iterationTimeoutMin: 1, maxTotalUsd: 1 }, subagents: [], skills: [] });
    await generateClaudeCodeOverlay(spec, dir);
    writeFileSync(path.join(dir, 'IMPLEMENTATION_PLAN.md'), '# Plan\n\n- [ ] create ok.txt\n- [ ] second item\n');
    git('add', '-A');
    git('commit', '-qm', 'init');
    const fake = path.join(dir, 'fake-claude.mjs');
    writeFileSync(
      fake,
      `#!/usr/bin/env node
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
const prompt = readFileSync(0, 'utf8');
appendFileSync('calls.log', JSON.stringify({ argv: process.argv.slice(2), promptHead: prompt.slice(0, 40), cap: process.env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP }) + '\\n');
const plan = readFileSync('IMPLEMENTATION_PLAN.md', 'utf8');
writeFileSync('IMPLEMENTATION_PLAN.md', plan.replace('- [ ]', '- [x]'));
writeFileSync('ok.txt', 'ok');
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1', model: 'fake' }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'did one item', num_turns: 3, total_cost_usd: 0.25, session_id: 's1' }));
`,
    );
    chmodSync(fake, 0o755);
    const r = spawnSync('bash', ['harness/ralph.sh'], { cwd: dir, env: cleanEnv({ CLAUDE_BIN: fake }), encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /iteration 1 end: rc=0 result=success turns=3 cost=\$0\.25 total=\$0\.2500 status=verified/);
    assert.match(r.stdout, /plan complete and verified/);
    const calls = read(dir, 'calls.log').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].argv.slice(0, 6), ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits']);
    assert.ok(calls[0].argv.includes('--max-budget-usd'));
    assert.equal(calls[0].argv[calls[0].argv.indexOf('--max-budget-usd') + 1], '1.00');
    assert.equal(calls[1].argv[calls[1].argv.indexOf('--max-budget-usd') + 1], '0.75');
    assert.match(calls[0].promptHead, /# Episode prompt/);
    assert.match(git('log', '--oneline').stdout, /ralph: iteration 2 \(verified\)[\s\S]*ralph: iteration 1 \(verified\)/);
    assert.ok(existsSync(path.join(dir, 'harness/logs/ralph.log')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ralph.sh stops on the kill file and trips the circuit breaker on repeated failures', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp();
  try {
    await generateClaudeCodeOverlay(baseSpec({ ralph: { maxIterations: 10, maxConsecutiveFailures: 2, commit: false }, subagents: [], skills: [] }), dir);
    const fake = path.join(dir, 'fake-claude.sh');
    writeFileSync(fake, '#!/bin/sh\ncat >/dev/null\necho \'{"type":"result","subtype":"error_during_execution","is_error":true,"total_cost_usd":0.01}\'\nexit 1\n');
    chmodSync(fake, 0o755);
    const r = spawnSync('bash', ['harness/ralph.sh'], { cwd: dir, env: cleanEnv({ CLAUDE_BIN: fake }), encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 5, r.stdout + r.stderr);
    assert.match(r.stdout, /circuit open: 2 consecutive failed iterations/);
    assert.match(read(dir, 'harness/NEXT_FINDINGS.md'), /FAIL parser\.spec/);
    writeFileSync(path.join(dir, 'AGENT_STOP'), '');
    const k = spawnSync('bash', ['harness/ralph.sh'], { cwd: dir, env: cleanEnv({ CLAUDE_BIN: fake }), encoding: 'utf8', timeout: 60_000 });
    assert.equal(k.status, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Codex overlay: AGENTS.md section, conservative config.toml merge, Claude-format hooks.json, removal', async () => {
  const dir = tmp();
  try {
    mkdirSync(path.join(dir, '.codex'), { recursive: true });
    const userToml = 'model = "gpt-5.5-codex"\n\n[profiles.fast]\nmodel_reasoning_effort = "low"\n';
    writeFileSync(path.join(dir, '.codex/config.toml'), userToml);
    writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents\n\nRun `make test`.\n');
    const spec = baseSpec({
      ralph: { maxIterations: 5 },
      notify: { channels: [{ type: 'file', path: 'n.jsonl' }] },
      codex: { approvalPolicy: 'never', sandboxMode: 'workspace-write', networkAccess: false, model: 'gpt-5.4', reasoningEffort: 'high' },
    });
    const plan = await generateCodexOverlay(spec, dir);
    const toml = read(dir, '.codex/config.toml');
    assert.match(toml, /^# >>> harness-forge \(top-level keys\) >>>\napproval_policy = "never"\nsandbox_mode = "workspace-write"\nmodel_reasoning_effort = "high"\nnotify = \["node", /);
    assert.ok(!/^model = "gpt-5\.4"/m.test(toml), 'user model key wins');
    assert.ok(plan.warnings.some((w) => /"model" is already set/.test(w)));
    assert.match(toml, /\[profiles\.fast\][\s\S]*# >>> harness-forge \(tables\) >>>\n\[sandbox_workspace_write\]\nnetwork_access = false/);
    // top-level keys must precede every table header
    const firstTable = toml.search(/^\[/m);
    assert.ok(toml.indexOf('approval_policy') < firstTable);
    const defs = tomlUserDefinitions(toml);
    assert.ok(defs.keys.has('model') && !defs.keys.has('approval_policy'));

    const hooks = JSON.parse(read(dir, '.codex/hooks.json'));
    assertHookStructure(hooks);
    assert.ok(hooks.hooks.Stop.some((g: any) => g.hooks[0].command.includes('.codex/hooks/harness-forge/stop-gate.mjs')));
    assert.equal(JSON.parse(read(dir, '.codex/hooks/harness-forge/config.json')).stateDir, '.codex/harness-state');
    assert.match(read(dir, 'AGENTS.md'), /^# Agents\n\nRun `make test`\.\n\n<!-- harness-forge:begin -->\n## Autonomy harness: test-overlay/);
    assert.equal(spawnSync('bash', ['-n', path.join(dir, 'harness/codex-loop.sh')]).status, 0);
    assert.match(read(dir, 'harness/codex-loop.sh'), /ARGS=\(exec --json --sandbox "\$SANDBOX" -o "\$LOG\.last\.txt"\)/);

    const again = await generateCodexOverlay(spec, dir);
    assert.deepEqual(again.operations.filter((o) => o.action !== 'unchanged').map((o) => o.path), []);

    // generated Codex hook command works with a Codex-style payload (cwd, no CLAUDE_PROJECT_DIR)
    const cmd = hooks.hooks.PreToolUse.find((g: any) => g.hooks[0].command.includes('protect-paths')).hooks[0].command;
    const r = spawnSync('/bin/sh', ['-c', cmd], { cwd: dir, input: JSON.stringify({ session_id: 'c1', cwd: dir, hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: { input: '*** Begin Patch\n*** Add File: tests/new.test.ts\n+x\n*** End Patch' } }), env: cleanEnv(), encoding: 'utf8' });
    assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny', r.stderr);

    await removeCodexOverlay(dir);
    assert.equal(read(dir, '.codex/config.toml'), userToml);
    assert.equal(read(dir, 'AGENTS.md'), '# Agents\n\nRun `make test`.\n');
    assert.ok(!existsSync(path.join(dir, '.codex/hooks.json')));
    assert.ok(!existsSync(path.join(dir, '.codex/hooks/harness-forge')));
    assert.ok(!existsSync(path.join(dir, 'harness/codex-loop.sh')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('presets produce valid overlays with the documented behavior', async () => {
  const v = [{ name: 'tests', command: 'npm test' }];
  const specs = {
    overnight: overnightBuilder({ verifiers: v, objective: 'Build the CLI' }),
    goal: goalRun({ verifiers: v, objective: 'All tests pass' }),
    safe: safeAutonomousCoding({ verifiers: v, postEditChecks: [{ name: 'tsc', glob: '**/*.ts', command: 'npx tsc --noEmit' }] }),
    research: researchReadOnly({ question: 'How does auth work?' }),
  };
  assert.ok(specs.overnight.ralph && specs.overnight.subagents?.some((s) => s.name === 'skeptical-reviewer'));
  assert.ok(specs.goal.autonomy.goal && specs.goal.autonomy.commitOnStop);
  assert.equal(specs.safe.permissions?.defaultMode, 'acceptEdits');
  assert.equal(specs.research.permissions?.defaultMode, 'dontAsk');
  for (const [name, spec] of Object.entries(specs)) {
    const dir = tmp();
    try {
      await generateClaudeCodeOverlay(spec, dir);
      const settings = JSON.parse(read(dir, '.claude/settings.json'));
      assertHookStructure(settings);
      assert.ok(['acceptEdits', 'dontAsk', 'default', 'plan', 'auto', 'bypassPermissions'].includes(settings.permissions.defaultMode), name);
      if (name === 'research') {
        const hook = (tool_input: unknown) =>
          spawnSync(process.execPath, [path.join(dir, '.claude/hooks/harness-forge/protect-paths.mjs')], { input: JSON.stringify({ session_id: 'r', cwd: dir, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input }), env: cleanEnv({ CLAUDE_PROJECT_DIR: dir }), encoding: 'utf8' });
        assert.equal(hook({ file_path: 'RESEARCH.md', content: '' }).stdout, '');
        assert.equal(JSON.parse(hook({ file_path: 'src/app.ts', content: '' }).stdout).hookSpecificOutput.permissionDecision, 'deny');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('overlaySpecFromHarnessSpec maps registry components, verifiers, limits, permissions and outer loop', async () => {
  const { overlaySpecFromHarnessSpec } = await import('../src/overlays/claude-code/generate.ts');
  const overlay = overlaySpecFromHarnessSpec({
    name: 'from-spec',
    description: 'Implement the importer',
    model: { provider: 'anthropic', model: 'claude-opus-5' },
    environment: { kind: 'seatbelt', network: 'none' },
    tools: { preset: 'coding' },
    prompts: ['anti-reward-hacking'],
    verifiers: [
      { name: 'tests', command: 'npm test', timeoutMs: 120_000 },
      { name: 'files', files: { mustExist: ['dist/index.js'], contains: [{ path: 'README.md', pattern: 'import' }] } },
      { name: 'judge', judge: { rubric: 'good' } },
    ],
    components: [
      { use: 'autonomy/goal', with: { maxContinuations: 12, verifiers: ['tests', 'judge'] } },
      { use: 'autonomy/auto-continue' },
      { use: 'autonomy/stuck-detector', with: { repeatThreshold: 4 } },
      { use: 'autonomy/protected-paths', with: { patterns: ['tests/**'] } },
      { use: 'autonomy/operator-controls' },
      { use: 'autonomy/git-checkpoints', with: { on: ['stop'] } },
      { use: 'autonomy/notify', with: { channels: ['console', 'macos', { webhook: 'https://example.invalid/hook' }] } },
      { use: 'autonomy/stop-gate', enabled: false },
    ],
    permissions: { mode: 'autonomous', rules: { allow: ['Bash(npm test)', 'shell:npm *'], forbid: ['Bash(git push *)'] } },
    limits: { maxToolCalls: 300, maxWallClockMinutes: 90, maxCostUsd: 20 },
    outerLoop: { tasks: { markdown: 'PLAN.md' }, maxEpisodes: 12 },
  } as any);
  assert.deepEqual(overlay.verifiers.map((v) => v.name), ['tests', 'files']);
  assert.equal(overlay.verifiers[0].timeoutSec, 120);
  assert.equal(overlay.verifiers[1].command, "test -e 'dist/index.js' && grep -Eq -e 'import' -- 'README.md'");
  assert.deepEqual(overlay.autonomy.goal, { objective: 'Implement the importer', maxContinuations: 12, allowImpossible: undefined, blockedRepeats: undefined, verifiers: ['tests'] });
  assert.equal(overlay.autonomy.stopGate, false);
  assert.deepEqual(overlay.autonomy.loopDetect, { repeatWarn: 4, repeatBlock: 6 });
  assert.deepEqual(overlay.autonomy.budget, { maxToolCalls: 300, maxWallClockMin: 90 });
  assert.equal(overlay.autonomy.commitOnStop, true);
  assert.deepEqual(overlay.notify?.channels, [{ type: 'macos' }, { type: 'webhook', url: 'https://example.invalid/hook' }]);
  assert.deepEqual(overlay.permissions, { defaultMode: 'acceptEdits', allow: ['Bash(npm test)'], ask: [], deny: ['Bash(git push *)'] });
  assert.equal(overlay.ralph?.planFile, 'PLAN.md');
  assert.equal(overlay.ralph?.maxTotalUsd, 20);
  assert.equal(overlay.codex?.networkAccess, false);
  assert.match(overlay.instructions ?? '', /Never delete, skip, weaken/);
  const dir = tmp();
  try {
    await generateClaudeCodeOverlay(overlay, dir);
    assertHookStructure(JSON.parse(read(dir, '.claude/settings.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('codex-loop.sh drives a fake codex exec --json and exits 0 once the plan is verified', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp();
  try {
    await generateCodexOverlay(baseSpec({ ralph: { maxIterations: 3, commit: false }, subagents: [], skills: [] }), dir);
    writeFileSync(path.join(dir, 'IMPLEMENTATION_PLAN.md'), '- [ ] only item\n');
    const fake = path.join(dir, 'fake-codex.mjs');
    writeFileSync(
      fake,
      `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
appendFileSync('codex-calls.log', JSON.stringify(argv) + '\\n');
writeFileSync('ok.txt', 'ok');
writeFileSync('IMPLEMENTATION_PLAN.md', readFileSync('IMPLEMENTATION_PLAN.md', 'utf8').replace('- [ ]', '- [x]'));
writeFileSync(argv[argv.indexOf('-o') + 1], 'done');
for (const e of [{ type: 'thread.started', thread_id: 't' }, { type: 'turn.started' }, { type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 50 } }]) console.log(JSON.stringify(e));
`,
    );
    chmodSync(fake, 0o755);
    const r = spawnSync('bash', ['harness/codex-loop.sh'], { cwd: dir, env: cleanEnv({ CODEX_BIN: fake }), encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /iteration 1 end: rc=0 tokens=1050 total=1050 status=verified/);
    const argv = JSON.parse(read(dir, 'codex-calls.log').trim().split('\n')[0]);
    assert.deepEqual(argv.slice(0, 4), ['exec', '--json', '--sandbox', 'workspace-write']);
    assert.match(argv[argv.length - 1], /# Episode prompt/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const harnessSpec = (over: Partial<HarnessSpec> = {}): HarnessSpec =>
  ({ name: 'x', model: { provider: 'anthropic', model: 'claude-sonnet-4-5' }, environment: { kind: 'local' }, tools: { preset: 'coding' }, components: [], ...over }) as HarnessSpec;

test('overlaySpecFromHarnessSpec: file-check patterns starting with "-" compile to a working grep', { skip: process.platform === 'win32' }, () => {
  const dir = tmp();
  try {
    writeFileSync(path.join(dir, 'PLAN.md'), '- [x] done\n');
    const o = overlaySpecFromHarnessSpec(harnessSpec({ verifiers: [{ name: 'plan', files: { contains: [{ path: 'PLAN.md', pattern: '- \\[x\\]' }] } }, { name: 'open', files: { contains: [{ path: 'PLAN.md', pattern: '- \\[ \\]' }] } }] }));
    const run = (cmd: string) => spawnSync('/bin/bash', ['-c', cmd], { cwd: dir, encoding: 'utf8' });
    const ok = run(o.verifiers[0].command);
    assert.equal(ok.status, 0, `${o.verifiers[0].command}: ${ok.stderr}`);
    const miss = run(o.verifiers[1].command);
    assert.equal(miss.status, 1, miss.stderr);
    assert.equal(miss.stderr, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('overlaySpecFromHarnessSpec: outer-loop kill file, permission mode, wall clock and stop-gate verifier subset reach the overlay', () => {
  const o = overlaySpecFromHarnessSpec(
    harnessSpec({
      verifiers: [{ name: 'unit', command: 'npm test' }, { name: 'e2e-slow', command: 'npm run e2e' }],
      components: [{ use: 'autonomy/stop-gate', with: { verifiers: ['unit'] } }],
      permissions: { mode: 'plan' },
      limits: { maxWallClockMinutes: 30, maxCostUsd: 5 },
      outerLoop: { tasks: { markdown: 'PLAN.md' }, killFile: 'STOP_NOW' },
    }),
  );
  const sh = renderRalphScript(o);
  assert.match(sh, /KILL_FILE="\$\{KILL_FILE:-STOP_NOW\}"/);
  assert.match(sh, /PERMISSION_MODE="\$\{PERMISSION_MODE:-plan\}"/);
  assert.match(sh, /MAX_HOURS="\$\{MAX_HOURS:-0\.5\}"/);
  assert.match(sh, /ITER_TIMEOUT_MIN="\$\{ITER_TIMEOUT_MIN:-30\}"/);
  assert.match(renderCodexLoop(o), /KILL_FILE="\$\{KILL_FILE:-STOP_NOW\}"/);
  const cfg = buildHookConfig(o, '.claude/harness-state') as any;
  assert.deepEqual(cfg.stopGate.verifiers, ['unit']);
  assert.deepEqual(cfg.verifiers.map((v: any) => v.name), ['unit', 'e2e-slow'], 'ralph and the goal hook still see every verifier');
  // no subset given → the gate keeps running all verifiers
  const all = buildHookConfig(overlaySpecFromHarnessSpec(harnessSpec({ verifiers: [{ name: 'unit', command: 'npm test' }], components: [{ use: 'autonomy/stop-gate' }] })), 's') as any;
  assert.equal(all.stopGate.verifiers, undefined);
});

test('ralph.sh accepts fractional MAX_HOURS and stops instead of passing --max-budget-usd 0.00', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp();
  try {
    const o = overlaySpecFromHarnessSpec(harnessSpec({ verifiers: [{ name: 'ok', command: 'true' }], limits: { maxWallClockMinutes: 30, maxCostUsd: 0.004 }, outerLoop: { tasks: { markdown: 'PLAN.md' }, git: { commit: false } } }));
    await generateClaudeCodeOverlay(o, dir);
    writeFileSync(path.join(dir, 'PLAN.md'), '- [ ] item\n');
    const fake = path.join(dir, 'fake-claude.sh');
    writeFileSync(fake, '#!/bin/sh\ncat >/dev/null\necho "$@" >>calls.log\necho \'{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0}\'\n');
    chmodSync(fake, 0o755);
    const r = spawnSync('bash', ['harness/ralph.sh'], { cwd: dir, env: cleanEnv({ CLAUDE_BIN: fake }), encoding: 'utf8', timeout: 60_000 });
    assert.equal(r.status, 4, r.stdout + r.stderr);
    assert.match(r.stdout, /cost budget exhausted/);
    assert.doesNotMatch(r.stderr, /syntax error|invalid arithmetic/);
    assert.ok(!existsSync(path.join(dir, 'calls.log')), 'claude was started with a 0.00 budget');
    const h = spawnSync('bash', ['harness/ralph.sh'], { cwd: dir, env: cleanEnv({ CLAUDE_BIN: fake, MAX_HOURS: '0' }), encoding: 'utf8', timeout: 60_000 });
    assert.equal(h.status, 4, h.stdout + h.stderr);
    assert.match(h.stdout, /wall-clock budget of 0h exhausted/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('codex-loop.sh ends options with -- so a prompt starting with "-" is not parsed as a flag', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp();
  try {
    await generateCodexOverlay(baseSpec({ ralph: { maxIterations: 1, commit: false, verify: false }, subagents: [], skills: [] }), dir);
    writeFileSync(path.join(dir, 'harness/PROMPT.md'), '--help me fix the parser');
    writeFileSync(path.join(dir, 'IMPLEMENTATION_PLAN.md'), '- [ ] only item\n');
    const fake = path.join(dir, 'fake-codex.mjs');
    writeFileSync(fake, `#!/usr/bin/env node\nimport { appendFileSync } from 'node:fs';\nappendFileSync('codex-calls.log', JSON.stringify(process.argv.slice(2)) + '\\n');\n`);
    chmodSync(fake, 0o755);
    spawnSync('bash', ['harness/codex-loop.sh'], { cwd: dir, env: cleanEnv({ CODEX_BIN: fake }), encoding: 'utf8', timeout: 60_000 });
    const argv = JSON.parse(read(dir, 'codex-calls.log').trim().split('\n')[0]);
    assert.deepEqual(argv.slice(-2), ['--', '--help me fix the parser']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
