import assert from 'node:assert/strict';
import { roundCents } from '../src/money.mjs';

for (const [input, want] of [[1.005, 1.01], [4.015, 4.02], [0.285, 0.29], [1.004, 1]]) assert.equal(roundCents(input), want);
console.log('rounding ok');
