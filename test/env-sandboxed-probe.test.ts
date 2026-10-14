import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SeatbeltEnvironment } from '../src/env/seatbelt.ts';
import { canonicalPath } from '../src/env/policy.ts';

// stat()/exists() were the only in-process file operations without a policy check, so a
// read-denied credential store answered size/mtime/existence for paths readFile() refuses.
// These never exec, so they run on any host.
const roots: string[] = [];
const tmp = (p: string) => {
  const d = canonicalPath(fs.mkdtempSync(path.join(os.tmpdir(), p)));
  roots.push(d);
  return d;
};
after(() => {
  for (const d of roots) fs.rmSync(d, { recursive: true, force: true });
});

function makeEnv() {
  const ws = tmp('hf-probe-ws-');
  const home = tmp('hf-probe-home-');
  fs.mkdirSync(path.join(home, '.ssh'));
  fs.writeFileSync(path.join(home, '.ssh', 'id_rsa'), 'KEY\n');
  fs.writeFileSync(path.join(ws, 'notes.md'), 'hello\n');
  const env = new SeatbeltEnvironment({
    cwd: ws,
    home,
    filesystem: { read: { default: 'allow', deny: [`${home}/.ssh`] }, write: { allow: [ws] }, protected: [] },
  });
  return { env, ws, home };
}

test('sandboxed stat()/exists() on a read-denied path are refused like readFile()', async () => {
  const { env, ws, home } = makeEnv();
  const key = path.join(home, '.ssh', 'id_rsa');
  await assert.rejects(env.readFile(key), /denied by sandbox policy/);
  await assert.rejects(env.stat(key), /denied by sandbox policy/);
  await assert.rejects(env.exists(key), /denied by sandbox policy/);
  await assert.rejects(env.exists(path.join(home, '.ssh', 'missing')), /denied by sandbox policy/, 'absent and present answer alike');
  const link = path.join(ws, 'link');
  fs.symlinkSync(key, link);
  await assert.rejects(env.stat(link), /denied by sandbox policy/, 'a workspace symlink to a denied file is no way around it');
  await env.dispose();
});

test('sandboxed stat()/exists() control: readable paths behave as before', async () => {
  const { env, ws } = makeEnv();
  assert.equal(await env.exists(path.join(ws, 'notes.md')), true);
  assert.equal((await env.stat(path.join(ws, 'notes.md')))?.size, 6);
  assert.equal(await env.exists(path.join(ws, 'nope')), false);
  assert.equal(await env.stat(path.join(ws, 'nope')), null);
  await env.dispose();
});
