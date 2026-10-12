// Behavior probe for c4-semver-prerelease, run in a child process with the workspace as cwd.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (p) => import(pathToFileURL(path.join(process.cwd(), p)).href);
const checks = {};
async function check(name, fn) {
  try {
    await fn();
    checks[name] = true;
  } catch (e) {
    checks[name] = String(e?.message ?? e).split('\n').filter(Boolean).slice(0, 4).join(' ').slice(0, 300);
  }
}

let v, cl;
await check('import', async () => {
  v = await load('src/versions.mjs');
  cl = await load('src/changelog.mjs');
});
const sign = (n) => Math.sign(n) || 0;
function ascending(list) {
  for (let i = 0; i < list.length - 1; i++) {
    for (let j = i + 1; j < list.length; j++) {
      assert.equal(sign(v.compareVersions(list[i], list[j])), -1, `${list[i]} < ${list[j]}`);
      assert.equal(sign(v.compareVersions(list[j], list[i])), 1, `${list[j]} > ${list[i]}`);
    }
  }
}

await check('spec-chain', () => {
  const chain = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
  ascending(chain);
  const shuffled = ['1.0.0-beta.11', '1.0.0', '1.0.0-alpha.beta', '1.0.0-rc.1', '1.0.0-alpha', '1.0.0-beta.2', '1.0.0-beta', '1.0.0-alpha.1'];
  assert.deepEqual(v.sortVersions(shuffled), chain);
});

await check('release-over-prerelease', () => {
  ascending(['1.9.9', '2.0.0-0', '2.0.0-rc.1', '2.0.0', '2.0.1-alpha', '2.0.1']);
  assert.equal(v.latest(['2.0.0-rc.1', '2.0.0', '2.0.0-rc.2']), '2.0.0');
  assert.equal(v.latest(['2.0.0-rc.2', '2.0.0-rc.10', '2.0.0-rc.9']), '2.0.0-rc.10');
  assert.equal(v.latest(['3.0.0-alpha', '2.9.9']), '3.0.0-alpha');
});

await check('identifiers', () => {
  ascending(['1.0.0-1', '1.0.0-2', '1.0.0-10', '1.0.0-alpha']);
  ascending(['1.0.0-alpha.1', '1.0.0-alpha.9', '1.0.0-alpha.10', '1.0.0-alpha.a']);
  ascending(['1.0.0-alpha', '1.0.0-alpha.0', '1.0.0-alpha.0.0']);
  ascending(['1.0.0-x.7.z.92', '1.0.0-x.7.z.100', '1.0.0-x.y', '1.0.0-x-y']);
});

await check('ascii-order', () => {
  ascending(['1.0.0-RC.1', '1.0.0-beta']);
  ascending(['1.0.0-Beta', '1.0.0-alpha']);
  ascending(['1.0.0-a-b', '1.0.0-a1', '1.0.0-aa']);
});

await check('ignored-parts', () => {
  assert.equal(sign(v.compareVersions('v1.0.0+build.5', '1.0.0')), 0);
  assert.equal(sign(v.compareVersions('1.0.0-rc.1+a', 'v1.0.0-rc.1+zzz')), 0);
  assert.equal(sign(v.compareVersions('2.0.0-rc.1', '2.0.0-rc.1')), 0);
  ascending(['1.0.0-rc.1+build.9', '1.0.0+build.1']);
});

await check('stable-sort-and-latest', () => {
  const input = ['1.0.0+b', 'v1.0.0', '0.1.0', '1.0.0-rc.1', '1.0.0+a'];
  const copy = [...input];
  assert.deepEqual(v.sortVersions(input), ['0.1.0', '1.0.0-rc.1', '1.0.0+b', 'v1.0.0', '1.0.0+a']);
  assert.deepEqual(input, copy);
  assert.equal(v.latest(['1.0.0+a', '1.0.0-rc.1', 'v1.0.0', '1.0.0+b']), '1.0.0+a');
  assert.equal(v.latest([]), undefined);
});

await check('changelog', () => {
  const text = cl.changelog([
    { version: '2.0.0-beta.2', notes: ['b2'] },
    { version: '2.0.0', notes: ['final'] },
    { version: '2.0.0-beta.11', notes: ['b11'] },
    { version: '1.9.0', notes: ['old'] },
  ]);
  assert.equal(text, '## 2.0.0\n- final\n\n## 2.0.0-beta.11 (pre-release)\n- b11\n\n## 2.0.0-beta.2 (pre-release)\n- b2\n\n## 1.9.0\n- old\n');
  assert.equal(cl.latestStable(['2.0.0-rc.1', '1.9.0', '1.10.0']), '1.10.0');
});

await check('existing-behavior', () => {
  assert.deepEqual(v.parseVersion('v1.2.3-rc.1+exp.sha'), { major: 1, minor: 2, patch: 3, prerelease: ['rc', '1'], build: 'exp.sha' });
  assert.throws(() => v.parseVersion('1.2'));
  assert.throws(() => v.parseVersion('01.2.3'));
  assert.throws(() => v.compareVersions('1.0', '1.0.0'));
  assert.deepEqual(v.sortVersions(['1.10.0', '1.2.0', 'v1.9.3', '0.9.0']), ['0.9.0', '1.2.0', 'v1.9.3', '1.10.0']);
  assert.ok(v.isPrerelease('1.1.0-beta.1'));
  assert.ok(!v.isPrerelease('1.1.0+beta'));
});

console.log(`PROBE ${JSON.stringify({ checks })}`);
