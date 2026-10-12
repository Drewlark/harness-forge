import assert from 'node:assert/strict';
import { parse, stringify } from './querystring.mjs';

assert.deepEqual(parse('a=1&b=two'), { a: '1', b: 'two' });
assert.equal(stringify({ a: '1', b: 'two' }), 'a=1&b=two');

assert.deepEqual(parse('?a=1&&b=2'), { a: '1', b: '2' });
assert.deepEqual(parse('flag&x=a=b'), { flag: '', x: 'a=b' });

assert.deepEqual(parse('q=a+b%2Bc'), { q: 'a b+c' });
assert.deepEqual(parse('na%20me=x'), { 'na me': 'x' });

assert.deepEqual(parse('x=100%&y=%zz+1'), { x: '100%', y: '%zz 1' });

console.log('ok');
