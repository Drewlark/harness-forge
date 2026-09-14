import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { LocalEnvironment, SeatbeltEnvironment, WorktreeEnvironment, canonicalPath, cloneDir, createWorktree, git, restoreDir, snapshotDir, withSnapshots } from '../src/env/index.ts';

const tmpRoots: string[] = [];
function tmp(prefix = 'hf-wt-'): string {
  const d = canonicalPath(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpRoots.push(d);
  return d;
}
after(() => {
  for (const d of tmpRoots) fs.rmSync(d, { recursive: true, force: true });
});

const hasGit = spawnSync('git', ['--version']).status === 0;

async function makeRepo(): Promise<string> {
  const repo = tmp('hf-repo-');
  const run = async (...args: string[]) => {
    const r = await git(repo, args);
    assert.equal(r.exitCode, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  await run('init', '-q', '-b', 'main');
  await run('config', 'user.name', 'Test');
  await run('config', 'user.email', 'test@example.com');
  fs.writeFileSync(path.join(repo, 'file.txt'), 'line1\nline2\nline3\n');
  await run('add', '-A');
  await run('commit', '-qm', 'init');
  return repo;
}

async function out(dir: string, ...args: string[]): Promise<string> {
  return (await git(dir, args)).stdout.trim();
}

describe('WorktreeEnvironment', { skip: !hasGit && 'git not installed' }, () => {
  test('createWorktree + env delegation + snapshot/restore', async () => {
    const repo = await makeRepo();
    const dir = path.join(tmp('hf-wtdir-'), 'wt');
    const env = await WorktreeEnvironment.create(repo, { branch: 'agent/one', dir });
    try {
      assert.equal(env.kind, 'worktree');
      assert.equal(env.cwd, canonicalPath(dir));
      assert.equal(env.info.branch, 'agent/one');
      assert.equal(env.info.base, await out(repo, 'rev-parse', 'HEAD'));
      assert.ok(env.info.gitDir.includes(path.join('.git', 'worktrees')));
      assert.equal(await env.readFile('file.txt'), 'line1\nline2\nline3\n');
      const r = await env.exec('git rev-parse --abbrev-ref HEAD');
      assert.equal(r.stdout.trim(), 'agent/one');
      assert.match(env.describe(), /branch agent\/one/);

      const clean = await env.snapshot('clean');
      assert.equal(clean, env.info.base, 'no commit when nothing changed');
      await env.writeFile('file.txt', 'changed\n');
      await env.writeFile('new/untracked.txt', 'u');
      const s1 = await env.snapshot('edit');
      assert.notEqual(s1, clean);
      assert.equal(await out(env.cwd, 'log', '-1', '--format=%s'), 'hforge snapshot: edit');
      await env.writeFile('file.txt', 'later\n');
      await env.writeFile('junk.txt', 'junk');
      await env.restore(s1);
      assert.equal(await env.readFile('file.txt'), 'changed\n');
      assert.equal(await env.exists('junk.txt'), false);
      assert.equal(await env.exists('new/untracked.txt'), true);
      await env.restore(clean);
      assert.equal(await env.readFile('file.txt'), 'line1\nline2\nline3\n');
      assert.equal(await env.exists('new/untracked.txt'), false);
    } finally {
      await env.dispose();
    }
    assert.equal(fs.existsSync(dir), false, 'worktree dir removed');
    assert.equal(await out(repo, 'branch', '--list', 'agent/one'), '', 'branch deleted: no commits beyond base (restored to base)');
  });

  test('dispose keeps branches with work; keepBranch overrides; createWorktree errors are actionable', async () => {
    const repo = await makeRepo();
    const env = await WorktreeEnvironment.create(repo, { branch: 'agent/work' });
    await env.writeFile('a.txt', 'a');
    await env.snapshot('work');
    await env.dispose();
    assert.match(await out(repo, 'branch', '--list', 'agent/work'), /agent\/work/);
    const env2 = await WorktreeEnvironment.create(repo, { branch: 'agent/throwaway' });
    await env2.dispose({ keepBranch: true });
    assert.match(await out(repo, 'branch', '--list', 'agent/throwaway'), /agent\/throwaway/);
    assert.equal(await out(repo, 'worktree', 'list', '--porcelain').then((s) => s.split('\n').filter((l) => l.startsWith('worktree ')).length), 1);
    const notRepo = tmp('hf-norepo-');
    await assert.rejects(createWorktree(notRepo), /not inside a git repository/);
    const empty = tmp('hf-empty-');
    await git(empty, ['init', '-q']);
    await assert.rejects(createWorktree(empty), /does the repository have any commits/);
  });

  test('fork commits WIP and isolates; mergeInto merge / squash / rebase', async () => {
    const repo = await makeRepo();
    const parent = await WorktreeEnvironment.create(repo, { branch: 'agent/parent' });
    try {
      await parent.writeFile('wip.txt', 'wip');
      const child = await parent.fork('try');
      try {
        assert.equal(await child.readFile('wip.txt'), 'wip', 'WIP carried into fork via commit');
        assert.equal(await parent.isDirty(), false);
        assert.match(child.branch, /^agent\/parent-try-/);
        await child.writeFile('child.txt', 'c');
        assert.equal(await parent.exists('child.txt'), false);

        const merged = await child.mergeInto(parent, { strategy: 'merge' });
        assert.equal(merged.ok, true, merged.output);
        assert.equal(await parent.readFile('child.txt'), 'c');
        assert.equal(await out(parent.cwd, 'rev-list', '--count', '--merges', 'HEAD'), '1');
      } finally {
        await child.dispose();
      }

      const squashChild = await parent.fork('squash');
      await squashChild.writeFile('s1.txt', '1');
      await squashChild.snapshot('s1');
      await squashChild.writeFile('s2.txt', '2');
      const before = Number(await out(parent.cwd, 'rev-list', '--count', 'HEAD'));
      const sq = await squashChild.mergeInto(parent, { strategy: 'squash', message: 'squashed work' });
      assert.equal(sq.ok, true, sq.output);
      assert.equal(Number(await out(parent.cwd, 'rev-list', '--count', 'HEAD')), before + 1);
      assert.equal(await out(parent.cwd, 'log', '-1', '--format=%s'), 'squashed work');
      assert.equal(await parent.readFile('s2.txt'), '2');
      await squashChild.dispose();

      const rebaseChild = await parent.fork('rebase');
      await rebaseChild.writeFile('r.txt', 'r');
      await rebaseChild.snapshot('r');
      await parent.writeFile('p.txt', 'p');
      await parent.snapshot('parent moved on');
      const rb = await rebaseChild.mergeInto(parent, { strategy: 'rebase' });
      assert.equal(rb.ok, true, rb.output);
      assert.equal(await out(parent.cwd, 'rev-list', '--count', '--merges', 'HEAD'), '1', 'rebase fast-forwards without a new merge commit');
      assert.equal(await parent.readFile('r.txt'), 'r');
      assert.equal(rb.sha, await out(rebaseChild.cwd, 'rev-parse', 'HEAD'));
      await rebaseChild.dispose();
    } finally {
      await parent.dispose();
    }
  });

  test('mergeInto reports conflicts and aborts cleanly (merge and rebase); merges into the main checkout', async () => {
    const repo = await makeRepo();
    const a = await WorktreeEnvironment.create(repo, { branch: 'agent/a' });
    const b = await WorktreeEnvironment.create(repo, { branch: 'agent/b' });
    try {
      await a.writeFile('file.txt', 'line1\nA\nline3\n');
      await a.snapshot('a');
      await b.writeFile('file.txt', 'line1\nB\nline3\n');
      const bHeadBefore = await b.snapshot('b');

      const m = await b.mergeInto(a, { strategy: 'merge' });
      assert.equal(m.ok, false);
      assert.deepEqual(m.conflicts, ['file.txt']);
      assert.equal(m.aborted, true);
      assert.equal(await a.isDirty(), false, 'target left clean after abort');
      assert.equal(await a.readFile('file.txt'), 'line1\nA\nline3\n');

      const r = await b.mergeInto(a, { strategy: 'rebase' });
      assert.equal(r.ok, false);
      assert.deepEqual(r.conflicts, ['file.txt']);
      assert.equal(await b.head(), bHeadBefore, 'source restored after rebase abort');
      assert.equal(await b.isDirty(), false);

      const s = await b.mergeInto(a, { strategy: 'squash' });
      assert.equal(s.ok, false);
      assert.deepEqual(s.conflicts, ['file.txt']);
      assert.equal(await a.isDirty(), false);

      const intoMain = await a.mergeInto(repo, { strategy: 'merge' });
      assert.equal(intoMain.ok, true, intoMain.output);
      assert.equal(fs.readFileSync(path.join(repo, 'file.txt'), 'utf8'), 'line1\nA\nline3\n');

      fs.writeFileSync(path.join(repo, 'dirty.txt'), 'x');
      const dirty = await b.mergeInto(repo, { strategy: 'merge' });
      assert.equal(dirty.ok, false);
      assert.match(dirty.output, /uncommitted changes/);
    } finally {
      await a.dispose();
      await b.dispose();
    }
  });

  test('inner environment factory (Seatbelt inside a worktree)', { skip: !SeatbeltEnvironment.isAvailable() && 'requires sandbox-exec' }, async () => {
    const repo = await makeRepo();
    const env = await WorktreeEnvironment.create(repo, {
      inner: (info) => new SeatbeltEnvironment({ cwd: info.dir, filesystem: { read: { default: 'allow' }, write: { allow: ['.', info.gitDir, path.join(info.commonDir, 'objects'), path.join(info.commonDir, 'refs'), path.join(info.commonDir, 'logs')] } } }),
    });
    try {
      assert.equal(env.inner.kind, 'seatbelt');
      const r = await env.exec('echo x > sandboxed.txt && git add -A && git -c user.name=t -c user.email=t@t commit -qm sandboxed && git log -1 --format=%s');
      assert.equal(r.stdout.trim(), 'sandboxed', r.stderr);
      const outside = await env.exec(`echo x > ${repo}/escape.txt`);
      assert.notEqual(outside.exitCode, 0);
      assert.equal(fs.existsSync(path.join(repo, 'escape.txt')), false);
    } finally {
      await env.dispose();
    }
  });
});

describe('directory snapshots', () => {
  test('cloneDir uses APFS clones on macOS; snapshotDir/restoreDir round-trip in place', async () => {
    const root = tmp('hf-snap-');
    const dir = path.join(root, 'work');
    fs.mkdirSync(path.join(dir, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'one');
    fs.writeFileSync(path.join(dir, 'nested', 'b.txt'), 'bee');
    fs.symlinkSync('a.txt', path.join(dir, 'link'));
    const method = await cloneDir(dir, path.join(root, 'clone'));
    if (process.platform === 'darwin') assert.equal(method, 'apfs-clone');
    assert.equal(fs.readFileSync(path.join(root, 'clone', 'nested', 'b.txt'), 'utf8'), 'bee');
    await assert.rejects(cloneDir(dir, path.join(root, 'clone')), /already exists/);

    const store = path.join(root, 'store');
    const snap = await snapshotDir(dir, { store, label: 'before edit' });
    assert.ok(snap.startsWith(store));
    const inode = fs.statSync(dir).ino;
    fs.writeFileSync(path.join(dir, 'a.txt'), 'two');
    fs.rmSync(path.join(dir, 'nested'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'new.txt'), 'new');
    await restoreDir(dir, snap);
    assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'one');
    assert.equal(fs.readFileSync(path.join(dir, 'nested', 'b.txt'), 'utf8'), 'bee');
    assert.equal(fs.existsSync(path.join(dir, 'new.txt')), false);
    assert.equal(fs.readlinkSync(path.join(dir, 'link')), 'a.txt');
    assert.equal(fs.statSync(dir).ino, inode, 'directory inode preserved');
    assert.deepEqual(fs.readdirSync(root).filter((n) => n.includes('hforge-restore')), [], 'staging dir cleaned up');
    await assert.rejects(restoreDir(dir, path.join(store, 'missing')), /snapshot not found/);
  });

  test('withSnapshots(LocalEnvironment): snapshot/restore/fork, delegation, cleanup', async () => {
    const ws = tmp('hf-ws-');
    const store = tmp('hf-store-');
    const base = new LocalEnvironment({ cwd: ws });
    const env = withSnapshots(base, { store });
    assert.ok(env instanceof LocalEnvironment, 'proxy keeps the prototype');
    assert.equal(env.cwd, base.cwd);
    await env.writeFile('a.txt', 'one');
    const id = await env.snapshot('s');
    assert.deepEqual(env.listSnapshots(), [id]);
    await env.writeFile('a.txt', 'two');
    const r = await env.exec('cat a.txt');
    assert.equal(r.stdout, 'two');
    await env.restore(id);
    assert.equal(await env.readFile('a.txt'), 'one');
    await assert.rejects(env.restore('nope'), /unknown snapshot nope/);
    assert.match(env.describe(), /filesystem snapshots available/);

    const child = await env.fork('f');
    assert.notEqual(child.cwd, env.cwd);
    assert.equal(child.kind, 'local');
    await child.writeFile('child.txt', 'c');
    assert.equal(await env.exists('child.txt'), false);
    const childDir = child.cwd;
    await child.dispose();
    assert.equal(fs.existsSync(childDir), false, 'fork dir removed on dispose');

    await env.dispose();
    assert.equal(fs.readdirSync(store).filter((n) => n !== 'forks').length, 0, 'snapshots removed on dispose');
  });
});
