import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const B = '\\'; // one backslash character
const throwsSyntax = (decode, code) => assert.throws(() => decode(code), SyntaxError, `decode(${JSON.stringify(code)}) should throw SyntaxError`);

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'rle.mjs')).href),
  behaviors: {
    core: ({ encode, decode }) => {
      assert.equal(encode('aaab'), '3ab');
      assert.equal(encode('abc'), 'abc');
      assert.equal(encode('xxxyyyy'), '3x4y');
      assert.equal(decode('3ab'), 'aaab');
      assert.equal(decode('abc'), 'abc');
      assert.equal(encode(''), '');
    },
    pairs: ({ encode, decode }) => {
      assert.equal(encode('aabbb'), 'aa3b');
      assert.equal(encode('xyyz'), 'xyyz');
      assert.equal(encode('  '), '  ');
      assert.equal(decode('aa3b'), 'aabbb');
    },
    escape: ({ encode }) => {
      assert.equal(encode('a1'), `a${B}1`);
      assert.equal(encode('111'), `3${B}1`);
      assert.equal(encode(B), B + B);
      assert.equal(encode(`a${B}${B}${B}b`), `a3${B}${B}b`);
      assert.equal(encode('2026'), `${B}2${B}0${B}2${B}6`);
    },
    'multi-digit': ({ encode, decode }) => {
      assert.equal(encode('a'.repeat(12)), '12a');
      assert.equal(encode('b'.repeat(100) + 'c'), '100bc');
      assert.equal(decode('12a'), 'a'.repeat(12));
      assert.equal(decode('100x'), 'x'.repeat(100));
      assert.equal(decode('10y3z'), 'y'.repeat(10) + 'zzz');
    },
    'decode-escape': ({ decode }) => {
      assert.equal(decode(`a${B}1b`), 'a1b');
      assert.equal(decode(`3${B}1`), '111');
      assert.equal(decode(`3${B}${B}`), B + B + B);
      assert.equal(decode(`${B}${B}x`), `${B}x`);
      assert.equal(decode(`5${B}0`), '00000');
      assert.equal(decode(`${B}1${B}1`), '11');
    },
    'small-counts': ({ decode }) => {
      assert.equal(decode('1a2b'), 'abb');
      assert.equal(decode('2x'), 'xx');
      assert.equal(decode(`1${B}5`), '5');
    },
    'code-points': ({ encode, decode }) => {
      assert.equal(encode('😀😀😀'), '3😀');
      assert.equal(encode('a😀😀😀😀b'), 'a4😀b');
      assert.equal(encode('😀😁😁😁'), '😀3😁');
      assert.equal(decode('3😀'), '😀😀😀');
      assert.equal(decode('😀3😁'), '😀😁😁😁');
    },
    errors: ({ decode }) => {
      for (const bad of ['3', 'a1', 'ab3', `a${B}`, `3${B}`, `${B}a`, '0a', '03a', `a00${B}1`]) throwsSyntax(decode, bad);
    },
  },
});
