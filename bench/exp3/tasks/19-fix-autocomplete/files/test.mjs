import assert from 'node:assert/strict';
import { Autocomplete } from './autocomplete.mjs';

const ac = new Autocomplete();
ac.insert('cat', 5);
ac.insert('car', 9);
ac.insert('dog', 7);
ac.insert('cart', 4);
ac.insert('New York', 6);
assert.deepEqual(ac.suggest('ca'), ['car', 'cat', 'cart']);

assert.deepEqual(ac.suggest('NEW'), ['New York']);
assert.deepEqual(ac.suggest('new y'), ['New York']);

assert.deepEqual(ac.suggest(''), ['car', 'dog', 'New York', 'cat', 'cart']);

assert.equal(ac.size, 5);
ac.insert('Dog', 2);
assert.equal(ac.size, 5);

assert.equal(ac.delete('CAR'), true);
assert.equal(ac.delete('car'), false);
assert.equal(ac.size, 4);
assert.deepEqual(ac.suggest('c'), ['cat', 'cart']);
assert.equal(ac.delete('cart'), true);
assert.deepEqual(ac.suggest('c'), ['cat']);

console.log('ok');
