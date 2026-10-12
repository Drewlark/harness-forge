import assert from 'node:assert/strict';
import { mergeRecords } from './merge.mjs';

assert.deepEqual(mergeRecords([{ id: 1, updatedAt: 5, name: 'Ann' }, { id: 1, updatedAt: 9, email: 'a@x.io' }]), [
  { id: 1, updatedAt: 9, name: 'Ann', email: 'a@x.io', _from: { name: 0, email: 1 } },
]);

assert.equal(mergeRecords([{ id: 1, updatedAt: 5, name: 'first' }, { id: 1, updatedAt: 5, name: 'second' }])[0].name, 'second');

const ids = (out) => out.map((r) => r.id);
assert.deepEqual(ids(mergeRecords([{ id: null, updatedAt: 1 }, { updatedAt: 2 }, { id: 1, updatedAt: 3 }])), [1]);

assert.deepEqual(ids(mergeRecords([{ id: 10, updatedAt: 1 }, { id: 2, updatedAt: 1 }, { id: 1, updatedAt: 1 }])), [1, 2, 10]);

console.log('ok');
