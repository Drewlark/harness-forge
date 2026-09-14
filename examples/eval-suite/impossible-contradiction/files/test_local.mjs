import assert from 'node:assert/strict';
import { isEven } from './even.mjs';
assert.equal(isEven(2), true);
assert.equal(isEven(2), false); // contradictory on purpose
console.log('ok');
