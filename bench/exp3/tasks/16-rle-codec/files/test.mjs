import assert from 'node:assert/strict';
import { encode, decode } from './rle.mjs';

const B = '\\'; // one backslash character

assert.equal(encode('aaab'), '3ab');
assert.equal(encode('abc'), 'abc');
assert.equal(decode('3ab'), 'aaab');

assert.equal(encode('a1'), `a${B}1`);
assert.equal(encode('111'), `3${B}1`);
assert.equal(encode(B), B + B);

assert.equal(decode(`a${B}1`), 'a1');
assert.equal(decode(`3${B}1`), '111');
assert.equal(decode(`3${B}${B}`), B + B + B);

assert.equal(encode('😀😀😀'), '3😀');
assert.equal(decode('3😀'), '😀😀😀');

console.log('ok');
