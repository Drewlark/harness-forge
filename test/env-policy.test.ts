import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_PROTECTED_PATHS,
  EgressProxy,
  canonicalPath,
  checkDelete,
  checkHost,
  checkRead,
  checkWrite,
  describeFilesystemPolicy,
  describeNetworkPolicy,
  expandHome,
  isPrivateAddress,
  matchHostPattern,
  parseHostPattern,
  proxyEnv,
  resolveFilesystemPolicy,
  resolvePolicyPath,
  workspaceWritePolicy,
} from '../src/env/index.ts';

const tmpRoots: string[] = [];
function tmp(prefix = 'hf-policy-'): string {
  const d = canonicalPath(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpRoots.push(d);
  return d;
}
after(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

describe('policy: paths', () => {
  test('expandHome and resolvePolicyPath', () => {
    assert.equal(expandHome('~', '/home/u'), '/home/u');
    assert.equal(expandHome('~/.ssh', '/home/u'), '/home/u/.ssh');
    assert.equal(expandHome('a/~b', '/home/u'), 'a/~b');
    assert.equal(resolvePolicyPath('src', '/ws', '/home/u'), '/ws/src');
    assert.equal(resolvePolicyPath('../x', '/ws/a', '/home/u'), '/ws/x');
    assert.equal(resolvePolicyPath('~/.aws', '/ws', '/home/u'), '/home/u/.aws');
  });

  test('canonicalPath resolves symlinks and non-existent suffixes', { skip: process.platform === 'win32' }, () => {
    const d = tmp();
    fs.mkdirSync(path.join(d, 'real'));
    fs.symlinkSync(path.join(d, 'real'), path.join(d, 'link'));
    assert.equal(canonicalPath(path.join(d, 'link', 'missing', 'file.txt')), path.join(d, 'real', 'missing', 'file.txt'));
    if (process.platform === 'darwin') assert.equal(canonicalPath('/tmp/does-not-exist-hf'), '/private/tmp/does-not-exist-hf');
  });
});

describe('policy: filesystem decisions', () => {
  test('protected relative entries apply under every writable root; ~ entries absolute', () => {
    const ws = tmp();
    const extra = tmp();
    const home = tmp('hf-home-');
    const r = resolveFilesystemPolicy(workspaceWritePolicy({ extraWrite: [extra] }), { cwd: ws, home });
    assert.ok(r.writeAllow.includes(ws) && r.writeAllow.includes(extra));
    assert.ok(r.protected.includes(path.join(ws, '.git/hooks')));
    assert.ok(r.protected.includes(path.join(extra, '.mcp.json')));
    assert.ok(r.protected.includes(path.join(home, '.bashrc')));
    assert.ok(r.readDeny.includes(path.join(home, '.ssh')));
    assert.ok(DEFAULT_PROTECTED_PATHS.includes('.claude') && DEFAULT_PROTECTED_PATHS.includes('.vscode'));
  });

  test('checkWrite: roots, deny beats allow, protected wins, symlink escape', () => {
    const ws = tmp();
    const outside = tmp();
    fs.mkdirSync(path.join(ws, '.git'));
    fs.symlinkSync(outside, path.join(ws, 'escape'));
    const r = resolveFilesystemPolicy({ read: { default: 'allow' }, write: { allow: ['.'], deny: ['secrets'] }, protected: 'default' }, { cwd: ws, extraWriteRoots: [] });
    assert.deepEqual(checkWrite(r, path.join(ws, 'src/a.ts')), { allowed: true });
    const out = checkWrite(r, path.join(outside, 'x'));
    assert.equal(out.allowed, false);
    assert.match((out as { reason: string }).reason, /outside the writable roots/);
    assert.match((checkWrite(r, path.join(ws, 'secrets/k')) as { reason: string }).reason, /denied by the sandbox write policy/);
    assert.match((checkWrite(r, path.join(ws, '.git/hooks/pre-commit')) as { reason: string }).reason, /protected path/);
    assert.equal(checkWrite(r, path.join(ws, '.git/objects/ab')).allowed, true);
    assert.equal(checkWrite(r, path.join(ws, 'escape/pwned')).allowed, false, 'symlink to outside must not be writable');
  });

  test('git metadata: config/pointer files protected, git work dirs writable, .git file/absent .git protected', () => {
    const repo = tmp();
    fs.mkdirSync(path.join(repo, '.git'));
    const r = resolveFilesystemPolicy(workspaceWritePolicy(), { cwd: repo });
    for (const p of ['.git/commondir', '.git/config.worktree', '.git/info/attributes', '.git/worktrees/x/gitdir', '.git/modules/m/config']) {
      assert.equal(checkWrite(r, path.join(repo, p)).allowed, false, p);
    }
    for (const p of ['.git/objects/ab/cd', '.git/refs/heads/x', '.git/index.lock', '.git/HEAD', '.git/logs/HEAD', '.git/packed-refs', '.git/MERGE_HEAD']) {
      assert.equal(checkWrite(r, path.join(repo, p)).allowed, true, p);
    }
    const wt = tmp();
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${repo}/.git/worktrees/wt\n`);
    assert.equal(checkWrite(resolveFilesystemPolicy(workspaceWritePolicy(), { cwd: wt }), path.join(wt, '.git')).allowed, false);
    const none = tmp();
    assert.equal(checkWrite(resolveFilesystemPolicy(workspaceWritePolicy(), { cwd: none }), path.join(none, '.git')).allowed, false);
    assert.equal(checkWrite(resolveFilesystemPolicy(workspaceWritePolicy({ protected: ['.mcp.json'] }), { cwd: none }), path.join(none, '.git')).allowed, true);
  });

  test('checkDelete refuses to delete a directory containing a protected path', () => {
    const ws = tmp();
    const r = resolveFilesystemPolicy(workspaceWritePolicy(), { cwd: ws });
    assert.equal(checkDelete(r, path.join(ws, '.git')).allowed, false);
    assert.equal(checkDelete(r, path.join(ws, 'build')).allowed, true);
  });

  test('checkRead: most specific wins, ties deny, deny-default keeps writable roots readable', () => {
    const r = resolveFilesystemPolicy({ read: { default: 'allow', deny: ['/data'], allow: ['/data/public'] }, write: { allow: [] } }, { cwd: '/ws' });
    assert.equal(checkRead(r, '/etc/hosts').allowed, true);
    assert.equal(checkRead(r, '/data/private/x').allowed, false);
    assert.equal(checkRead(r, '/data/public/x').allowed, true);
    const tie = resolveFilesystemPolicy({ read: { default: 'allow', deny: ['/d'], allow: ['/d'] }, write: { allow: [] } }, { cwd: '/ws' });
    assert.equal(checkRead(tie, '/d/x').allowed, false);
    const dd = resolveFilesystemPolicy({ read: { default: 'deny', allow: ['/usr'] }, write: { allow: ['/ws'] } }, { cwd: '/' });
    assert.equal(checkRead(dd, '/usr/bin/env').allowed, true);
    assert.equal(checkRead(dd, '/ws/file').allowed, true);
    assert.equal(checkRead(dd, '/home/secret').allowed, false);
  });

  test('describe helpers mention the essentials', () => {
    const ws = tmp();
    const home = tmp('hf-home-');
    const r = resolveFilesystemPolicy(workspaceWritePolicy(), { cwd: ws, home });
    const d = describeFilesystemPolicy(r, { home });
    assert.match(d, /write: only under/);
    assert.match(d, /\.git\/hooks/);
    assert.match(d, /~\/\.ssh/);
    assert.match(describeNetworkPolicy({ mode: 'none' }), /disabled/);
    assert.match(describeNetworkPolicy({ mode: 'allowlist', allow: ['github.com'] }), /github\.com/);
  });
});

describe('policy: hosts', () => {
  test('host patterns', () => {
    assert.equal(matchHostPattern('github.com', 'GitHub.com.'), true);
    assert.equal(matchHostPattern('github.com', 'api.github.com'), false);
    assert.equal(matchHostPattern('*.github.com', 'api.github.com'), true);
    assert.equal(matchHostPattern('*.github.com', 'github.com'), false);
    assert.equal(matchHostPattern('**.github.com', 'github.com'), true);
    assert.equal(matchHostPattern('**.github.com', 'a.b.github.com'), true);
    assert.equal(matchHostPattern('localhost:8080', 'localhost', 8080), true);
    assert.equal(matchHostPattern('localhost:8080', 'localhost', 9090), false);
    assert.deepEqual(parseHostPattern('[::1]:443'), { host: '::1', kind: 'exact', port: 443 });
    assert.equal(matchHostPattern('[::1]', '[::1]', 80), true);
    assert.throws(() => parseHostPattern('*'), /too broad/);
    assert.throws(() => parseHostPattern('git*hub.com'), /wildcards/);
  });

  test('checkHost: modes, deny wins', () => {
    assert.equal(checkHost({ mode: 'none' }, 'a.com').allowed, false);
    assert.equal(checkHost({ mode: 'all' }, 'a.com').allowed, true);
    const p = { mode: 'allowlist' as const, allow: ['**.npmjs.org'], deny: ['evil.npmjs.org'] };
    assert.equal(checkHost(p, 'registry.npmjs.org', 443).allowed, true);
    assert.equal(checkHost(p, 'evil.npmjs.org', 443).allowed, false);
    assert.match(checkHost(p, 'example.com', 443).reason, /not in the network allowlist/);
  });

  test('isPrivateAddress', () => {
    for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '100.64.0.1']) assert.equal(isPrivateAddress(a), true, a);
    for (const a of ['93.184.216.34', '1.1.1.1', '2606:4700::1111']) assert.equal(isPrivateAddress(a), false, a);
  });

  test('proxyEnv sets both cases and clears NO_PROXY', () => {
    const e = proxyEnv('http://127.0.0.1:1');
    assert.equal(e.HTTPS_PROXY, 'http://127.0.0.1:1');
    assert.equal(e.http_proxy, 'http://127.0.0.1:1');
    assert.equal(e.ALL_PROXY, 'http://127.0.0.1:1');
    assert.equal(e.NO_PROXY, '');
  });
});

// ---------------------------------------------------------------------------
// EgressProxy against a local HTTP server (no internet)
// ---------------------------------------------------------------------------

function startServer(): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer((req, res) => res.end(`ok ${req.method} ${req.url} host=${req.headers.host}`));
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as net.AddressInfo).port })));
}

function proxyGet(proxyPort: number, url: string): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ host: '127.0.0.1', port: proxyPort, method: 'GET', path: url, headers: { host: u.host }, agent: false }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    req.on('error', reject);
    req.end();
  });
}

function proxyConnect(proxyPort: number, target: string): Promise<{ status: number; socket: net.Socket; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: target, agent: false });
    req.on('connect', (res, socket) => resolve({ status: res.statusCode ?? 0, socket, body: '' }));
    req.on('response', (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, socket: res.socket, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('EgressProxy', () => {
  test('forwards allowed HTTP, blocks others without DNS, tunnels CONNECT, rebinding protection', async () => {
    const { server, port } = await startServer();
    const lookups: string[] = [];
    const resolver = async (h: string) => {
      lookups.push(h);
      return ['127.0.0.1'];
    };
    const proxy = new EgressProxy({ policy: { mode: 'allowlist', allow: ['127.0.0.1', 'internal.example'] }, resolve: resolver });
    await proxy.start();
    try {
      const ok = await proxyGet(proxy.port, `http://127.0.0.1:${port}/hello?x=1`);
      assert.equal(ok.status, 200);
      assert.match(ok.body, /ok GET \/hello\?x=1/);

      const blocked = await proxyGet(proxy.port, 'http://blocked.example/steal');
      assert.equal(blocked.status, 403);
      assert.equal(blocked.headers['x-sandbox-proxy'], 'blocked');
      assert.match(blocked.body, /not in the network allowlist/);
      assert.ok(!lookups.includes('blocked.example'), 'denied hosts must not be resolved');

      // Allowlisted hostname resolving to a private address → DNS-rebinding protection.
      const rebind = await proxyGet(proxy.port, `http://internal.example:${port}/`);
      assert.equal(rebind.status, 403);
      assert.match(rebind.body, /private address/);

      const tunnel = await proxyConnect(proxy.port, `127.0.0.1:${port}`);
      assert.equal(tunnel.status, 200);
      const reply = await new Promise<string>((resolve) => {
        let data = '';
        tunnel.socket.on('data', (c) => {
          data += c;
          if (data.includes('ok GET')) resolve(data);
        });
        tunnel.socket.write(`GET /tunneled HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
      });
      assert.match(reply, /ok GET \/tunneled/);
      tunnel.socket.destroy();

      const denied = await proxyConnect(proxy.port, 'evil.example:443');
      assert.equal(denied.status, 403);
      denied.socket.destroy();

      assert.ok(proxy.log.some((e) => e.host === 'evil.example' && !e.allowed && e.method === 'CONNECT'));
      assert.ok(proxy.log.some((e) => e.host === '127.0.0.1' && e.allowed));

      proxy.setPolicy({ mode: 'allowlist', allow: ['internal.example'], allowPrivateAddresses: true });
      const privOk = await proxyGet(proxy.port, `http://internal.example:${port}/`);
      assert.equal(privOk.status, 200);
      assert.match(privOk.body, /host=internal\.example/);
    } finally {
      await proxy.close();
      await new Promise((r) => server.close(r));
    }
  });

  test('deny patterns win and close() tears down open tunnels', async () => {
    const { server, port } = await startServer();
    const proxy = new EgressProxy({ policy: { mode: 'allowlist', allow: ['127.0.0.1', '**.example.com'], deny: ['bad.example.com'] }, resolve: async () => ['93.184.216.34'] });
    await proxy.start();
    try {
      const d = await proxyGet(proxy.port, 'http://bad.example.com/');
      assert.equal(d.status, 403);
      assert.match(d.body, /deny pattern/);
      const tunnel = await proxyConnect(proxy.port, `127.0.0.1:${port}`);
      assert.equal(tunnel.status, 200);
      const closed = new Promise<void>((r) => tunnel.socket.on('close', () => r()));
      const t = Date.now();
      await proxy.close();
      await closed;
      assert.ok(Date.now() - t < 2000, 'close() should not wait for idle tunnels');
      assert.equal(proxy.running, false);
    } finally {
      await proxy.close();
      await new Promise((r) => server.close(r));
    }
  });
});
