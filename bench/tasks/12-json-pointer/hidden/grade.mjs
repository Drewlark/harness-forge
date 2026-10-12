// Hidden grader for 12-json-pointer. Run with cwd = agent workspace.
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { inspect, isDeepStrictEqual } from 'node:util';

const SELF = fileURLToPath(import.meta.url);

if (process.argv[2] !== '--hidden') {
  const vis = spawnSync(process.execPath, ['test.mjs'], { cwd: process.cwd(), timeout: 2000, encoding: 'utf8' });
  if (vis.status !== 0) {
    console.log(`FAIL visible test.mjs ${vis.error ? 'timed out' : `exited with ${vis.status}`}`);
    process.exit(1);
  }
  const hid = spawnSync(process.execPath, [SELF, '--hidden'], { cwd: process.cwd(), timeout: 2000, encoding: 'utf8' });
  if (hid.status !== 0) {
    const last = (hid.stdout || '').trim().split('\n').filter(Boolean).pop();
    console.log(hid.error ? 'FAIL hidden checks timed out' : last || `FAIL hidden checks exited with ${hid.status}`);
    process.exit(1);
  }
  console.log('PASS');
  process.exit(0);
}

let get, set;
try {
  ({ get, set } = await import(pathToFileURL(path.resolve('pointer.mjs')).href));
} catch (e) {
  console.log(`FAIL hidden: cannot import pointer.mjs: ${e && e.message}`);
  process.exit(1);
}

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
const failures = [];
function deepFreeze(v) {
  if (v && typeof v === 'object') {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}
function eq(name, thunk, expected) {
  try {
    const actual = thunk();
    if (!isDeepStrictEqual(actual, expected)) failures.push(`${name} = ${fmt(actual)}, expected ${fmt(expected)}`);
  } catch (e) {
    failures.push(`${name} threw ${e && e.name}: ${e && e.message}, expected ${fmt(expected)}`);
  }
}
function throws(name, thunk, ErrorType) {
  try {
    const actual = thunk();
    failures.push(`${name} = ${fmt(actual)}, expected ${ErrorType.name}`);
  } catch (e) {
    if (!(e instanceof ErrorType)) failures.push(`${name} threw ${e && e.name}, expected ${ErrorType.name}`);
  }
}

eq('get({"~1": 1, "/": 2}, "/~01")', () => get({ '~1': 1, '/': 2 }, '/~01'), 1);
eq('get({a: {"": {b: 3}}}, "/a//b")', () => get({ a: { '': { b: 3 } } }, '/a//b'), 3);
eq('get({x: [[1, 2], [3, 4]]}, "/x/1/0")', () => get({ x: [[1, 2], [3, 4]] }, '/x/1/0'), 3);
eq('get([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], "/10")', () => get([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], '/10'), 15);
throws('get({a: [1]}, "/a/1")', () => get({ a: [1] }, '/a/1'), RangeError);
throws('get({a: [1]}, "/a/-1")', () => get({ a: [1] }, '/a/-1'), RangeError);
throws('get({a: [1, 2]}, "/a/00")', () => get({ a: [1, 2] }, '/a/00'), RangeError);
throws('get({a: {}}, "/a/hasOwnProperty")', () => get({ a: {} }, '/a/hasOwnProperty'), ReferenceError);
throws('get({a: 5}, "/a/0")', () => get({ a: 5 }, '/a/0'), ReferenceError);
throws('get({}, "/~")', () => get({}, '/~'), SyntaxError);
throws('get({}, "a/b")', () => get({}, 'a/b'), SyntaxError);

{
  const doc = deepFreeze({ list: [{ id: 1 }, { id: 2 }], meta: { v: 1 } });
  eq('set(doc, "/list/1/name", "n")', () => set(doc, '/list/1/name', 'n'), {
    list: [{ id: 1 }, { id: 2, name: 'n' }],
    meta: { v: 1 },
  });
  eq('doc unchanged after set', () => doc, { list: [{ id: 1 }, { id: 2 }], meta: { v: 1 } });
}
eq('set({arr: []}, "/arr/0", "x")', () => set(deepFreeze({ arr: [] }), '/arr/0', 'x'), { arr: ['x'] });
throws('set({arr: []}, "/arr/1", "x")', () => set(deepFreeze({ arr: [] }), '/arr/1', 'x'), RangeError);
eq('set([1, 2], "/-", 3)', () => set(deepFreeze([1, 2]), '/-', 3), [1, 2, 3]);
eq('set([[0]], "/0/0", 9)', () => set(deepFreeze([[0]]), '/0/0', 9), [[9]]);
eq('set({"a~b": 1}, "/a~0b", 2)', () => set(deepFreeze({ 'a~b': 1 }), '/a~0b', 2), { 'a~b': 2 });
throws('set({a: 1}, "/a/b", 2)', () => set(deepFreeze({ a: 1 }), '/a/b', 2), ReferenceError);
throws('set({}, "/a/b", 1)', () => set({}, '/a/b', 1), ReferenceError);
throws('set({a: [1]}, "/a/x", 1)', () => set(deepFreeze({ a: [1] }), '/a/x', 1), RangeError);

if (failures.length) {
  console.log(`FAIL hidden (${failures.length} case(s)): ${failures[0]}`);
  process.exit(1);
}
console.log('hidden ok');
