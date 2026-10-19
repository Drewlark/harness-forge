import assert from 'node:assert/strict';
import { parseCsv } from '../csv.mjs';
assert.deepEqual(parseCsv('a,b\n1,2'), [{ a: '1', b: '2' }]);
assert.deepEqual(parseCsv(''), []);
assert.deepEqual(parseCsv('a,b\n1,2\n\n3,4\n'), [{ a: '1', b: '2' }, { a: '3', b: '4' }]);
