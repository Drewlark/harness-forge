import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BwrapEnvironment, buildBwrapArgs, canonicalPath, resolveFilesystemPolicy, workspaceWritePolicy, type PathProbe } from '../src/env/index.ts';

// bwrap mounts shadow earlier ones, so a read-deny mask emitted before `--bind <writable root>`
// was undone for every denied path inside that root: denyRead: ['.env'] in a writable
// workspace was readable by `cat .env`. The argv tests run anywhere; the real-host test is Linux-only.
function seqIndex(argv: string[], seq: string[], from = 0): number {
  for (let i = from; i <= argv.length - seq.length; i++) if (seq.every((s, j) => argv[i + j] === s)) return i;
  return -1;
}
const lastIndexOf = (argv: string[], seq: string[]) => {
  let i = -1;
  for (let j = seqIndex(argv, seq); j >= 0; j = seqIndex(argv, seq, j + 1)) i = j;
  return i;
};

const existing = new Map<string, 'dir' | 'file'>([
  ['/ws', 'dir'],
  ['/ws/secrets', 'dir'],
  ['/ws/secrets/public', 'dir'],
  ['/ws/.env', 'file'],
  ['/ws/.git/hooks', 'dir'],
  ['/hf-fake-home/u', 'dir'],
  ['/hf-fake-home/u/.ssh', 'dir'],
  ['/hf-fake-home/u/proj', 'dir'],
]);
const probe: PathProbe = (p) => existing.get(p) ?? null;

test('buildBwrapArgs: read denies inside a writable root are masked after the bind that shadows them', () => {
  const fsPolicy = resolveFilesystemPolicy(workspaceWritePolicy({ denyRead: ['secrets', '.env'] }), { cwd: '/ws', home: '/hf-fake-home/u' });
  const a = buildBwrapArgs({ command: 'cat .env', cwd: '/ws', fs: fsPolicy, network: { mode: 'none' }, probe });
  const bindWs = seqIndex(a, ['--bind', '/ws', '/ws']);
  assert.ok(bindWs >= 0);
  assert.ok(lastIndexOf(a, ['--tmpfs', '/ws/secrets', '--remount-ro', '/ws/secrets']) > bindWs, 'denied dir masked after the workspace bind');
  assert.ok(lastIndexOf(a, ['--ro-bind', '/dev/null', '/ws/.env']) > bindWs, 'denied file masked after the workspace bind');
  assert.ok(seqIndex(a, ['--ro-bind', '/ws/.git/hooks', '/ws/.git/hooks']) > bindWs, 'protected paths still re-bound read-only');
});

test('buildBwrapArgs: a home-directory workspace does not unmask ~/.ssh', () => {
  const fsPolicy = resolveFilesystemPolicy(workspaceWritePolicy(), { cwd: '/hf-fake-home/u', home: '/hf-fake-home/u' });
  const a = buildBwrapArgs({ command: 'true', cwd: '/hf-fake-home/u', fs: fsPolicy, network: { mode: 'none' }, probe });
  assert.ok(lastIndexOf(a, ['--tmpfs', '/hf-fake-home/u/.ssh', '--remount-ro', '/hf-fake-home/u/.ssh']) > seqIndex(a, ['--bind', '/hf-fake-home/u', '/hf-fake-home/u']));
});

test('buildBwrapArgs: a read allow nested in a re-masked deny is re-opened after the mask', () => {
  const fsPolicy = resolveFilesystemPolicy({ read: { default: 'allow', deny: ['secrets'], allow: ['secrets/public'] }, write: { allow: ['.'] }, protected: [] }, { cwd: '/ws', home: '/hf-fake-home/u' });
  const a = buildBwrapArgs({ command: 'true', cwd: '/ws', fs: fsPolicy, network: { mode: 'none' }, probe });
  const mask = lastIndexOf(a, ['--tmpfs', '/ws/secrets', '--remount-ro', '/ws/secrets']);
  assert.ok(mask > seqIndex(a, ['--bind', '/ws', '/ws']));
  assert.ok(lastIndexOf(a, ['--bind', '/ws/secrets/public', '/ws/secrets/public']) > mask, 'the allowed subtree is visible (and still writable) again');
});

test('buildBwrapArgs control: a read allow that contains a writable root does not shadow it', () => {
  const fsPolicy = resolveFilesystemPolicy({ read: { default: 'deny', allow: ['/hf-fake-home/u'] }, write: { allow: ['/hf-fake-home/u/proj'] }, protected: [] }, { cwd: '/hf-fake-home/u/proj', home: '/hf-fake-home/u' });
  const a = buildBwrapArgs({ command: 'true', cwd: '/hf-fake-home/u/proj', fs: fsPolicy, network: { mode: 'none' }, probe });
  assert.ok(seqIndex(a, ['--bind', '/hf-fake-home/u/proj', '/hf-fake-home/u/proj']) > lastIndexOf(a, ['--ro-bind', '/hf-fake-home/u', '/hf-fake-home/u']), 'the writable bind stays on top');
});

test('buildBwrapArgs control: no deny inside a writable root leaves argv unchanged in shape', () => {
  const fsPolicy = resolveFilesystemPolicy(workspaceWritePolicy(), { cwd: '/ws', home: '/hf-fake-home/u' });
  const a = buildBwrapArgs({ command: 'true', cwd: '/ws', fs: fsPolicy, network: { mode: 'none' }, probe });
  assert.equal(a.filter((x) => x === '/hf-fake-home/u/.ssh').length, 2, 'outside-root mask emitted once');
});

const HAS_BWRAP = process.platform === 'linux' && BwrapEnvironment.isAvailable();
const roots: string[] = [];
after(() => {
  for (const d of roots) fs.rmSync(d, { recursive: true, force: true });
});

test('real bwrap: a read-denied file inside the writable workspace is not readable', { skip: HAS_BWRAP ? false : 'needs Linux + bwrap' }, async () => {
  const ws = canonicalPath(fs.mkdtempSync(path.join(os.tmpdir(), 'hf-bwrap-deny-')));
  roots.push(ws);
  fs.writeFileSync(path.join(ws, '.env'), 'TOP-SECRET');
  fs.writeFileSync(path.join(ws, 'ok.txt'), 'PUBLIC\n');
  const env = new BwrapEnvironment({ cwd: ws, filesystem: workspaceWritePolicy({ denyRead: ['.env'] }), network: { mode: 'none' } });
  try {
    const r = await env.exec('cat .env 2>&1 || true');
    assert.ok(!r.stdout.includes('TOP-SECRET'), `denied file readable: ${r.stdout}`);
    assert.equal((await env.exec('cat ok.txt')).stdout, 'PUBLIC\n');
    assert.equal((await env.exec('printf new > w.txt && cat w.txt')).stdout, 'new');
  } finally {
    await env.dispose();
  }
});
