import assert from 'node:assert/strict';
import { changelog, latestStable } from '../src/changelog.mjs';
import { compareVersions, isPrerelease, latest, parseVersion, sortVersions } from '../src/versions.mjs';

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message.split('\n').join('\n     ')}`);
  }
}

test('parseVersion', () => {
  assert.deepEqual(parseVersion('v1.2.3-rc.1+exp.sha'), { major: 1, minor: 2, patch: 3, prerelease: ['rc', '1'], build: 'exp.sha' });
  assert.throws(() => parseVersion('1.2'));
  assert.throws(() => parseVersion('01.2.3'));
});

test('release order', () => {
  assert.deepEqual(sortVersions(['1.10.0', '1.2.0', 'v1.9.3', '0.9.0']), ['0.9.0', '1.2.0', 'v1.9.3', '1.10.0']);
  assert.ok(compareVersions('2.0.0', '1.99.99') > 0);
  assert.equal(latest(['1.0.0', '1.4.0', '1.3.9']), '1.4.0');
});

test('pre-releases come before the release', () => {
  assert.ok(compareVersions('2.0.0-rc.1', '2.0.0') < 0);
  assert.deepEqual(sortVersions(['2.0.0', '2.0.0-beta.2', '2.0.0-alpha', '1.9.0']), ['1.9.0', '2.0.0-alpha', '2.0.0-beta.2', '2.0.0']);
});

test('changelog', () => {
  const text = changelog([
    { version: '1.0.0', notes: ['First release'] },
    { version: '1.1.0-beta.1', notes: ['Try the new parser'] },
  ]);
  assert.equal(text, '## 1.1.0-beta.1 (pre-release)\n- Try the new parser\n\n## 1.0.0\n- First release\n');
  assert.ok(isPrerelease('1.1.0-beta.1'));
  assert.equal(latestStable(['1.0.0', '1.1.0-beta.1']), '1.0.0');
});

if (failed) {
  console.log(`\n${failed} failing`);
  process.exit(1);
}
console.log('\nall passing');
