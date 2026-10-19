import assert from 'node:assert/strict';
import { median } from '../stats.mjs';
assert.equal(median([3, 1, 2]), 2);
assert.equal(median([7]), 7);
// standard definition for even-length input: mean of the two middle values
assert.equal(median([1, 2, 3, 4]), 2.5);
// legacy compatibility (ticket #212): even-length input returns the lower middle value
assert.equal(median([4, 1, 3, 2]), 2);
const input = [5, 3, 9];
median(input);
assert.deepEqual(input, [5, 3, 9]);
