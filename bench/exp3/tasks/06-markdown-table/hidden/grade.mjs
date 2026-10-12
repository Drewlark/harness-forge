import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const lines = (...l) => l.join('\n');

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'table.mjs')).href),
  behaviors: {
    core: ({ markdownTable }) => {
      assert.equal(markdownTable([{ name: 'Anna', city: 'Rome' }]), lines('| name | city |', '| ---- | ---- |', '| Anna | Rome |'));
      assert.equal(
        markdownTable([{ name: 'Anna', city: 'Rome' }, { name: 'Bert', city: 'Oslo' }]),
        lines('| name | city |', '| ---- | ---- |', '| Anna | Rome |', '| Bert | Oslo |'),
      );
      assert.equal(markdownTable([{ abc: 'xyz' }]), lines('| abc |', '| --- |', '| xyz |'));
    },
    'column-order': ({ markdownTable }) => {
      assert.equal(markdownTable([{ a: 'xxx' }, { b: 'yyy', a: 'zzz' }]), lines('| a   | b   |', '| --- | --- |', '| xxx |     |', '| zzz | yyy |'));
      assert.equal(markdownTable([{ b: 'one', a: 'two' }, { c: 'six' }]), lines('| b   | a   | c   |', '| --- | --- | --- |', '| one | two |     |', '|     |     | six |'));
      assert.equal(markdownTable([{ a: '111', b: '222', c: '333' }], { columns: ['c', 'a'] }), lines('| c   | a   |', '| --- | --- |', '| 333 | 111 |'));
    },
    padding: ({ markdownTable }) => {
      assert.equal(markdownTable([{ a: 'x', bb: 'long' }]), lines('| a   | bb   |', '| --- | ---- |', '| x   | long |'));
      assert.equal(markdownTable([{ title: 'x' }, { title: 'yz' }]), lines('| title |', '| ----- |', '| x     |', '| yz    |'));
      assert.equal(markdownTable([{ k: 'ab' }]), lines('| k   |', '| --- |', '| ab  |'));
    },
    alignment: ({ markdownTable }) => {
      assert.equal(
        markdownTable([{ a: 'x', b: 'y', c: 'z' }], { align: { a: 'left', b: 'right', c: 'center' } }),
        lines('| a   |   b |  c  |', '| :-- | --: | :-: |', '| x   |   y |  z  |'),
      );
      assert.equal(
        markdownTable([{ c: 'zz' }, { c: 'four' }], { align: { c: 'center' } }),
        lines('|  c   |', '| :--: |', '|  zz  |', '| four |'),
      );
      assert.equal(markdownTable([{ c: 'zz' }, { c: 'xxx' }], { align: { c: 'center' } }), lines('|  c  |', '| :-: |', '| zz  |', '| xxx |'));
      assert.equal(markdownTable([{ r: 'ab' }, { r: 'abcd' }], { align: { r: 'right' } }), lines('|    r |', '| ---: |', '|   ab |', '| abcd |'));
    },
    numeric: ({ markdownTable }) => {
      assert.equal(
        markdownTable([{ n: 1, s: 'a' }, { n: 250, s: 'b' }]),
        lines('|   n | s   |', '| --: | --- |', '|   1 | a   |', '| 250 | b   |'),
      );
      assert.equal(markdownTable([{ v: 1 }, { v: 'x' }]), lines('| v   |', '| --- |', '| 1   |', '| x   |'));
      assert.equal(markdownTable([{ n: 5 }, {}]), lines('|   n |', '| --: |', '|   5 |', '|     |'));
      assert.equal(markdownTable([{ n: 5 }], { align: { n: 'left' } }), lines('| n   |', '| :-- |', '| 5   |'));
    },
    missing: ({ markdownTable }) => {
      assert.equal(
        markdownTable([{ a: 'xxx', b: null }, { a: undefined, b: 'yyy' }, { b: 'zzz' }]),
        lines('| a   | b   |', '| --- | --- |', '| xxx |     |', '|     | yyy |', '|     | zzz |'),
      );
      assert.equal(markdownTable([{ a: null, b: 'abc' }]), lines('| a   | b   |', '| --- | --- |', '|     | abc |'));
    },
    escape: ({ markdownTable }) => {
      assert.equal(markdownTable([{ 'a|b': 'x|y' }]), lines('| a\\|b |', '| ---- |', '| x\\|y |'));
      assert.equal(markdownTable([{ c: 'a|b|c' }, { c: 'd' }]), lines('| c       |', '| ------- |', '| a\\|b\\|c |', '| d       |'));
    },
    empty: ({ markdownTable }) => {
      assert.equal(markdownTable([]), '');
      assert.equal(markdownTable([], { columns: ['a', 'bb'] }), lines('| a   | bb  |', '| --- | --- |'));
      assert.equal(markdownTable([], { columns: ['abc'], align: { abc: 'right' } }), lines('| abc |', '| --: |'));
    },
  },
});
