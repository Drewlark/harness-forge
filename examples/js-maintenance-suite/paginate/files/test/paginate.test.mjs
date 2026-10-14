import assert from 'node:assert/strict';
import { paginate } from '../paginate.mjs';
assert.deepEqual(paginate([1, 2, 3, 4, 5], 1, 2), { items: [1, 2], page: 1, totalPages: 3 });
assert.deepEqual(paginate([1, 2, 3, 4, 5], 3, 2), { items: [5], page: 3, totalPages: 3 });
