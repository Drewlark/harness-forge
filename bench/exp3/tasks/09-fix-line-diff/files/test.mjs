import assert from 'node:assert/strict';
import { diffLines, unifiedDiff } from './diff.mjs';

const E = (line) => ({ op: 'equal', line });
const D = (line) => ({ op: 'delete', line });
const I = (line) => ({ op: 'insert', line });

assert.deepEqual(diffLines('a\nb\nc', 'a\nc\nd'), [E('a'), D('b'), E('c'), I('d')]);
assert.deepEqual(diffLines('a\nb', 'a\nb'), [E('a'), E('b')]);

assert.deepEqual(diffLines('', ''), []);
assert.deepEqual(diffLines('', 'x'), [I('x')]);

assert.deepEqual(diffLines('a\nb\n', 'a\nb'), [E('a'), E('b')]);

assert.equal(unifiedDiff('a\nb\nc', 'a\nc'), '@@ -1,3 +1,2 @@\n a\n-b\n c\n');
assert.equal(unifiedDiff('a\nb', 'a\nb'), '');

console.log('ok');
