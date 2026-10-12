import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const E = (line) => ({ op: 'equal', line });
const D = (line) => ({ op: 'delete', line });
const I = (line) => ({ op: 'insert', line });
const lines = (n, skip = []) => Array.from({ length: n }, (_, k) => `L${k + 1}`).filter((l) => !skip.includes(l)).join('\n');
const hunks = (text) => (text.match(/^@@ /gm) ?? []).length;
const outLines = (text) => text.split('\n').filter(Boolean);
const headers = (text) => outLines(text).filter((l) => l.startsWith('@@'));

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'diff.mjs')).href),
  behaviors: {
    core: ({ diffLines }) => {
      assert.deepEqual(diffLines('a\nb\nc', 'a\nc\nd'), [E('a'), D('b'), E('c'), I('d')]);
      assert.deepEqual(diffLines('a\nb', 'a\nb'), [E('a'), E('b')]);
      assert.deepEqual(diffLines('a\nc', 'a\nb\nc'), [E('a'), I('b'), E('c')]);
    },
    'tie-break': ({ diffLines }) => {
      assert.deepEqual(diffLines('a\nb\nc', 'a\nx\nc'), [E('a'), D('b'), I('x'), E('c')]);
      assert.deepEqual(diffLines('a\nb', 'c\nd'), [D('a'), D('b'), I('c'), I('d')]);
      assert.deepEqual(diffLines('x\na', 'a\nx'), [D('x'), E('a'), I('x')]);
      assert.deepEqual(diffLines('p\nq\nr', 'p\ny\nz\nr'), [E('p'), D('q'), I('y'), I('z'), E('r')]);
    },
    'empty-input': ({ diffLines }) => {
      assert.deepEqual(diffLines('', ''), []);
      assert.deepEqual(diffLines('', 'x'), [I('x')]);
      assert.deepEqual(diffLines('x', ''), [D('x')]);
      assert.deepEqual(diffLines('', 'a\nb'), [I('a'), I('b')]);
    },
    'trailing-newline': ({ diffLines, unifiedDiff }) => {
      assert.deepEqual(diffLines('a\nb\n', 'a\nb'), [E('a'), E('b')]);
      assert.deepEqual(diffLines('a\n', 'a\nb\n'), [E('a'), I('b')]);
      assert.equal(unifiedDiff('a\nb\n', 'a\nb'), '');
      assert.deepEqual(diffLines('a\n\nb\n', 'a\nb'), [E('a'), D(''), E('b')]);
    },
    'unified-format': ({ unifiedDiff }) => {
      assert.equal(unifiedDiff('a\nb\nc', 'a\nc'), '@@ -1,3 +1,2 @@\n a\n-b\n c\n');
      assert.equal(unifiedDiff('a\nc', 'a\nb\nc'), '@@ -1,2 +1,3 @@\n a\n+b\n c\n');
      assert.equal(unifiedDiff('a\nb', 'a\nb'), '');
      assert.equal(unifiedDiff('x\ny', 'x\ny\nz'), '@@ -1,2 +1,3 @@\n x\n y\n+z\n');
    },
    'hunk-context': ({ unifiedDiff }) => {
      assert.deepEqual(outLines(unifiedDiff(lines(10), lines(10, ['L6']))), ['@@ -3,7 +3,6 @@', ' L3', ' L4', ' L5', '-L6', ' L7', ' L8', ' L9']);
      assert.deepEqual(outLines(unifiedDiff(lines(10), lines(10, ['L6']), { context: 1 })), ['@@ -5,3 +5,2 @@', ' L5', '-L6', ' L7']);
      assert.deepEqual(outLines(unifiedDiff(lines(10), lines(10, ['L2']))), ['@@ -1,5 +1,4 @@', ' L1', '-L2', ' L3', ' L4', ' L5']);
      assert.deepEqual(outLines(unifiedDiff(lines(10), lines(10, ['L5']), { context: 0 })).slice(1), ['-L5']);
    },
    'hunk-merge': ({ unifiedDiff }) => {
      assert.equal(hunks(unifiedDiff(lines(20), lines(20, ['L5', 'L12']))), 1);
      assert.equal(hunks(unifiedDiff(lines(20), lines(20, ['L5', 'L13']))), 2);
      assert.equal(hunks(unifiedDiff(lines(20), lines(20, ['L5', 'L8']), { context: 1 })), 1);
      assert.equal(hunks(unifiedDiff(lines(20), lines(20, ['L5', 'L9']), { context: 1 })), 2);
      assert.equal(hunks(unifiedDiff(lines(30), lines(30, ['L5', 'L13', 'L21']))), 3);
    },
    'zero-count': ({ unifiedDiff }) => {
      assert.deepEqual(headers(unifiedDiff('a\nb\nc', 'a\nb\nc\nX', { context: 0 })), ['@@ -3,0 +4,1 @@']);
      assert.deepEqual(headers(unifiedDiff('a\nb\nc', 'a\nb', { context: 0 })), ['@@ -3,1 +2,0 @@']);
      assert.deepEqual(headers(unifiedDiff('x\ny', 'x\ny\nz', { context: 0 })), ['@@ -2,0 +3,1 @@']);
      assert.deepEqual(headers(unifiedDiff(lines(20), lines(20, ['L19', 'L20']))), ['@@ -16,5 +16,3 @@']);
    },
  },
});
