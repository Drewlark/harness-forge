import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const byId = (out, id) => out.find((r) => r.id === id);
const strip = ({ _from, ...rest }) => rest;

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'merge.mjs')).href),
  behaviors: {
    core: ({ mergeRecords }) => {
      assert.deepEqual(mergeRecords([{ id: 1, updatedAt: 5, name: 'Ann' }, { id: 1, updatedAt: 9, email: 'a@x.io' }]), [
        { id: 1, updatedAt: 9, name: 'Ann', email: 'a@x.io', _from: { name: 0, email: 1 } },
      ]);
      const out = mergeRecords([{ id: 2, updatedAt: 1, a: 1 }, { id: 1, updatedAt: 3, b: 2 }, { id: 2, updatedAt: 4, c: 3 }]);
      assert.equal(out.length, 2);
      assert.deepEqual(strip(byId(out, 2)), { id: 2, updatedAt: 4, a: 1, c: 3 });
      assert.deepEqual(strip(byId(out, 1)), { id: 1, updatedAt: 3, b: 2 });
      assert.deepEqual(mergeRecords([]), []);
    },
    'newest-wins': ({ mergeRecords }) => {
      const [r] = mergeRecords([{ id: 1, updatedAt: 9, name: 'New' }, { id: 1, updatedAt: 5, name: 'Old' }]);
      assert.equal(r.name, 'New');
      assert.equal(r.updatedAt, 9);
      const [s] = mergeRecords([{ id: 1, updatedAt: 3, v: 'a' }, { id: 1, updatedAt: 7, v: 'b', w: 1 }, { id: 1, updatedAt: 5, v: 'c', w: 2 }]);
      assert.equal(s.v, 'b');
      assert.equal(s.w, 1);
    },
    'tie-later': ({ mergeRecords }) => {
      assert.equal(mergeRecords([{ id: 1, updatedAt: 5, name: 'first' }, { id: 1, updatedAt: 5, name: 'second' }])[0].name, 'second');
      assert.equal(mergeRecords([{ id: 1, updatedAt: 5, v: 'a' }, { id: 1, updatedAt: 8, v: 'b' }, { id: 1, updatedAt: 8, v: 'c' }])[0].v, 'c');
    },
    'null-no-overwrite': ({ mergeRecords }) => {
      const [r] = mergeRecords([{ id: 1, updatedAt: 1, name: 'Ann', city: 'Oslo' }, { id: 1, updatedAt: 2, name: null }, { id: 1, updatedAt: 3, city: undefined }]);
      assert.equal(r.name, 'Ann');
      assert.equal(r.city, 'Oslo');
      const [s] = mergeRecords([{ id: 1, updatedAt: 1, nick: null }, { id: 1, updatedAt: 2, nick: undefined, name: 'Bo' }]);
      assert.equal(s.nick, null);
      assert.equal('nick' in s, true);
      assert.equal('nick' in s._from, false);
    },
    'array-union': ({ mergeRecords }) => {
      const input = [{ id: 1, updatedAt: 9, tags: ['a', 'b'] }, { id: 1, updatedAt: 1, tags: ['c', 'a'] }];
      assert.deepEqual(mergeRecords(input)[0].tags, ['a', 'b', 'c']);
      assert.deepEqual(input[0].tags, ['a', 'b']);
      assert.deepEqual(mergeRecords([{ id: 1, updatedAt: 1, tags: ['x', 'y'] }, { id: 1, updatedAt: 9, tags: ['y', 'z', 'z'] }])[0].tags, ['x', 'y', 'z']);
      assert.deepEqual(mergeRecords([{ id: 1, updatedAt: 1, n: [1, 2] }, { id: 1, updatedAt: 2, n: ['1', 2, 3] }])[0].n, [1, 2, '1', 3]);
    },
    provenance: ({ mergeRecords }) => {
      const out = mergeRecords([
        { id: 'a', updatedAt: 1, name: 'x', tags: ['t'] },
        { id: 'b', updatedAt: 1, name: 'q' },
        { id: 'a', updatedAt: 5, name: 'y' },
        { id: 'a', updatedAt: 2, city: 'Oslo', tags: ['u'] },
      ]);
      assert.deepEqual(byId(out, 'a')._from, { name: 2, city: 3, tags: [0, 3] });
      assert.deepEqual(byId(out, 'b')._from, { name: 1 });
      const more = mergeRecords([{ id: 7, updatedAt: 1, x: 1 }, { id: 8, updatedAt: 1, x: 2 }, { id: 8, updatedAt: 2, x: 3, y: 4 }]);
      assert.deepEqual(byId(more, 8)._from, { x: 2, y: 2 });
    },
    'skip-missing-id': ({ mergeRecords }) => {
      const out = mergeRecords([{ id: null, updatedAt: 1, name: 'n' }, { updatedAt: 2, name: 'u' }, { id: undefined, updatedAt: 3 }, { id: 1, updatedAt: 4, name: 'one' }, { id: 0, updatedAt: 5, name: 'zero' }]);
      assert.deepEqual(out.map((r) => r.id), [0, 1]);
      assert.equal(byId(out, 1).name, 'one');
      const strs = mergeRecords([{ id: '', updatedAt: 1, v: 1 }, { id: null, updatedAt: 1, v: 2 }]);
      assert.deepEqual(strs.map((r) => r.id), ['']);
    },
    'sort-by-id': ({ mergeRecords }) => {
      const ids = (out) => out.map((r) => r.id);
      assert.deepEqual(ids(mergeRecords([{ id: 10, updatedAt: 1 }, { id: 2, updatedAt: 1 }, { id: 1, updatedAt: 1 }, { id: 2, updatedAt: 2 }])), [1, 2, 10]);
      assert.deepEqual(ids(mergeRecords([{ id: 'b', updatedAt: 1 }, { id: 'a', updatedAt: 1 }, { id: 'C', updatedAt: 1 }])), ['C', 'a', 'b']);
    },
  },
});
