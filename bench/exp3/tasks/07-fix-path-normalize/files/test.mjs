import assert from 'node:assert/strict';
import { normalize, join, relative } from './paths.mjs';

assert.equal(normalize('/a/b/../c/./d'), '/a/c/d');
assert.equal(normalize('a/./b'), 'a/b');

assert.equal(normalize('a//b///c'), 'a/b/c');
assert.equal(normalize('//a'), '/a');

assert.equal(normalize('../a/../../b'), '../../b');
assert.equal(normalize('a/../..'), '..');

assert.equal(relative('/a/b/c', '/a/d'), '../../d');
assert.equal(relative('/a/b', '/a/bc'), '../bc');
assert.equal(relative('/a', '/a/b/c'), 'b/c');
assert.equal(relative('/a/b', '/a/b'), '.');
assert.throws(() => relative('/a', 'a'), TypeError);

console.log('ok');
