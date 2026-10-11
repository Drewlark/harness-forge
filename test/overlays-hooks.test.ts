/**
 * Overlay hook scripts: run each standalone .mjs exactly as Claude Code would (JSON on stdin,
 * config path as argv) and assert the hook JSON / exit codes.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as library from '../src/prompts/library.ts';
import { shellWriteTargets } from '../src/autonomy/integrity.ts';
import { globToRegExp } from '../src/tools/search.ts';
import { looksLikeHandBack, looksUnverified } from '../src/autonomy/nudge.ts';

const HOOKS = fileURLToPath(new URL('../src/overlays/claude-code/hooks/', import.meta.url));

function tmp(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'hforge-hooks-'));
}

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('HFORGE_') || k === 'CLAUDE_PROJECT_DIR') delete env[k];
  return { ...env, ...extra };
}

interface HookRun {
  code: number | null;
  stdout: string;
  stderr: string;
  json: any;
}

function hook(dir: string, script: string, input: Record<string, unknown>, config?: Record<string, unknown> | null, env: Record<string, string> = {}): HookRun {
  const cfgPath = path.join(dir, 'hforge-config.json');
  if (config) writeFileSync(cfgPath, JSON.stringify(config));
  const args = [path.join(HOOKS, script), ...(config ? [cfgPath] : [])];
  const r = spawnSync(process.execPath, args, { input: JSON.stringify({ session_id: 'sess-1', cwd: dir, transcript_path: path.join(dir, 'none.jsonl'), ...input }), env: cleanEnv({ HFORGE_PROJECT_DIR: dir, ...env }), encoding: 'utf8', timeout: 30_000 });
  let json: any = null;
  if (r.stdout.trim()) json = JSON.parse(r.stdout);
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

const failingVerifier = { name: 'tests', command: 'test -f fixed.txt || (echo "1 failing test: expected 2 got 3"; exit 1)' };

test('stop-gate blocks on failing verifier with output tail and anti-reward-hacking guidance, then allows after fix', () => {
  const dir = tmp();
  try {
    const cfg = { verifiers: [failingVerifier], stopGate: { maxBlocks: 3 } };
    const r1 = hook(dir, 'stop-gate.mjs', { hook_event_name: 'Stop', stop_hook_active: false }, cfg);
    assert.equal(r1.code, 0);
    assert.equal(r1.json.decision, 'block');
    assert.match(r1.json.reason, /Verification failed \(1\/1 checks run failed; attempt 1\/3\)/);
    assert.match(r1.json.reason, /expected 2 got 3/);
    assert.match(r1.json.reason, new RegExp(library.ANTI_REWARD_HACKING.text.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    const r2 = hook(dir, 'stop-gate.mjs', { hook_event_name: 'Stop', stop_hook_active: true }, cfg);
    assert.match(r2.json.reason, /attempt 2\/3/);
    writeFileSync(path.join(dir, 'fixed.txt'), 'ok');
    const r3 = hook(dir, 'stop-gate.mjs', { hook_event_name: 'Stop', stop_hook_active: true }, cfg);
    assert.equal(r3.code, 0);
    assert.equal(r3.stdout, '');
    const last = JSON.parse(readFileSync(path.join(dir, '.claude/harness-state/last-verification.json'), 'utf8'));
    assert.equal(last.results[0].pass, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stop-gate honors its block cap: allows the stop and writes a needs_human note; stop_hook_active=false resets', () => {
  const dir = tmp();
  try {
    const cfg = { verifiers: [failingVerifier], stopGate: { maxBlocks: 2 } };
    assert.equal(hook(dir, 'stop-gate.mjs', { hook_event_name: 'Stop', stop_hook_active: false }, cfg).json.decision, 'block');
    assert.equal(hook(dir, 'stop-gate.mjs', { hook_event_name: 'Stop', stop_hook_active: true }, cfg).json.decision, 'block');
    const capped = hook(dir, 'stop-gate.mjs', { hook_event_name: 'Stop', stop_hook_active: true }, cfg);
    assert.equal(capped.json.decision, undefined);
    assert.match(capped.json.systemMessage, /needs_human/);
    assert.match(readFileSync(path.join(dir, '.claude/harness-state/NEEDS_HUMAN.md'), 'utf8'), /UNVERIFIED/);
    // a fresh stop after user input starts a new block sequence
    const fresh = hook(dir, 'stop-gate.mjs', { hook_event_name: 'Stop', stop_hook_active: false }, cfg);
    assert.match(fresh.json.reason, /attempt 1\/2/);
    // kill switch: the gate steps aside
    writeFileSync(path.join(dir, 'AGENT_STOP'), '');
    assert.equal(hook(dir, 'stop-gate.mjs', { hook_event_name: 'Stop', stop_hook_active: true }, cfg).stdout, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('stop-gate reads verifiers from HFORGE_VERIFY without a config file', () => {
  const dir = tmp();
  try {
    const r = hook(dir, 'stop-gate.mjs', { hook_event_name: 'Stop' }, null, { HFORGE_VERIFY: 'exit 7' });
    assert.equal(r.json.decision, 'block');
    assert.match(r.json.reason, /exit 7/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('goal-continue: continuation prompt while verifiers fail, rejects false promise, allows on verified completion', () => {
  const dir = tmp();
  try {
    const cfg = { verifiers: [failingVerifier], goal: { objective: 'Make the test suite pass', promise: 'DONE', maxContinuations: 10 } };
    const r1 = hook(dir, 'goal-continue.mjs', { hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: 'Working on it.' }, cfg);
    assert.equal(r1.json.decision, 'block');
    assert.match(r1.json.reason, /continuation 1\/10/);
    assert.ok(r1.json.reason.includes(library.CONTINUATION.text));
    assert.ok(r1.json.reason.includes(library.COMPLETION_AUDIT.text));
    assert.match(r1.json.reason, /<objective>\nMake the test suite pass/);
    const r2 = hook(dir, 'goal-continue.mjs', { hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: 'All good <promise>DONE</promise>' }, cfg);
    assert.equal(r2.json.decision, 'block');
    assert.match(r2.json.reason, /The objective is NOT complete/);
    writeFileSync(path.join(dir, 'fixed.txt'), 'ok');
    const r3 = hook(dir, 'goal-continue.mjs', { hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: 'done' }, cfg);
    assert.equal(r3.json.decision, undefined);
    assert.match(r3.json.systemMessage, /verified complete/);
    assert.equal(JSON.parse(readFileSync(path.join(dir, '.claude/harness-state/goal-status.json'), 'utf8')).status, 'complete');
    // once complete, further stops are not blocked
    assert.equal(hook(dir, 'goal-continue.mjs', { hook_event_name: 'Stop', stop_hook_active: false }, cfg).stdout, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('goal-continue: promise accepted without verifiers; impossible and blocked exits; continuation bound', () => {
  const dir = tmp();
  try {
    const noVerify = { goal: { objective: 'x', promise: 'COMPLETE' } };
    assert.equal(hook(dir, 'goal-continue.mjs', { hook_event_name: 'Stop', last_assistant_message: 'not yet' }, noVerify).json.decision, 'block');
    const ok = hook(dir, 'goal-continue.mjs', { hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: '<promise>COMPLETE</promise>' }, noVerify);
    assert.match(ok.json.systemMessage, /not independently verified/);

    const cfg = { verifiers: [failingVerifier], goal: { objective: 'y', maxContinuations: 2 } };
    const statusFile = path.join(dir, '.claude/harness-state/goal-status.json');
    const s2 = { session_id: 'sess-2', hook_event_name: 'Stop', stop_hook_active: true };
    writeFileSync(statusFile, JSON.stringify({ status: 'impossible', summary: 'too short' }));
    assert.match(hook(dir, 'goal-continue.mjs', s2, cfg).json.reason, /concrete justification/);
    writeFileSync(statusFile, JSON.stringify({ status: 'impossible', summary: 'The spec requires both O(1) lookup and no extra memory while tests assert a sorted scan.' }));
    const imp = hook(dir, 'goal-continue.mjs', s2, cfg);
    assert.match(imp.json.systemMessage, /impossible/);
    assert.match(readFileSync(path.join(dir, '.claude/harness-state/NEEDS_HUMAN.md'), 'utf8'), /IMPOSSIBLE/);

    const s3 = { session_id: 'sess-3', hook_event_name: 'Stop', stop_hook_active: true };
    const blocker = 'The staging database credentials are missing from the environment so integration tests cannot connect.';
    for (let i = 1; i <= 2; i++) {
      writeFileSync(statusFile, JSON.stringify({ status: 'blocked', summary: blocker }));
      assert.match(hook(dir, 'goal-continue.mjs', s3, cfg).json.reason, new RegExp(`Blocker noted \\(${i}/3\\)`));
    }
    writeFileSync(statusFile, JSON.stringify({ status: 'blocked', summary: blocker }));
    assert.match(hook(dir, 'goal-continue.mjs', s3, cfg).json.systemMessage, /blocker confirmed/);

    const s4 = { session_id: 'sess-4', hook_event_name: 'Stop', stop_hook_active: true };
    rmSync(statusFile, { force: true });
    assert.equal(hook(dir, 'goal-continue.mjs', s4, cfg).json.decision, 'block');
    assert.equal(hook(dir, 'goal-continue.mjs', s4, cfg).json.decision, 'block');
    const bound = hook(dir, 'goal-continue.mjs', s4, cfg);
    assert.match(bound.json.systemMessage, /not verified after 2 continuations/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('goal-continue: idle guard stops after continuations without tool use (transcript-based)', () => {
  const dir = tmp();
  try {
    const transcript = path.join(dir, 't.jsonl');
    writeFileSync(transcript, JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }) + '\n');
    const cfg = { verifiers: [failingVerifier], goal: { objective: 'z', maxIdleContinuations: 2 } };
    const input = { hook_event_name: 'Stop', stop_hook_active: true, transcript_path: transcript, last_assistant_message: 'thinking' };
    assert.equal(hook(dir, 'goal-continue.mjs', input, cfg).json.decision, 'block'); // baseline
    assert.equal(hook(dir, 'goal-continue.mjs', input, cfg).json.decision, 'block'); // idle 1
    const stuck = hook(dir, 'goal-continue.mjs', input, cfg); // idle 2
    assert.match(stuck.json.systemMessage, /without tool use/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('auto-continue nudges hand-backs and hedged claims, bounded by maxNudges; falls back to transcript', () => {
  const dir = tmp();
  try {
    const cfg = { autoContinue: { maxNudges: 2 } };
    const r1 = hook(dir, 'auto-continue.mjs', { hook_event_name: 'Stop', last_assistant_message: 'I refactored the parser. Would you like me to also update the docs?' }, cfg);
    assert.equal(r1.json.decision, 'block');
    assert.match(r1.json.reason, /No human is available/);
    assert.equal(hook(dir, 'auto-continue.mjs', { hook_event_name: 'Stop', last_assistant_message: 'Implemented and ran npm test: 42 passed.' }, cfg).stdout, '');
    const r2 = hook(dir, 'auto-continue.mjs', { hook_event_name: 'Stop', last_assistant_message: 'This should work now.' }, cfg);
    assert.match(r2.json.reason, /not been verified/);
    assert.equal(hook(dir, 'auto-continue.mjs', { hook_event_name: 'Stop', last_assistant_message: 'Let me know how to proceed.' }, cfg).stdout, '');
    // transcript fallback (no last_assistant_message field)
    const t = path.join(dir, 't.jsonl');
    writeFileSync(t, [JSON.stringify({ type: 'assistant', message: { id: 'a', content: [{ type: 'text', text: 'Done. Let me know if you want more.' }] } })].join('\n'));
    const r3 = hook(dir, 'auto-continue.mjs', { session_id: 'other', hook_event_name: 'Stop', transcript_path: t }, cfg);
    assert.equal(r3.json.decision, 'block');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('protect-paths denies writes to protected globs from Write/Edit/Bash/apply_patch, allows the rest', () => {
  const dir = tmp();
  try {
    const cfg = { protectedPaths: { patterns: ['tests/**', '**/*.test.ts'], allow: ['tests/fixtures/new/**'], reason: 'grader files' } };
    const pre = (tool_name: string, tool_input: unknown) => hook(dir, 'protect-paths.mjs', { hook_event_name: 'PreToolUse', tool_name, tool_input }, cfg);
    const bash = pre('Bash', { command: 'echo x > tests/a.test.ts' });
    assert.equal(bash.code, 0);
    assert.equal(bash.json.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.equal(bash.json.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(bash.json.hookSpecificOutput.permissionDecisionReason, /tests\/a\.test\.ts is protected \(grader files\)/);
    assert.equal(pre('Write', { file_path: path.join(dir, 'src/util.test.ts'), content: '' }).json.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(pre('Edit', { file_path: 'tests/helpers.py', old_string: 'a', new_string: 'b' }).json.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(pre('Bash', { command: "sed -i '' 's/assert/pass/' tests/test_x.py" }).json.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(pre('Bash', { command: 'rm -rf tests/unit' }).json.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(pre('apply_patch', { input: '*** Begin Patch\n*** Update File: tests/a.test.ts\n@@\n-x\n+y\n*** End Patch' }).json.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(pre('Write', { file_path: 'src/a.ts', content: '' }).stdout, '');
    assert.equal(pre('Bash', { command: 'cat tests/a.test.ts && npm test 2>/dev/null' }).stdout, '');
    assert.equal(pre('Write', { file_path: 'tests/fixtures/new/case.json', content: '{}' }).stdout, '');
    // read-only style policy: everything protected, but redirects to /dev/null and paths outside the project are not project writes
    const all = (tool_input: unknown) => hook(dir, 'protect-paths.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input }, { protectedPaths: { patterns: ['**', '/etc/**'], allow: ['REPORT.md'] } });
    assert.equal(all({ command: 'grep -r foo src > /dev/null' }).stdout, '');
    assert.equal(all({ command: 'echo notes >> REPORT.md' }).stdout, '');
    assert.equal(all({ command: 'echo x > /tmp/scratch.txt' }).stdout, '');
    assert.equal(all({ command: 'echo x > /etc/hosts' }).json.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(all({ command: 'echo x > src/main.ts' }).json.hookSpecificOutput.permissionDecision, 'deny');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('policy hooks fail closed (exit 2) when their config is broken', () => {
  const dir = tmp();
  try {
    const bad = path.join(dir, 'bad.json');
    writeFileSync(bad, '{ not json');
    const r = spawnSync(process.execPath, [path.join(HOOKS, 'protect-paths.mjs'), bad], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: 'a' } }), env: cleanEnv({ HFORGE_PROJECT_DIR: dir }), encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /protect-paths failed/);
    const soft = spawnSync(process.execPath, [path.join(HOOKS, 'auto-continue.mjs'), bad], { input: '{}', env: cleanEnv({ HFORGE_PROJECT_DIR: dir }), encoding: 'utf8' });
    assert.equal(soft.status, 1); // non-policy hooks fail open (non-blocking error)
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('kill-switch denies every tool call and halts while AGENT_STOP exists', () => {
  const dir = tmp();
  try {
    const cfg = { killSwitch: { file: 'AGENT_STOP' } };
    assert.equal(hook(dir, 'kill-switch.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {} }, cfg).stdout, '');
    writeFileSync(path.join(dir, 'AGENT_STOP'), '');
    const r = hook(dir, 'kill-switch.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {} }, cfg);
    assert.equal(r.json.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(r.json.continue, false);
    assert.match(r.json.stopReason, /AGENT_STOP/);
    assert.equal(hook(dir, 'kill-switch.mjs', { hook_event_name: 'UserPromptSubmit', prompt: 'go' }, cfg).json.decision, 'block');
    assert.equal(hook(dir, 'kill-switch.mjs', { hook_event_name: 'Stop' }, cfg).stdout, '');
    const noHalt = hook(dir, 'kill-switch.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} }, { killSwitch: { halt: false } });
    assert.equal(noHalt.json.continue, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('steer injects STEER.md once as additionalContext and clears it; on Stop it blocks with the guidance', () => {
  const dir = tmp();
  try {
    writeFileSync(path.join(dir, 'STEER.md'), 'Focus on the CLI first.\n');
    const r = hook(dir, 'steer.mjs', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {} }, {});
    assert.equal(r.json.hookSpecificOutput.hookEventName, 'PostToolUse');
    assert.match(r.json.hookSpecificOutput.additionalContext, /^OPERATOR STEERING \(from STEER\.md\): Focus on the CLI first\.\nPause what you were about to do/);
    assert.equal(readFileSync(path.join(dir, 'STEER.md'), 'utf8'), '');
    assert.equal(hook(dir, 'steer.mjs', { hook_event_name: 'UserPromptSubmit', prompt: 'x' }, {}).stdout, '');
    writeFileSync(path.join(dir, 'STEER.md'), 'Stop polishing; write the report.');
    const stop = hook(dir, 'steer.mjs', { hook_event_name: 'Stop' }, {});
    assert.equal(stop.json.decision, 'block');
    assert.match(stop.json.reason, /write the report/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loop-detect: warn at 3 identical calls, block at 5; edits reset repeat identity; repeated errors warn', () => {
  const dir = tmp();
  try {
    const cfg = { loopDetect: { repeatWarn: 3, repeatBlock: 5, errorWarn: 3 } };
    const post = (tool_name: string, tool_input: unknown, extra: Record<string, unknown> = {}) => hook(dir, 'loop-detect.mjs', { hook_event_name: 'PostToolUse', tool_name, tool_input, tool_response: {}, ...extra }, cfg);
    const grep = { pattern: 'foo', path: 'src' };
    assert.equal(post('Grep', grep).stdout, '');
    assert.equal(post('Grep', grep).stdout, '');
    const warn = post('Grep', grep);
    assert.match(warn.json.hookSpecificOutput.additionalContext, /same tool call 3 times/);
    assert.equal(post('Grep', grep).stdout, ''); // warned once per key
    const block = post('Grep', grep);
    assert.equal(block.json.decision, 'block');
    assert.ok(block.json.reason.includes(library.REPLAN.text));

    // `npm test` re-run after an edit is progress, not a loop
    const test1 = { command: 'npm test' };
    post('Bash', test1);
    post('Bash', test1);
    post('Edit', { file_path: 'src/a.ts', old_string: 'a', new_string: 'b' });
    assert.equal(post('Bash', test1).stdout, '');

    const failure = (n: number) => hook(dir, 'loop-detect.mjs', { hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command: `make build-${n}` }, error: 'error: cannot find module "zod"' }, cfg);
    failure(1);
    failure(2);
    const errWarn = failure(3);
    assert.equal(errWarn.json.hookSpecificOutput.hookEventName, 'PostToolUseFailure');
    assert.match(errWarn.json.hookSpecificOutput.additionalContext, /same error \(3 times\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('budget: soft warning, hard deny at the tool-call limit, and stop-gate lets the agent wrap up', () => {
  const dir = tmp();
  try {
    const cfg = { verifiers: [failingVerifier], budget: { maxToolCalls: 4, warnAt: [0.5] } };
    const pre = () => hook(dir, 'budget.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {} }, cfg);
    const post = () => hook(dir, 'budget.mjs', { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {} }, cfg);
    assert.equal(pre().stdout, '');
    assert.equal(post().stdout, '');
    const warn = post();
    assert.match(warn.json.hookSpecificOutput.additionalContext, /Budget check: 50% of toolCalls used/);
    post();
    post();
    const deny = pre();
    assert.equal(deny.json.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(deny.json.hookSpecificOutput.permissionDecisionReason, /BUDGET EXHAUSTED/);
    assert.equal(hook(dir, 'stop-gate.mjs', { hook_event_name: 'Stop', stop_hook_active: false }, cfg).stdout, '');
    pre();
    pre();
    assert.equal(pre().json.continue, false); // grace denials exhausted → halt
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const hasGit = spawnSync('git', ['--version']).status === 0;

test('commit-on-stop commits tracked changes only and never blocks', { skip: !hasGit }, () => {
  const dir = tmp();
  try {
    const git = (...args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    git('init', '-q');
    writeFileSync(path.join(dir, 'a.txt'), 'one\n');
    git('add', 'a.txt');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
    writeFileSync(path.join(dir, 'a.txt'), 'two\n');
    writeFileSync(path.join(dir, 'scratch.log'), 'untracked\n');
    const r = hook(dir, 'commit-on-stop.mjs', { hook_event_name: 'Stop' }, { commitOnStop: { messagePrefix: 'checkpoint' } });
    assert.equal(r.code, 0);
    assert.equal(r.json?.decision, undefined);
    assert.match(git('log', '--oneline', '-1').stdout, /checkpoint: /);
    assert.match(git('status', '--porcelain').stdout, /\?\? scratch\.log/);
    const notRepo = tmp();
    assert.equal(hook(notRepo, 'commit-on-stop.mjs', { hook_event_name: 'Stop' }, {}).code, 0); // not a repo: silent
    rmSync(notRepo, { recursive: true, force: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('post-edit-check returns checker output as additionalContext for matching files only', () => {
  const dir = tmp();
  try {
    const cfg = { postEditCheck: { checks: [{ name: 'lint', glob: 'src/**/*.ts', command: 'grep -n "var " {file} && exit 1 || exit 0' }] } };
    mkdirSync(path.join(dir, 'src'), { recursive: true });
    writeFileSync(path.join(dir, 'src/a.ts'), 'var x = 1;\n');
    writeFileSync(path.join(dir, 'README.md'), 'var in docs\n');
    const r = hook(dir, 'post-edit-check.mjs', { hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: path.join(dir, 'src/a.ts') } }, cfg);
    assert.equal(r.json.hookSpecificOutput.hookEventName, 'PostToolUse');
    assert.match(r.json.hookSpecificOutput.additionalContext, /lint: src\/a\.ts[\s\S]*1:var x = 1;/);
    assert.equal(hook(dir, 'post-edit-check.mjs', { hook_event_name: 'PostToolUse', tool_name: 'Write', tool_input: { file_path: 'README.md' } }, cfg).stdout, '');
    writeFileSync(path.join(dir, 'src/a.ts'), 'const x = 1;\n');
    assert.equal(hook(dir, 'post-edit-check.mjs', { hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: 'src/a.ts' } }, cfg).stdout, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('notify writes to a file channel and escalates to needs_human after a NEEDS_HUMAN note', () => {
  const dir = tmp();
  try {
    const cfg = { name: 'demo', notify: { channels: [{ type: 'file', path: 'notify.jsonl' }], minLevel: 'done' } };
    hook(dir, 'notify.mjs', { hook_event_name: 'Notification', message: 'Claude finished a subtask' }, cfg); // info < done: filtered
    hook(dir, 'notify.mjs', { hook_event_name: 'Stop', last_assistant_message: 'All tasks complete.' }, cfg);
    mkdirSync(path.join(dir, '.claude/harness-state'), { recursive: true });
    writeFileSync(path.join(dir, '.claude/harness-state/NEEDS_HUMAN.md'), '## blocked\n');
    hook(dir, 'notify.mjs', { hook_event_name: 'Stop', last_assistant_message: 'Stopping.' }, cfg);
    const lines = readFileSync(path.join(dir, 'notify.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].level, 'done');
    assert.match(lines[0].body, /All tasks complete/);
    assert.equal(lines[1].level, 'needs_human');
    // Codex legacy notify: event JSON as last argv
    const r = spawnSync(process.execPath, [path.join(HOOKS, 'notify.mjs'), path.join(dir, 'hforge-config.json'), JSON.stringify({ type: 'agent-turn-complete', 'last-assistant-message': 'codex done' })], { input: '', env: cleanEnv({ HFORGE_PROJECT_DIR: dir }), encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.match(readFileSync(path.join(dir, 'notify.jsonl'), 'utf8'), /codex done/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('HFORGE_DISABLE turns hooks into no-ops', () => {
  const dir = tmp();
  try {
    writeFileSync(path.join(dir, 'AGENT_STOP'), '');
    assert.equal(hook(dir, 'kill-switch.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Read' }, {}, { HFORGE_DISABLE: 'kill-switch' }).stdout, '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('_lib.mjs keeps prompt snippets and heuristics in sync with src/prompts and src/autonomy', async () => {
  const lib = await import(pathToFileURL(path.join(HOOKS, '_lib.mjs')).href);
  assert.equal(lib.DEFAULT_PROMPTS.continuation, library.CONTINUATION.text);
  assert.equal(lib.DEFAULT_PROMPTS.completionAudit, library.COMPLETION_AUDIT.text);
  assert.equal(lib.DEFAULT_PROMPTS.blockedAudit, library.BLOCKED_AUDIT.text);
  assert.equal(lib.DEFAULT_PROMPTS.impossibleExit, library.IMPOSSIBLE_EXIT.text);
  assert.equal(lib.DEFAULT_PROMPTS.antiRewardHacking, library.ANTI_REWARD_HACKING.text);
  assert.equal(lib.DEFAULT_PROMPTS.replan, library.REPLAN.text);
  const commands = ['echo x > tests/a.test.ts', 'cat a | tee -a out.log', "sed -i '' 's/a/b/' src/x.ts", 'rm -rf build dist', 'mv a.txt b.txt', 'git checkout -- tests/', 'npm test 2>/dev/null', 'ls -la'];
  for (const c of commands) assert.deepEqual(lib.shellWriteTargets(c), shellWriteTargets(c), c);
  const globs = ['**/*.ts', 'tests/**', '{*.ts,*.js}', 'a{b', 'x}', 'src/[ab]?.js', '[!a]x', '[z-a]', 'file[1', '{a,{b}', 'a.{b,{c,d}}', 'a**b', '{src/**,docs}/x'];
  for (const g of globs) assert.equal(String(lib.globToRegExp(g)), String(globToRegExp(g)), g);
  const texts = ['Would you like me to continue?', 'Let me know if that works.', 'Done: 12 tests pass.', 'It should work now.', 'I believe this is fixed.'];
  for (const t of texts) {
    assert.equal(lib.looksLikeHandBack(t), looksLikeHandBack(t), t);
    assert.equal(lib.looksUnverified(t), looksUnverified(t), t);
  }
  assert.ok(existsSync(path.join(HOOKS, 'notify.mjs')));
});
