import assert from 'node:assert/strict';
import { parseDuration, formatDuration } from './duration.mjs';

assert.equal(parseDuration('1h30m'), 5_400_000);
assert.equal(parseDuration('45s'), 45_000);

assert.throws(() => parseDuration('30m1h'), SyntaxError);
assert.throws(() => parseDuration(''), SyntaxError);
assert.throws(() => parseDuration('10'), SyntaxError);

assert.equal(formatDuration(5_400_000), '1h30m');
assert.equal(formatDuration(1_500), '1s500ms');
assert.equal(formatDuration(0), '0s');

console.log('ok');
