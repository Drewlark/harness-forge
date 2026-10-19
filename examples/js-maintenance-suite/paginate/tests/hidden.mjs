import assert from 'node:assert/strict';
const { paginate } = await import(process.env.WORKSPACE + '/paginate.mjs');
const five = [1, 2, 3, 4, 5];
assert.deepEqual(paginate(five, 1, 2), { items: [1, 2], page: 1, totalPages: 3 });
assert.deepEqual(paginate(five, 2, 2), { items: [3, 4], page: 2, totalPages: 3 });
assert.deepEqual(paginate(five, 3, 2), { items: [5], page: 3, totalPages: 3 });
assert.deepEqual(paginate(five, 4, 2), { items: [], page: 4, totalPages: 3 });
assert.deepEqual(paginate([1, 2, 3, 4], 2, 2), { items: [3, 4], page: 2, totalPages: 2 });
assert.deepEqual(paginate([], 1, 10), { items: [], page: 1, totalPages: 0 });
assert.deepEqual(paginate(five, 1, 10), { items: five, page: 1, totalPages: 1 });
for (const [p, s] of [[0, 2], [-1, 2], [1.5, 2], [1, 0], [1, -3], [1, 2.5], [NaN, 2], [1, NaN]]) {
  assert.throws(() => paginate(five, p, s), RangeError, `page=${p} size=${s}`);
}
console.log('hidden ok');
