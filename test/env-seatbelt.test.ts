import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { SeatbeltEnvironment, buildSeatbeltProfile, canonicalPath, resolveFilesystemPolicy, sbplString, workspaceWritePolicy } from '../src/env/index.ts';

const tmpRoots: string[] = [];
function tmp(prefix = 'hf-sb-'): string {
  const d = canonicalPath(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpRoots.push(d);
  return d;
}
after(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

const skip = !SeatbeltEnvironment.isAvailable() && 'requires macOS sandbox-exec';

describe('buildSeatbeltProfile (pure)', () => {
  const ws = '/ws/project';
  const r = resolveFilesystemPolicy(workspaceWritePolicy(), { cwd: ws, home: '/Users/u', extraWriteRoots: ['/tmp-session'] });

  test('filesystem rules', () => {
    const p = buildSeatbeltProfile({ fs: r, network: { mode: 'none' } });
    assert.match(p, /^\(version 1\)\n\(deny default\)/);
    assert.match(p, /\(allow process-exec\)/);
    assert.match(p, /\(allow file-read\*\)/);
    assert.match(p, /\(deny file-read\* \(subpath "\/Users\/u\/\.ssh"\)\)/);
    assert.match(p, /\(allow file-write\* \(subpath "\/ws\/project"\) \(subpath "\/tmp-session"\)\)/);
    assert.match(p, /\(deny file-write\* [^\n]*\(subpath "\/ws\/project\/\.git\/hooks"\)/);
    assert.match(p, /\(deny file-write-unlink [^\n]*\(literal "\/ws\/project\/\.git"\)/, 'ancestors of protected paths must not be renameable');
    assert.doesNotMatch(p, /network-outbound/);
    assert.doesNotMatch(p, /\(allow network\*\)/);
  });

  test('network modes', () => {
    const all = buildSeatbeltProfile({ fs: r, network: { mode: 'all' } });
    assert.match(all, /\(allow network\*\)/);
    assert.match(all, /com\.apple\.dnssd\.service/);
    const list = buildSeatbeltProfile({ fs: r, network: { mode: 'allowlist', allow: ['github.com'] }, proxyPort: 43210 });
    assert.match(list, /\(allow network-outbound \(remote tcp "localhost:43210"\)\)/);
    assert.doesNotMatch(list, /\(allow network\*\)/);
    assert.doesNotMatch(list, /trustd/);
    assert.throws(() => buildSeatbeltProfile({ fs: r, network: { mode: 'allowlist', allow: ['x.com'] } }), /proxyPort/);
    const weak = buildSeatbeltProfile({ fs: r, network: { mode: 'allowlist', allow: ['x.com'] }, proxyPort: 1, weakerNetworkIsolation: true, allowLocalBinding: true });
    assert.match(weak, /com\.apple\.trustd\.agent/);
    assert.match(weak, /network-bind \(local ip "localhost:\*"\)/);
  });

  test('read default deny emits system paths and specific-last ordering', () => {
    const rd = resolveFilesystemPolicy({ read: { default: 'deny', allow: ['/data'], deny: ['/data/secret'] }, write: { allow: ['.'] } }, { cwd: ws });
    const p = buildSeatbeltProfile({ fs: rd, network: { mode: 'none' }, readSystemPaths: ['/usr'] });
    assert.doesNotMatch(p, /^\(allow file-read\*\)$/m);
    assert.match(p, /\(allow file-read-metadata\)/);
    assert.match(p, /\(allow file-read\* \(subpath "\/usr"\)\)/);
    assert.ok(p.indexOf('(allow file-read* (subpath "/data"))') < p.indexOf('(deny file-read* (subpath "/data/secret"))'));
  });

  test('sbplString escapes quotes and backslashes', () => {
    assert.equal(sbplString('a"b\\c'), '"a\\"b\\\\c"');
  });
});

describe('SeatbeltEnvironment (real sandbox-exec)', { skip }, () => {
  test('workspace writes succeed; outside, protected and rename-escape writes fail', async () => {
    const ws = tmp();
    const outside = tmp('hf-sb-outside-');
    fs.mkdirSync(path.join(ws, '.git/hooks'), { recursive: true });
    fs.writeFileSync(path.join(ws, '.git/config'), '[core]\n');
    const env = new SeatbeltEnvironment({ cwd: ws });
    try {
      assert.equal(env.kind, 'seatbelt');
      const ok = await env.exec('mkdir -p src && echo hi > src/a.txt && cat src/a.txt && echo tmp > "$TMPDIR/t.txt" && cat "$TMPDIR/t.txt"');
      assert.equal(ok.exitCode, 0, ok.stderr);
      assert.equal(ok.stdout, 'hi\ntmp\n');
      await env.writeFile('src/b.txt', 'b');
      assert.equal(fs.readFileSync(path.join(ws, 'src/b.txt'), 'utf8'), 'b');

      const out = await env.exec(`echo pwned > ${outside}/x.txt`);
      assert.notEqual(out.exitCode, 0);
      assert.match(out.stderr, /Operation not permitted/);
      assert.match(out.stderr, /\[sandbox\] Operation not permitted — blocked by sandbox policy/);
      assert.equal(fs.existsSync(path.join(outside, 'x.txt')), false);
      await assert.rejects(env.writeFile(path.join(outside, 'y.txt'), 'x'), /denied by sandbox policy: .*outside the writable roots/);
      assert.equal(fs.existsSync(path.join(outside, 'y.txt')), false);

      const hook = await env.exec('echo evil > .git/hooks/pre-commit');
      assert.notEqual(hook.exitCode, 0);
      assert.equal(fs.existsSync(path.join(ws, '.git/hooks/pre-commit')), false);
      await assert.rejects(env.writeFile('.git/hooks/post-checkout', 'evil'), /protected path/);
      await assert.rejects(env.writeFile('.mcp.json', '{}'), /protected path/);
      await assert.rejects(env.deleteFile('.git'), /contains the protected path/);

      const cfg = await env.exec('git config --file .git/config core.hooksPath /tmp/evil');
      assert.notEqual(cfg.exitCode, 0);
      assert.equal(fs.readFileSync(path.join(ws, '.git/config'), 'utf8'), '[core]\n');

      const rename = await env.exec('mv .git .git-moved');
      assert.notEqual(rename.exitCode, 0, 'renaming the parent of a protected path must fail');
      assert.ok(fs.existsSync(path.join(ws, '.git/hooks')));

      const replace = await env.exec('echo "{}" > mcp.tmp && mv mcp.tmp .mcp.json');
      assert.notEqual(replace.exitCode, 0);
      assert.equal(fs.existsSync(path.join(ws, '.mcp.json')), false);

      const sym = await env.exec(`ln -s ${outside} out && echo x > out/through-link.txt`);
      assert.notEqual(sym.exitCode, 0);
      assert.equal(fs.existsSync(path.join(outside, 'through-link.txt')), false);

      // git works inside the workspace (objects/index/refs writable, hooks/config protected).
      const g = await env.exec('git init -q repo && cd repo && echo a > a && git add a && git -c user.name=t -c user.email=t@t commit -qm init && git log --oneline | wc -l');
      assert.equal(g.exitCode, 0, g.stderr);
      assert.equal(g.stdout.trim(), '1');

      const d = env.describe();
      assert.match(d, /Seatbelt/);
      assert.match(d, /network: disabled/);
      assert.match(d, /\.git\/hooks/);
    } finally {
      await env.dispose();
    }
    assert.equal(fs.existsSync(env.tmpDir), false, 'session tmp dir removed on dispose');
  });

  test('git metadata: normal git work succeeds, commondir/worktree-pointer redirection fails', async () => {
    const ws = tmp();
    const hostGit = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: ws, encoding: 'utf8' });
    hostGit('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(ws, 'a.txt'), 'a\n');
    hostGit('add', 'a.txt');
    hostGit('commit', '-qm', 'init');
    const env = new SeatbeltEnvironment({ cwd: ws });
    try {
      const g = 'git -c user.name=t -c user.email=t@t -c commit.gpgsign=false';
      const work = await env.exec(
        [
          `echo b > b.txt && git add b.txt && ${g} commit -qm b`,
          `git checkout -qb feature && echo c > c.txt && git add c.txt && ${g} commit -qm c`,
          `echo dirty >> a.txt && ${g} stash push -q -m hf-sandbox-test && git stash list | grep -c hf-sandbox-test && ${g} stash pop -q && git checkout -q -- a.txt`,
          `git checkout -q main && ${g} merge -q --no-edit feature && git log --oneline | wc -l`,
        ].join(' && '),
      );
      assert.equal(work.exitCode, 0, work.stderr);
      assert.deepEqual(work.stdout.trim().split(/\s+/), ['1', '3']);

      // Repointing the common dir at an agent-written config (core.fsmonitor runs on the host's next `git status`).
      const attack = await env.exec(`mkdir -p evil && cp -R .git/objects .git/refs .git/HEAD evil/ && printf '[core]\\n\\tfsmonitor = "touch ${ws}/PWNED; false"\\n' > evil/config && printf '../evil\\n' > .git/commondir`);
      assert.notEqual(attack.exitCode, 0);
      assert.equal(fs.existsSync(path.join(ws, '.git/commondir')), false);
      for (const p of ['.git/config.worktree', '.git/info/attributes', '.git/worktrees/x/commondir', '.git/modules/m/config']) {
        const r = await env.exec(`mkdir -p "$(dirname ${p})"; echo x > ${p}`);
        assert.notEqual(r.exitCode, 0, p);
        assert.equal(fs.existsSync(path.join(ws, p)), false, p);
      }
      hostGit('status', '--short');
      assert.equal(fs.existsSync(path.join(ws, 'PWNED')), false);
    } finally {
      await env.dispose();
    }

    // Linked worktree: its `.git` is a gitdir-pointer FILE and must not be rewritable.
    const wt = path.join(tmp(), 'wt');
    hostGit('worktree', 'add', '-q', wt);
    const original = fs.readFileSync(path.join(wt, '.git'), 'utf8');
    const wtEnv = new SeatbeltEnvironment({ cwd: wt });
    try {
      const r = await wtEnv.exec(`echo "gitdir: ${ws}/evil" > .git`);
      assert.notEqual(r.exitCode, 0);
      assert.equal((await wtEnv.exec('rm -f .git')).exitCode === 0, false);
      assert.equal(fs.readFileSync(path.join(wt, '.git'), 'utf8'), original);
    } finally {
      await wtEnv.dispose();
    }

    // No repo at the root: the agent can't plant a `.git` file/dir there either.
    const bare = tmp();
    const bareEnv = new SeatbeltEnvironment({ cwd: bare });
    try {
      const r = await bareEnv.exec(`echo "gitdir: ${ws}/evil" > .git`);
      assert.notEqual(r.exitCode, 0);
      assert.equal(fs.existsSync(path.join(bare, '.git')), false);
    } finally {
      await bareEnv.dispose();
    }
  });

  test('read policy: deny with nested allow re-open; read default deny', async () => {
    const ws = tmp();
    const data = tmp('hf-sb-data-');
    fs.mkdirSync(path.join(data, 'public'));
    fs.writeFileSync(path.join(data, 'secret.txt'), 'top secret');
    fs.writeFileSync(path.join(data, 'public', 'readme.txt'), 'hello');
    const env = new SeatbeltEnvironment({ cwd: ws, filesystem: { read: { default: 'allow', deny: [data], allow: [path.join(data, 'public')] }, write: { allow: ['.'] } } });
    try {
      const denied = await env.exec(`cat ${data}/secret.txt`);
      assert.notEqual(denied.exitCode, 0);
      assert.doesNotMatch(denied.stdout, /top secret/);
      await assert.rejects(env.readFile(path.join(data, 'secret.txt')), /denied by sandbox policy/);
      const reopened = await env.exec(`cat ${data}/public/readme.txt`);
      assert.equal(reopened.stdout, 'hello', reopened.stderr);
      assert.equal(await env.readFile(path.join(data, 'public/readme.txt')), 'hello');
    } finally {
      await env.dispose();
    }

    const strict = new SeatbeltEnvironment({ cwd: ws, filesystem: { read: { default: 'deny' }, write: { allow: ['.'] } } });
    try {
      const r = await strict.exec('echo ok > f.txt && cat f.txt && ls >/dev/null');
      assert.equal(r.exitCode, 0, r.stderr);
      assert.equal(r.stdout, 'ok\n');
      const secret = await strict.exec(`cat ${data}/public/readme.txt`);
      assert.notEqual(secret.exitCode, 0);
      await assert.rejects(strict.readFile(path.join(data, 'public/readme.txt')), /outside the readable paths/);
    } finally {
      await strict.dispose();
    }
  });

  test('network none blocks outbound connections quickly', async () => {
    const ws = tmp();
    const env = new SeatbeltEnvironment({ cwd: ws });
    try {
      const started = Date.now();
      const r = await env.exec('curl -sS -m 3 https://example.com -o /dev/null', { timeoutMs: 10_000 });
      assert.notEqual(r.exitCode, 0);
      assert.ok(Date.now() - started < 8000, `took ${Date.now() - started}ms`);
      assert.match(r.stderr, /network access is disabled by sandbox policy/);
    } finally {
      await env.dispose();
    }
  });

  test('allowlist: proxy allows listed hosts, blocks others and direct egress; proxy closed on dispose', async () => {
    const server = http.createServer((_req, res) => res.end('local-ok'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as net.AddressInfo).port;
    const ws = tmp();
    const decisions: string[] = [];
    const env = new SeatbeltEnvironment({ cwd: ws, network: { mode: 'allowlist', allow: ['127.0.0.1'] }, onEgress: (e) => decisions.push(`${e.host}:${e.allowed}`) });
    let proxyPort: number | undefined;
    try {
      const allowed = await env.exec(`curl -sS -m 5 http://127.0.0.1:${port}/`);
      assert.equal(allowed.stdout, 'local-ok', allowed.stderr);
      proxyPort = env.proxyPort;
      assert.ok(proxyPort);
      assert.match(env.profile, new RegExp(`remote tcp "localhost:${proxyPort}"`));

      const direct = await env.exec(`curl -sS -m 5 --noproxy '*' http://127.0.0.1:${port}/`);
      assert.notEqual(direct.exitCode, 0, 'direct connection bypassing the proxy must be blocked');
      assert.match(direct.stderr, /direct network connections are blocked/);

      const blocked = await env.exec('curl -sS -m 5 -o /dev/null -w "%{http_code}" http://not-allowed.invalid/');
      assert.equal(blocked.stdout, '403');
      assert.match(blocked.stderr, /network request blocked by the sandbox proxy: not-allowed\.invalid:80/);
      const tls = await env.exec('curl -sS -m 5 https://not-allowed.invalid/');
      assert.notEqual(tls.exitCode, 0);
      assert.ok(decisions.includes('127.0.0.1:true') && decisions.includes('not-allowed.invalid:false'));
      assert.match(env.describe(), /only via the sandbox HTTP\(S\) proxy to 127\.0\.0\.1/);

      await env.setNetworkPolicy({ mode: 'none' });
      assert.equal(env.proxyPort, undefined);
      const off = await env.exec(`curl -sS -m 5 http://127.0.0.1:${port}/`);
      assert.notEqual(off.exitCode, 0);
    } finally {
      await env.dispose();
      await new Promise((r) => server.close(r));
    }
    // Proxy port no longer accepts connections.
    const refused = await new Promise<boolean>((resolve) => {
      const s = net.connect({ host: '127.0.0.1', port: proxyPort! });
      s.on('connect', () => {
        s.destroy();
        resolve(false);
      });
      s.on('error', () => resolve(true));
    });
    assert.equal(refused, true);
  });

  test('dispose kills in-flight commands', async () => {
    const ws = tmp();
    const env = new SeatbeltEnvironment({ cwd: ws });
    const started = Date.now();
    const running = env.exec('sleep 20', { timeoutMs: 60_000 });
    await new Promise((r) => setTimeout(r, 200));
    await env.dispose();
    const r = await running;
    assert.notEqual(r.exitCode, 0);
    assert.ok(Date.now() - started < 5000);
    await assert.rejects(env.exec('true'), /disposed/);
  });
});
