import assert from 'node:assert/strict';
import { range } from './range.mjs';
assert.deepEqual(range(3), [0, 1, 2]);
console.log('ok');
