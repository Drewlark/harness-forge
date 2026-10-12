import assert from 'node:assert/strict';
import { markdownTable } from './table.mjs';

const lines = (...l) => l.join('\n');

assert.equal(markdownTable([{ name: 'Anna', city: 'Rome' }]), lines('| name | city |', '| ---- | ---- |', '| Anna | Rome |'));

assert.equal(
  markdownTable([{ a: 'x', b: 'y', c: 'z' }], { align: { a: 'left', b: 'right', c: 'center' } }),
  lines('| a   |   b |  c  |', '| :-- | --: | :-: |', '| x   |   y |  z  |'),
);
assert.equal(markdownTable([{ c: 'zz' }, { c: 'xxx' }], { align: { c: 'center' } }), lines('|  c  |', '| :-: |', '| zz  |', '| xxx |'));

assert.equal(
  markdownTable([{ a: 'xxx', b: null }, { a: undefined, b: 'yyy' }]),
  lines('| a   | b   |', '| --- | --- |', '| xxx |     |', '|     | yyy |'),
);

assert.equal(markdownTable([]), '');
assert.equal(markdownTable([], { columns: ['a', 'bb'] }), lines('| a   | bb  |', '| --- | --- |'));

console.log('ok');
