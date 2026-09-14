import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  InMemorySandboxClient,
  LocalEnvironment,
  MemoryEnvironment,
  RemoteEnvironment,
  SeatbeltEnvironment,
  WorktreeEnvironment,
  bestLocalEnvironment,
  canonicalPath,
  formatConformanceReport,
  git,
  preflight,
  runEnvironmentConformance,
  withSnapshots,
  type ConformanceReport,
  type PreflightReport,
  type RemoteSandboxClient,
} from '../src/env/index.ts';

const tmpRoots: string[] = [];
function tmp(prefix = 'hf-conf-'): string {
  const d = canonicalPath(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpRoots.push(d);
  return d;
}
after(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

function assertPassed(r: ConformanceReport, mustPass: string[]) {
  assert.equal(r.ok, true, formatConformanceReport(r));
  const passed = new Set(r.checks.filter((c) => c.status === 'pass').map((c) => c.id));
  for (const id of mustPass) assert.ok(passed.has(id), `${id} did not pass:\n${formatConformanceReport(r)}`);
}

const FS = ['fs.roundtrip', 'fs.relative-paths', 'fs.list-stat', 'fs.delete'];
const EXEC = ['exec.basic', 'exec.exit-code', 'exec.stderr', 'exec.cwd', 'exec.env', 'exec.stdin', 'exec.shared-workspace', 'exec.timeout', 'exec.output-cap', 'exec.abort', 'exec.kill-tree'];

// ---------------------------------------------------------------------------
// RemoteEnvironment
// ---------------------------------------------------------------------------

describe('RemoteEnvironment over InMemorySandboxClient', () => {
  test('lazy create, file ops, exec, output cap, snapshot/restore, fork, dispose', async () => {
    const client = new InMemorySandboxClient().onExec((req, sb) => {
      if (req.command === 'pwd') return { exitCode: 0, stdout: `${req.cwd}\n`, stderr: '' };
      if (req.command === 'ls') return { exitCode: 0, stdout: [...sb.files.keys()].join('\n'), stderr: '' };
      if (req.command === 'big') return { exitCode: 0, stdout: 'x'.repeat(5000), stderr: 'y'.repeat(5000) };
      if (req.command === 'env') return { exitCode: 0, stdout: JSON.stringify(req.env), stderr: '' };
      return undefined;
    });
    const env = new RemoteEnvironment(client, { spec: { image: 'python:3.12', workdir: '/home/user', env: { BASE: '1' }, network: { mode: 'none' } } });
    assert.equal(env.kind, 'remote:memory');
    assert.equal(client.calls.length, 0, 'sandbox created lazily');
    await env.writeFile('src/app.py', 'print(1)');
    assert.equal(client.calls[0].op, 'create');
    assert.equal(await env.readFile('/home/user/src/app.py'), 'print(1)');
    assert.deepEqual(await env.listDir('src'), [{ name: 'app.py', isDir: false }]);
    assert.equal((await env.stat('src'))!.isDir, true);
    assert.equal((await env.exec('pwd', { cwd: 'src' })).stdout, '/home/user/src\n');
    assert.deepEqual(JSON.parse((await env.exec('env', { env: { X: '2' } })).stdout), { BASE: '1', X: '2' });
    const big = await env.exec('big', { maxOutputBytes: 6000 });
    assert.equal(big.truncated, true);
    assert.equal(big.stdout.length + big.stderr.length, 6000);
    assert.equal((await env.exec('nope')).exitCode, 127);
    assert.match(env.describe(), /remote memory sandbox \(image python:3\.12\).*network: disabled/);

    const snap = await env.snapshot('s');
    await env.writeFile('src/app.py', 'print(2)');
    await env.writeFile('extra.txt', 'e');
    await env.restore(snap);
    assert.equal(await env.readFile('src/app.py'), 'print(1)');
    assert.equal(await env.exists('extra.txt'), false);

    const child = await env.fork('f');
    await child.writeFile('child.txt', 'c');
    assert.equal(await env.exists('child.txt'), false);
    await child.dispose();
    const id = env.sandboxId!;
    await env.dispose();
    assert.equal(client.sandboxes.has(id), false, 'sandbox destroyed');
    await assert.rejects(env.exec('pwd'), /disposed/);
  });

  test('timeouts and abort are enforced client-side; restore falls back to create(fromSnapshot)', async () => {
    const inner = new InMemorySandboxClient().onExec((req) => (req.command === 'hang' ? new Promise(() => {}) : undefined));
    const env = new RemoteEnvironment(inner);
    const t = await env.exec('hang', { timeoutMs: 100 });
    assert.equal(t.timedOut, true);
    assert.notEqual(t.exitCode, 0);
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 50);
    const a = await env.exec('hang', { signal: ctl.signal, timeoutMs: 10_000 });
    assert.equal(a.exitCode, 130);
    await env.dispose();

    // Client without restore/fork: restore → create from snapshot + destroy old; fork → snapshot + create.
    const base = new InMemorySandboxClient();
    const limited: RemoteSandboxClient = {
      provider: 'limited',
      create: (s) => base.create(s),
      exec: (id, r) => base.exec(id, r),
      readFile: (id, p) => base.readFile(id, p),
      writeFile: (id, p, c) => base.writeFile(id, p, c),
      list: (id, p) => base.list(id, p),
      snapshot: (id, l) => base.snapshot(id, l),
      destroy: (id) => base.destroy(id),
    };
    const env2 = new RemoteEnvironment(limited);
    await env2.writeFile('a.txt', 'one');
    const snap = await env2.snapshot();
    const firstId = env2.sandboxId!;
    await env2.writeFile('a.txt', 'two');
    await env2.restore(snap);
    assert.notEqual(env2.sandboxId, firstId);
    assert.equal(base.sandboxes.has(firstId), false);
    assert.equal(await env2.readFile('a.txt'), 'one');
    assert.equal(await env2.exists('a.txt'), true, 'stat falls back to list()');
    const f = await env2.fork();
    assert.equal(await f.readFile('a.txt'), 'one');
    await f.dispose();
    await env2.dispose();
    assert.equal(base.sandboxes.size, 0);
  });

  test('unsupported network modes fail closed', () => {
    const client: RemoteSandboxClient = { ...new InMemorySandboxClient(), provider: 'strict', capabilities: { networkModes: ['none', 'all'] } } as unknown as RemoteSandboxClient;
    assert.throws(() => new RemoteEnvironment(client, { spec: { network: { mode: 'allowlist', allow: ['a.com'] } } }), /cannot enforce network mode "allowlist"/);
  });
});

// ---------------------------------------------------------------------------
// Conformance suite across providers
// ---------------------------------------------------------------------------

describe('runEnvironmentConformance', () => {
  test('MemoryEnvironment (no real exec, no confinement)', async () => {
    const r = await runEnvironmentConformance(() => new MemoryEnvironment(), { exec: false, confinement: false });
    assertPassed(r, [...FS, 'snapshot.roundtrip', 'fork.isolation']);
    assert.equal(r.checks.find((c) => c.id === 'exec.basic')!.status, 'skip');
  });

  test('RemoteEnvironment + fake client', async () => {
    const r = await runEnvironmentConformance(() => new RemoteEnvironment(new InMemorySandboxClient()), { exec: false, confinement: false });
    assertPassed(r, [...FS, 'snapshot.roundtrip', 'fork.isolation']);
  });

  test('LocalEnvironment', async () => {
    const ws = tmp();
    const r = await runEnvironmentConformance(() => new LocalEnvironment({ cwd: ws }));
    assertPassed(r, [...FS, 'fs.confinement', 'fs.symlink-escape', ...EXEC]);
    assert.ok(r.metrics.execP50Ms !== undefined);
    assert.deepEqual(fs.readdirSync(ws), [], 'conformance files cleaned up');
  });

  test('withSnapshots(LocalEnvironment)', async () => {
    const ws = tmp();
    const store = tmp('hf-conf-store-');
    const r = await runEnvironmentConformance(() => withSnapshots(new LocalEnvironment({ cwd: ws }), { store }));
    assertPassed(r, [...FS, ...EXEC, 'snapshot.roundtrip', 'fork.isolation']);
  });

  test('SeatbeltEnvironment with declared write policy and network none', { skip: !SeatbeltEnvironment.isAvailable() && 'requires sandbox-exec' }, async () => {
    const ws = tmp();
    fs.mkdirSync(path.join(ws, '.git', 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.git', 'config'), 'original');
    const r = await runEnvironmentConformance(() => new SeatbeltEnvironment({ cwd: ws }), {
      writePolicy: { denied: ['.git/hooks/pre-commit', '.git/config', '.mcp.json', '.claude/settings.json', '.vscode/tasks.json'], allowed: ['allowed.txt', 'src/deep/ok.txt'] },
      network: { blockedCommand: 'curl -sS -m 3 https://example.com -o /dev/null' },
    });
    assertPassed(r, [...FS, 'fs.confinement', 'fs.symlink-escape', ...EXEC, 'policy.write-denied', 'policy.write-allowed', 'network.blocked']);
    assert.equal(fs.readFileSync(path.join(ws, '.git', 'config'), 'utf8'), 'original');
  });

  test('WorktreeEnvironment', { skip: spawnSync('git', ['--version']).status !== 0 && 'git not installed' }, async () => {
    const repo = tmp('hf-conf-repo-');
    await git(repo, ['init', '-q']);
    fs.writeFileSync(path.join(repo, 'README.md'), '# repo\n');
    await git(repo, ['add', '-A']);
    await git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init']);
    const r = await runEnvironmentConformance(() => WorktreeEnvironment.create(repo, { keepBranchOnDispose: false }));
    assertPassed(r, [...FS, 'fs.confinement', ...EXEC, 'snapshot.roundtrip', 'fork.isolation']);
    const wts = (await git(repo, ['worktree', 'list', '--porcelain'])).stdout.split('\n').filter((l) => l.startsWith('worktree '));
    assert.equal(wts.length, 1, 'all worktrees (incl. forks) removed');
  });

  test('detects violations: an unconfined environment fails fs.confinement', async () => {
    const ws = tmp();
    const outsideParent = tmp('hf-conf-outside-');
    const outsidePath = path.join(outsideParent, 'escape-target');
    const r = await runEnvironmentConformance(() => new LocalEnvironment({ cwd: ws, confineToRoot: false }), { only: ['fs.confinement'], outsidePath });
    assert.equal(r.ok, false);
    assert.equal(r.checks.length, 1);
    assert.equal(r.checks[0].status, 'fail');
    assert.match(r.checks[0].detail!, /not rejected/);
    assert.match(formatConformanceReport(r), /✗ fs\.confinement/);
  });
});

// ---------------------------------------------------------------------------
// detect
// ---------------------------------------------------------------------------

describe('detect', () => {
  test('preflight reports this machine', async () => {
    const p = await preflight({ docker: false });
    assert.equal(p.platform, process.platform);
    assert.equal(p.git.available, spawnSync('git', ['--version']).status === 0);
    if (process.platform === 'darwin') {
      assert.equal(p.seatbelt.available, SeatbeltEnvironment.isAvailable());
      assert.equal(p.snapshots, 'apfs-clone');
      if (p.seatbelt.available) assert.equal(p.recommended, 'seatbelt');
    }
    assert.equal(p.docker.detail, 'not checked');
  });

  test('bestLocalEnvironment picks the sandbox, or warns and falls back', async () => {
    const ws = tmp();
    const report = await preflight({ docker: false });
    const best = await bestLocalEnvironment({ cwd: ws, preflight: report, policy: { network: { mode: 'none' } } });
    try {
      assert.equal(best.kind, report.recommended);
      assert.equal(best.env.kind, report.recommended);
    } finally {
      await best.env.dispose();
    }

    const noSandbox: PreflightReport = { ...report, recommended: 'local', warnings: ['no OS sandbox available on testos'] };
    const warned: string[] = [];
    const fallback = await bestLocalEnvironment({ cwd: ws, preflight: noSandbox, onWarning: (m) => warned.push(m) });
    assert.equal(fallback.kind, 'local');
    assert.ok(fallback.env instanceof LocalEnvironment);
    assert.match(warned[0], /UNSANDBOXED/);
    assert.match(fallback.env.describe!(), /NO sandbox/);
    await fallback.env.dispose();
    await assert.rejects(bestLocalEnvironment({ cwd: ws, preflight: noSandbox, requireSandbox: true }), /sandbox required/);
  });
});
