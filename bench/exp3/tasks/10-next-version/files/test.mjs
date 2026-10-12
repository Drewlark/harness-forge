import assert from 'node:assert/strict';
import { nextVersion } from './version.mjs';

assert.equal(nextVersion('1.2.3', ['fix: a']), '1.2.4');
assert.equal(nextVersion('1.2.3', ['feat: b']), '1.3.0');

assert.equal(nextVersion('1.2.3', ['feat: b', 'fix: a']), '1.3.0');
assert.equal(nextVersion('1.2.3', ['perf: faster']), '1.2.4');

assert.equal(nextVersion('1.2.3', ['feat!: drop node 18']), '2.0.0');
assert.equal(nextVersion('1.2.3', ['refactor(api)!: rename']), '2.0.0');

assert.equal(nextVersion('v1.2.3', ['fix: x']), 'v1.2.4');
assert.throws(() => nextVersion('01.2.3', ['fix: x']), TypeError);
assert.throws(() => nextVersion('1.2', ['fix: x']), TypeError);

console.log('ok');
