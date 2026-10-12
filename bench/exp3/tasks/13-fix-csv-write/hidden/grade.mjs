import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'csv.mjs')).href),
  behaviors: {
    core: ({ toCSV }) => {
      assert.equal(toCSV([{ a: 1, b: 'x' }, { a: 2, b: 'y' }]), 'a,b\r\n1,x\r\n2,y\r\n');
      assert.equal(toCSV([{ name: 'Ann', age: 31 }]), 'name,age\r\nAnn,31\r\n');
    },
    quoting: ({ toCSV }) => {
      assert.equal(toCSV([{ a: 'x,y', b: 'z' }]), 'a,b\r\n"x,y",z\r\n');
      assert.equal(toCSV([{ a: 'line1\nline2' }]), 'a\r\n"line1\nline2"\r\n');
      assert.equal(toCSV([{ a: 'cr\rhere' }]), 'a\r\n"cr\rhere"\r\n');
      assert.equal(toCSV([{ 'last, first': 'Doe' }]), '"last, first"\r\nDoe\r\n');
      assert.equal(toCSV([{ a: ' padded ', b: "it's;ok" }]), "a,b\r\n padded ,it's;ok\r\n");
    },
    'quote-doubling': ({ toCSV }) => {
      assert.equal(toCSV([{ a: 'say "hi"' }]), 'a\r\n"say ""hi"""\r\n');
      assert.equal(toCSV([{ a: '"' }]), 'a\r\n""""\r\n');
      assert.equal(toCSV([{ 'x"y': 1 }]), '"x""y"\r\n1\r\n');
      assert.equal(toCSV([{ a: '""' }]), 'a\r\n""""""\r\n');
    },
    columns: ({ toCSV }) => {
      assert.equal(toCSV([{ a: 1, b: 2, c: 3 }], { columns: ['c', 'a'] }), 'c,a\r\n3,1\r\n');
      assert.equal(toCSV([{ a: 1, b: 2 }, { b: 4, a: 3, z: 9 }]), 'a,b\r\n1,2\r\n3,4\r\n');
      assert.equal(toCSV([{ a: 1, b: 2 }, { b: 5 }]), 'a,b\r\n1,2\r\n,5\r\n');
      assert.equal(toCSV([{ a: 1 }], { columns: ['a', 'missing'] }), 'a,missing\r\n1,\r\n');
    },
    'empty-values': ({ toCSV }) => {
      assert.equal(toCSV([{ a: null, b: undefined, c: 'x' }]), 'a,b,c\r\n,,x\r\n');
      assert.equal(toCSV([{ a: 0, b: false, c: '' }]), 'a,b,c\r\n0,false,\r\n');
      assert.equal(toCSV([{ n: 0 }, { n: null }]), 'n\r\n0\r\n\r\n');
    },
    'line-endings': ({ toCSV }) => {
      assert.equal(toCSV([{ a: 1, b: 'x' }, { a: 2, b: 'y' }], { eol: '\n' }), 'a,b\n1,x\n2,y\n');
      assert.equal(toCSV([{ a: 1 }]), 'a\r\n1\r\n');
      assert.ok(toCSV([{ a: 1 }, { a: 2 }]).endsWith('2\r\n'));
    },
    'no-rows': ({ toCSV }) => {
      assert.equal(toCSV([]), '');
      assert.equal(toCSV([], { eol: '\n' }), '');
      assert.equal(toCSV([], { columns: ['a', 'b'] }), 'a,b\r\n');
    },
    'no-header': ({ toCSV }) => {
      assert.equal(toCSV([{ a: 1 }], { header: false }), '1\r\n');
      assert.equal(toCSV([{ a: 1, b: 2 }, { a: 3, b: 4 }], { header: false }), '1,2\r\n3,4\r\n');
      assert.equal(toCSV([{ a: 1 }], { header: true }), 'a\r\n1\r\n');
    },
  },
});
