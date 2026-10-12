import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'querystring.mjs')).href),
  behaviors: {
    core: ({ parse, stringify }) => {
      assert.deepEqual(parse('a=1&b=two'), { a: '1', b: 'two' });
      assert.deepEqual(parse('name=bob'), { name: 'bob' });
      assert.equal(stringify({ a: '1', b: 'two' }), 'a=1&b=two');
      assert.equal(stringify({ z: 'last', a: 'first' }), 'z=last&a=first');
    },
    pairs: ({ parse }) => {
      assert.deepEqual(parse('?a=1&&b=2'), { a: '1', b: '2' });
      assert.deepEqual(parse('flag&x=a=b'), { flag: '', x: 'a=b' });
      assert.deepEqual(parse('&c=3&'), { c: '3' });
      assert.deepEqual(parse(''), {});
      assert.deepEqual(parse('?'), {});
      assert.deepEqual(parse('e='), { e: '' });
    },
    repeated: ({ parse }) => {
      assert.deepEqual(parse('a=1&a=2&a=3'), { a: ['1', '2', '3'] });
      assert.deepEqual(parse('a=1&b=x&a=2'), { a: ['1', '2'], b: 'x' });
      assert.deepEqual(parse('t=&t='), { t: ['', ''] });
      assert.deepEqual(parse('a=1&a[]=2'), { a: ['1', '2'] });
    },
    brackets: ({ parse }) => {
      assert.deepEqual(parse('a[]=1'), { a: ['1'] });
      assert.deepEqual(parse('a[]=1&a[]=2'), { a: ['1', '2'] });
      assert.deepEqual(parse('tag%5B%5D=x'), { tag: ['x'] });
    },
    decoding: ({ parse }) => {
      assert.deepEqual(parse('q=a+b%2Bc'), { q: 'a b+c' });
      assert.deepEqual(parse('na%20me=x'), { 'na me': 'x' });
      assert.deepEqual(parse('my+key=%C3%A9t%C3%A9'), { 'my key': 'été' });
      assert.deepEqual(parse('e=%3D%26'), { e: '=&' });
    },
    'bad-percent': ({ parse }) => {
      assert.deepEqual(parse('x=100%&y=%zz+1'), { x: '100%', y: '%zz 1' });
      assert.deepEqual(parse('%E0%A4%A=v&ok=%41'), { '%E0%A4%A': 'v', ok: 'A' });
    },
    'stringify-values': ({ stringify }) => {
      assert.equal(stringify({ n: 5, ok: true }), 'n=5&ok=true');
      assert.equal(stringify({ a: ['1', '2'], b: 'x' }), 'a=1&a=2&b=x');
      assert.equal(stringify({ a: null, b: undefined, c: [], d: 'y' }), 'd=y');
      assert.equal(stringify({ z: 0, f: false }), 'z=0&f=false');
    },
    'stringify-encoding': ({ stringify }) => {
      assert.equal(stringify({ 'a b': 'x&y=z' }), 'a+b=x%26y%3Dz');
      assert.equal(stringify({ p: '1+1' }), 'p=1%2B1');
      assert.equal(stringify({ q: 'été ok' }), 'q=%C3%A9t%C3%A9+ok');
    },
  },
});
