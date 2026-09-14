import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  BwrapEnvironment,
  DockerEnvironment,
  buildBwrapArgs,
  canonicalPath,
  resolveFilesystemPolicy,
  workspaceWritePolicy,
  type CommandRunner,
  type PathProbe,
} from '../src/env/index.ts';
import type { ExecResult } from '../src/core/types.ts';

type CoreExecResult = ExecResult;

const tmpRoots: string[] = [];
function tmp(prefix = 'hf-bd-'): string {
  const d = canonicalPath(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpRoots.push(d);
  return d;
}
after(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

/** Index of a flag sequence in argv (e.g. ['--bind', '/ws', '/ws']). */
function seqIndex(argv: string[], seq: string[]): number {
  for (let i = 0; i <= argv.length - seq.length; i++) if (seq.every((s, j) => argv[i + j] === s)) return i;
  return -1;
}

describe('buildBwrapArgs', () => {
  const existing = new Map<string, 'dir' | 'file'>([
    ['/ws', 'dir'],
    ['/ws/.git/hooks', 'dir'],
    ['/ws/.git/config', 'file'],
    ['/session-tmp', 'dir'],
    ['/hf-fake-home/u/.ssh', 'dir'],
    ['/hf-fake-home/u/.netrc', 'file'],
    ['/ws/secrets', 'dir'],
  ]);
  const probe: PathProbe = (p) => existing.get(p) ?? null;
  const fsPolicy = resolveFilesystemPolicy(
    { ...workspaceWritePolicy(), write: { allow: ['.'], deny: ['secrets'] } },
    { cwd: '/ws', home: '/hf-fake-home/u', extraWriteRoots: ['/session-tmp'] },
  );

  test('workspace-write, network none', () => {
    const a = buildBwrapArgs({ command: 'echo hi', cwd: '/ws', fs: fsPolicy, network: { mode: 'none' }, probe });
    assert.deepEqual(a.slice(0, 2), ['--die-with-parent', '--new-session']);
    assert.ok(a.includes('--unshare-net'));
    assert.ok(a.includes('--unshare-pid'));
    const ro = seqIndex(a, ['--ro-bind', '/', '/']);
    const tmpfs = seqIndex(a, ['--tmpfs', '/tmp']);
    const bindWs = seqIndex(a, ['--bind', '/ws', '/ws']);
    const bindTmp = seqIndex(a, ['--bind', '/session-tmp', '/session-tmp']);
    const hooks = seqIndex(a, ['--ro-bind', '/ws/.git/hooks', '/ws/.git/hooks']);
    const cfg = seqIndex(a, ['--ro-bind', '/ws/.git/config', '/ws/.git/config']);
    const secrets = seqIndex(a, ['--ro-bind', '/ws/secrets', '/ws/secrets']);
    assert.ok(ro >= 0 && tmpfs > ro && bindWs > tmpfs && bindTmp > tmpfs, 'base, tmpfs, then writable binds');
    assert.ok(hooks > bindWs && cfg > bindWs && secrets > bindWs, 'protected/deny re-bound read-only after writable roots');
    assert.equal(seqIndex(a, ['--ro-bind', '/ws/.mcp.json', '/ws/.mcp.json']), -1, 'non-existent protected paths cannot be bound');
    // read denies: dir masked with tmpfs, file with /dev/null
    assert.ok(seqIndex(a, ['--tmpfs', '/hf-fake-home/u/.ssh', '--remount-ro', '/hf-fake-home/u/.ssh']) > tmpfs);
    assert.ok(seqIndex(a, ['--ro-bind', '/dev/null', '/hf-fake-home/u/.netrc']) > tmpfs);
    assert.deepEqual(a.slice(-6), ['--chdir', '/ws', '--', '/bin/bash', '-c', 'echo hi']);
  });

  test('network all keeps the network namespace; read default deny binds system paths only', () => {
    const rd = resolveFilesystemPolicy({ read: { default: 'deny', allow: ['/data'] }, write: { allow: ['/ws'] } }, { cwd: '/ws' });
    const a = buildBwrapArgs({ command: 'ls', cwd: '/ws', fs: rd, network: { mode: 'all' }, probe: (p) => (p === '/data' || p === '/ws' ? 'dir' : null), readSystemPaths: ['/usr', '/etc'], unsharePid: false, extraArgs: ['--cap-drop', 'ALL'] });
    assert.ok(!a.includes('--unshare-net'));
    assert.ok(!a.includes('--unshare-pid'));
    assert.equal(seqIndex(a, ['--ro-bind', '/', '/']), -1);
    assert.ok(seqIndex(a, ['--ro-bind-try', '/usr', '/usr']) >= 0);
    assert.ok(seqIndex(a, ['--ro-bind', '/data', '/data']) >= 0);
    assert.ok(seqIndex(a, ['--bind', '/ws', '/ws']) >= 0);
    assert.ok(seqIndex(a, ['--cap-drop', 'ALL']) > seqIndex(a, ['--chdir', '/ws']));
  });

  test('BwrapEnvironment: argv via argsFor, allowlist fails closed unless acknowledged', async () => {
    const ws = tmp();
    const env = new BwrapEnvironment({ cwd: ws });
    try {
      assert.equal(env.kind, 'bwrap');
      const a = env.argsFor('make test');
      assert.ok(a.includes('--unshare-net'));
      assert.ok(seqIndex(a, ['--bind', ws, ws]) >= 0);
      assert.ok(seqIndex(a, ['--bind', env.tmpDir, env.tmpDir]) >= 0);
      assert.match(env.describe(), /bubblewrap/);
      if (process.platform !== 'linux') assert.equal(BwrapEnvironment.isAvailable(), false);
      await assert.rejects(env.setNetworkPolicy({ mode: 'allowlist', allow: ['github.com'] }), /cannot enforce a network allowlist/);
    } finally {
      await env.dispose();
    }
    assert.throws(() => new BwrapEnvironment({ cwd: ws, network: { mode: 'allowlist', allow: ['github.com'] } }), /allowUnenforcedNetworkAllowlist/);
    const advisory = new BwrapEnvironment({ cwd: ws, network: { mode: 'allowlist', allow: ['github.com'] }, allowUnenforcedNetworkAllowlist: true });
    assert.ok(!advisory.argsFor('true').includes('--unshare-net'));
    assert.match(advisory.describe(), /advisory/);
    await advisory.dispose();
  });

  test('real bwrap run', { skip: !BwrapEnvironment.isAvailable() && 'bwrap not installed (Linux only)' }, async () => {
    const ws = tmp();
    const env = new BwrapEnvironment({ cwd: ws });
    try {
      const r = await env.exec('echo hi > a.txt && cat a.txt');
      assert.equal(r.stdout, 'hi\n', r.stderr);
      const out = await env.exec('echo x > /etc/hf-should-fail');
      assert.notEqual(out.exitCode, 0);
    } finally {
      await env.dispose();
    }
  });
});

// ---------------------------------------------------------------------------
// Docker (fake runner)
// ---------------------------------------------------------------------------

type Call = { file: string; args: string[]; stdin?: string; timeoutMs?: number };

function fakeDocker(behavior: (c: Call) => Partial<CoreExecResult> | Promise<Partial<CoreExecResult>> | undefined = () => undefined) {
  const calls: Call[] = [];
  let n = 0;
  const runner: CommandRunner = async (file, args, o) => {
    const c = { file, args, stdin: o.stdin, timeoutMs: o.timeoutMs };
    calls.push(c);
    const custom = await behavior(c);
    const base: ExecResult = { exitCode: 0, stdout: '', stderr: '', durationMs: 1 };
    if (custom) return { ...base, ...custom };
    if (args[0] === 'run') return { ...base, stdout: `container${++n}\n` };
    if (args[0] === 'commit') return { ...base, stdout: 'sha256:abc\n' };
    return base;
  };
  return { calls, runner };
}

describe('DockerEnvironment (injectable runner)', () => {
  test('run/exec argv, network none, resources, lazy start', async () => {
    const host = tmp();
    const { calls, runner } = fakeDocker((c) => (c.args[0] === 'exec' && c.args.includes('echo hi') ? { stdout: 'hi\n' } : undefined));
    const env = new DockerEnvironment({ image: 'node:22', hostWorkspace: host, runner, resources: { cpus: 2, memoryMb: 1024 }, user: '1000:1000', env: { FOO: 'bar' } });
    assert.equal(calls.length, 0, 'container starts lazily');
    const r = await env.exec('echo hi', { cwd: 'sub', env: { X: '1' }, stdin: 'data' });
    assert.equal(r.stdout, 'hi\n');
    const run = calls[0].args;
    assert.equal(calls[0].file, 'docker');
    assert.deepEqual(run.slice(0, 3), ['run', '-d', '--init']);
    assert.ok(seqIndex(run, ['-v', `${host}:/workspace`]) >= 0);
    assert.ok(seqIndex(run, ['--network', 'none']) >= 0);
    assert.ok(seqIndex(run, ['--cpus', '2']) >= 0 && seqIndex(run, ['--memory', '1024m']) >= 0);
    assert.ok(seqIndex(run, ['--security-opt', 'no-new-privileges']) >= 0 && seqIndex(run, ['--cap-drop', 'ALL']) >= 0);
    assert.ok(seqIndex(run, ['-e', 'FOO=bar']) >= 0 && seqIndex(run, ['--user', '1000:1000']) >= 0);
    assert.deepEqual(run.slice(-3), ['node:22', 'sleep', 'infinity']);
    const ex = calls[1].args;
    assert.deepEqual(ex.slice(0, 4), ['exec', '-i', '-w', '/workspace/sub']);
    assert.ok(ex.some((a) => a.startsWith('HFORGE_EXEC_ID=')));
    assert.ok(seqIndex(ex, ['-e', 'X=1']) >= 0);
    assert.deepEqual(ex.slice(-4), ['container1', '/bin/sh', '-c', 'echo hi']);
    assert.equal(calls[1].stdin, 'data');
    await env.exec('true');
    assert.equal(calls.filter((c) => c.args[0] === 'run').length, 1, 'container reused');
    assert.match(env.describe(), /network: disabled/);
    await env.dispose();
    assert.deepEqual(calls.at(-1)!.args, ['rm', '-f', 'container1']);
  });

  test('file ops go through the bind mount; outside paths via docker exec', async () => {
    const host = tmp();
    const { calls, runner } = fakeDocker((c) => (c.args.includes('cat -- "$1"') ? { stdout: 'PRETTY_NAME=test' } : undefined));
    const env = new DockerEnvironment({ image: 'alpine', hostWorkspace: host, runner });
    try {
      await env.writeFile('src/a.txt', 'hello');
      assert.equal(fs.readFileSync(path.join(host, 'src/a.txt'), 'utf8'), 'hello');
      assert.equal(await env.readFile('/workspace/src/a.txt'), 'hello');
      assert.deepEqual(await env.listDir('src'), [{ name: 'a.txt', isDir: false }]);
      assert.equal((await env.stat('src'))!.isDir, true);
      assert.equal(env.hostPath('/etc/os-release'), null);
      assert.equal(calls.length, 0, 'workspace file ops never call docker');
      assert.equal(await env.readFile('/etc/os-release'), 'PRETTY_NAME=test');
      const cat = calls.find((c) => c.args.includes('cat -- "$1"'))!;
      assert.equal(cat.args.at(-1), '/etc/os-release');
      await env.writeFile('/opt/x.txt', 'payload');
      const w = calls.find((c) => c.args.some((a) => a.includes('cat > "$1"')))!;
      assert.equal(w.stdin, 'payload');
      await assert.rejects(env.deleteFile('.'), /refusing to delete the workspace root/);
    } finally {
      await env.dispose();
    }
  });

  test('timeout kills the in-container process tree by exec id', async () => {
    const host = tmp();
    const { calls, runner } = fakeDocker((c) => (c.args[0] === 'exec' && c.args.includes('sleep 100') ? { exitCode: 137, timedOut: true } : undefined));
    const env = new DockerEnvironment({ image: 'alpine', hostWorkspace: host, runner });
    try {
      const r = await env.exec('sleep 100', { timeoutMs: 50 });
      assert.equal(r.timedOut, true);
      const execId = calls[1].args.find((a) => a.startsWith('HFORGE_EXEC_ID='))!;
      const kill = calls[2].args;
      assert.deepEqual(kill.slice(0, 4), ['exec', '-u', '0', 'container1']);
      assert.ok(kill.at(-1)!.includes(execId) && kill.at(-1)!.includes('kill -KILL'));
    } finally {
      await env.dispose();
    }
  });

  test('snapshot = docker commit + workspace copy; restore recreates container; fork; dispose removes images', async () => {
    const host = tmp();
    const store = tmp('hf-bd-store-');
    const { calls, runner } = fakeDocker();
    const env = new DockerEnvironment({ image: 'alpine', hostWorkspace: host, runner, snapshotStore: store });
    await env.writeFile('a.txt', 'one');
    const snap = await env.snapshot('before');
    const commit = calls.find((c) => c.args[0] === 'commit')!;
    assert.equal(commit.args[2], 'container1');
    assert.match(commit.args[3], /^hforge-snapshot:before/);
    await env.writeFile('a.txt', 'two');
    await env.writeFile('b.txt', 'new');
    await env.restore(snap);
    assert.equal(fs.readFileSync(path.join(host, 'a.txt'), 'utf8'), 'one');
    assert.equal(fs.existsSync(path.join(host, 'b.txt')), false);
    assert.ok(calls.some((c) => c.args[0] === 'rm' && c.args[2] === 'container1'));
    const rerun = calls.filter((c) => c.args[0] === 'run')[1].args;
    assert.equal(rerun.at(-3), commit.args[3], 'restored container runs from the snapshot image');
    assert.equal(env.container, 'container2');

    const child = (await env.fork('try')) as DockerEnvironment;
    assert.notEqual(child.hostWorkspace, host);
    assert.equal(fs.readFileSync(path.join(child.hostWorkspace, 'a.txt'), 'utf8'), 'one');
    await child.writeFile('child.txt', 'c');
    assert.equal(fs.existsSync(path.join(host, 'child.txt')), false);
    await child.exec('true');
    await child.dispose();
    assert.equal(fs.existsSync(child.hostWorkspace), false, 'fork workspace removed on dispose');

    await env.dispose();
    assert.ok(calls.some((c) => c.args[0] === 'rmi' && c.args.includes(commit.args[3])));
    assert.deepEqual(fs.readdirSync(store), [], 'workspace snapshots removed');
  });

  test('allowlist fails closed; docker run failure surfaces stderr', async () => {
    const host = tmp();
    assert.throws(() => new DockerEnvironment({ image: 'x', hostWorkspace: host, network: { mode: 'allowlist', allow: ['a.com'] } }), /cannot enforce a network allowlist/);
    const adv = new DockerEnvironment({ image: 'x', hostWorkspace: host, network: { mode: 'allowlist', allow: ['a.com'] }, allowUnenforcedNetworkAllowlist: true, proxyUrl: 'http://proxy:3128', runner: fakeDocker().runner });
    assert.ok(seqIndex(adv.runArgs('n'), ['-e', 'HTTPS_PROXY=http://proxy:3128']) >= 0);
    assert.ok(seqIndex(adv.runArgs('n'), ['--network', 'bridge']) >= 0);
    const { runner } = fakeDocker((c) => (c.args[0] === 'run' ? { exitCode: 125, stderr: 'Unable to find image' } : undefined));
    const bad = new DockerEnvironment({ image: 'nope', hostWorkspace: host, runner });
    await assert.rejects(bad.exec('true'), /docker run failed \(exit 125\): Unable to find image/);
    await bad.dispose();
  });

  const hasDocker = spawnSync('docker', ['info'], { timeout: 5000 }).status === 0;
  test('real docker container', { skip: !hasDocker && 'docker not available' }, async () => {
    const host = tmp();
    const env = new DockerEnvironment({ image: 'alpine:3', hostWorkspace: host });
    try {
      const r = await env.exec('echo hi > a.txt && cat a.txt');
      assert.equal(r.stdout, 'hi\n', r.stderr);
      assert.equal(await env.readFile('a.txt'), 'hi\n');
    } finally {
      await env.dispose();
    }
  });
});
