import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const throwsAtLine = (parseIni, text, n) =>
  assert.throws(() => parseIni(text), (err) => err instanceof SyntaxError && new RegExp(`line ${n}(?!\\d)`).test(err.message), `parseIni(${JSON.stringify(text)}) should throw SyntaxError mentioning line ${n}`);

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'ini.mjs')).href),
  behaviors: {
    core: ({ parseIni }) => {
      assert.deepEqual(parseIni('[db]\nhost = localhost\nuser = admin'), { db: { host: 'localhost', user: 'admin' } });
      assert.deepEqual(parseIni('[web]\nurl = a=b\n  path=/usr/local  '), { web: { url: 'a=b', path: '/usr/local' } });
      assert.deepEqual(parseIni('[a]\r\nk = v\r\n[b]\r\nk = w'), { a: { k: 'v' }, b: { k: 'w' } });
    },
    'top-level': ({ parseIni }) => {
      assert.deepEqual(parseIni('name = app\n[db]\nhost = h'), { name: 'app', db: { host: 'h' } });
      assert.deepEqual(parseIni('a = x\nb = y'), { a: 'x', b: 'y' });
    },
    comments: ({ parseIni }) => {
      assert.deepEqual(parseIni('; c\n# c\n\n[s]\n  ; indented\n\t\nk = v ; note'), { s: { k: 'v' } });
      assert.deepEqual(parseIni('[s]\nj = x;y\nh = x#y'), { s: { j: 'x;y', h: 'x#y' } });
      assert.deepEqual(parseIni('[s]\nm = a b # tail\nt = c\t; tab'), { s: { m: 'a b', t: 'c' } });
    },
    quoted: ({ parseIni }) => {
      assert.deepEqual(parseIni('[s]\nv = " 42 ; x"'), { s: { v: ' 42 ; x' } });
      assert.deepEqual(parseIni('[s]\nv = "say \\"hi\\" \\\\ done"'), { s: { v: 'say "hi" \\ done' } });
      assert.deepEqual(parseIni('[s]\nb = "true"\nn = "7"\ne = ""'), { s: { b: 'true', n: '7', e: '' } });
      assert.deepEqual(parseIni('[s]\nh = "a # b" ; c'), { s: { h: 'a # b' } });
    },
    coercion: ({ parseIni }) => {
      assert.deepEqual(parseIni('[s]\nt = true\nf = false\ni = 42\nn = -3.5\nz = 0'), { s: { t: true, f: false, i: 42, n: -3.5, z: 0 } });
      assert.deepEqual(parseIni('[s]\na = 1e3\nb = 0x10\nc = .5\nd = TRUE\ne =\nf = 1.\ng = 12abc'), { s: { a: '1e3', b: '0x10', c: '.5', d: 'TRUE', e: '', f: '1.', g: '12abc' } });
    },
    duplicates: ({ parseIni }) => {
      assert.deepEqual(parseIni('[s]\na = x\na = y'), { s: { a: 'y' } });
      assert.deepEqual(parseIni('[s]\na = x\n[t]\nb = y\n[s]\nc = z\na = w'), { s: { a: 'w', c: 'z' }, t: { b: 'y' } });
    },
    'nested-sections': ({ parseIni }) => {
      assert.deepEqual(parseIni('[a]\nx = p\n[a.b]\ny = q'), { a: { x: 'p', b: { y: 'q' } } });
      assert.deepEqual(parseIni('[a.b.c]\nk = v'), { a: { b: { c: { k: 'v' } } } });
      assert.deepEqual(parseIni('[a.b]\ny = v\n[a]\nx = w'), { a: { b: { y: 'v' }, x: 'w' } });
    },
    malformed: ({ parseIni }) => {
      throwsAtLine(parseIni, 'oops', 1);
      throwsAtLine(parseIni, '[a]\noops', 2);
      throwsAtLine(parseIni, '[a]\nk = v\n= 5', 3);
      throwsAtLine(parseIni, '; c\n[]', 2);
      throwsAtLine(parseIni, '[a]\r\n\r\nk', 3);
    },
  },
});
