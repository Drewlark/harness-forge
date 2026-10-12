import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const build = (Autocomplete, entries) => {
  const ac = new Autocomplete();
  for (const [w, n] of entries) ac.insert(w, n);
  return ac;
};

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'autocomplete.mjs')).href),
  behaviors: {
    core: ({ Autocomplete }) => {
      const ac = build(Autocomplete, [['cat', 5], ['car', 9], ['dog', 7]]);
      assert.deepEqual(ac.suggest('ca'), ['car', 'cat']);
      assert.deepEqual(ac.suggest('d'), ['dog']);
      assert.deepEqual(ac.suggest('x'), []);
    },
    'tie-break': ({ Autocomplete }) => {
      const ac = build(Autocomplete, [['beta', 3], ['Banana', 3], ['apple', 3], ['bear', 4]]);
      assert.deepEqual(ac.suggest('b'), ['bear', 'Banana', 'beta']);
      assert.deepEqual(ac.suggest('a'), ['apple']);
      const ac2 = build(Autocomplete, [['zeta', 1], ['Zed', 1], ['zap', 1], ['ab', 1], ['Ac', 1]]);
      assert.deepEqual(ac2.suggest('z'), ['zap', 'Zed', 'zeta']);
      assert.deepEqual(ac2.suggest('a'), ['ab', 'Ac']);
    },
    limit: ({ Autocomplete }) => {
      const ac = build(Autocomplete, [['a1', 1], ['a2', 2], ['a3', 3], ['a4', 4], ['a5', 5], ['a6', 6], ['a7', 7]]);
      assert.deepEqual(ac.suggest('a'), ['a7', 'a6', 'a5', 'a4', 'a3']);
      assert.deepEqual(ac.suggest('a', 2), ['a7', 'a6']);
      assert.deepEqual(ac.suggest('a', 0), []);
      assert.equal(ac.suggest('a', 10).length, 7);
    },
    'case-insensitive': ({ Autocomplete }) => {
      const ac = build(Autocomplete, [['New York', 4], ['newark', 2], ['Boston', 3]]);
      assert.deepEqual(ac.suggest('new'), ['New York', 'newark']);
      assert.deepEqual(ac.suggest('NEW'), ['New York', 'newark']);
      assert.deepEqual(ac.suggest('New Y'), ['New York']);
      assert.deepEqual(ac.suggest('bOS'), ['Boston']);
    },
    reinsert: ({ Autocomplete }) => {
      const ac = build(Autocomplete, [['car', 9], ['cat', 5], ['Car', 2]]);
      assert.deepEqual(ac.suggest('c'), ['cat', 'Car']);
      ac.insert('CAT', 1);
      assert.deepEqual(ac.suggest('c'), ['Car', 'CAT']);
      ac.insert('car', 10);
      assert.deepEqual(ac.suggest('ca'), ['car', 'CAT']);
    },
    'exact-match': ({ Autocomplete }) => {
      const ac = build(Autocomplete, [['car', 2], ['cart', 5], ['carbon', 1]]);
      assert.deepEqual(ac.suggest('car'), ['cart', 'car', 'carbon']);
      assert.deepEqual(ac.suggest('cart'), ['cart']);
    },
    'empty-prefix': ({ Autocomplete }) => {
      const ac = build(Autocomplete, [['x', 1], ['yy', 8], ['zebra', 3], ['ant', 5]]);
      assert.deepEqual(ac.suggest(''), ['yy', 'ant', 'zebra', 'x']);
      assert.deepEqual(ac.suggest('', 2), ['yy', 'ant']);
    },
    delete: ({ Autocomplete }) => {
      let ac = build(Autocomplete, [['car', 9], ['cart', 5], ['cat', 1]]);
      assert.equal(ac.delete('CAR'), true);
      assert.deepEqual(ac.suggest('c'), ['cart', 'cat']);
      assert.equal(ac.delete('car'), false);
      assert.equal(ac.delete('ca'), false);
      assert.equal(ac.delete('dog'), false);
      assert.deepEqual(ac.suggest('c'), ['cart', 'cat']);
      ac = build(Autocomplete, [['car', 9], ['cart', 5]]);
      assert.equal(ac.delete('cart'), true);
      assert.deepEqual(ac.suggest('c'), ['car']);
      ac.insert('cart', 3);
      assert.deepEqual(ac.suggest('c'), ['car', 'cart']);
    },
    size: ({ Autocomplete }) => {
      const ac = new Autocomplete();
      assert.equal(ac.size, 0);
      ac.insert('car', 1);
      ac.insert('cart', 1);
      ac.insert('CAR', 4);
      assert.equal(ac.size, 2);
      ac.delete('nope');
      assert.equal(ac.size, 2);
      ac.delete('Car');
      assert.equal(ac.size, 1);
      ac.delete('car');
      assert.equal(ac.size, 1);
    },
  },
});
