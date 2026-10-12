import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 5, breakLength: Infinity });
let total = 0;
let failed = 0;

function check(name, fn) {
  total++;
  try {
    fn();
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n  ${String(err && err.message).split('\n')[0]}`);
  }
}

function eq(name, thunk, expected) {
  check(name, () => {
    let actual;
    try {
      actual = thunk();
    } catch (e) {
      throw new Error(`expected ${fmt(expected)}, but threw ${e && e.name}: ${e && e.message}`);
    }
    assert.deepStrictEqual(actual, expected, `expected ${fmt(expected)}, got ${fmt(actual)}`);
  });
}

function throws(name, thunk, ErrorType) {
  check(`${name} throws ${ErrorType.name}`, () => {
    let actual;
    try {
      actual = thunk();
    } catch (e) {
      assert.ok(e instanceof ErrorType, `expected ${ErrorType.name}, but threw ${e && e.name}: ${e && e.message}`);
      return;
    }
    assert.fail(`expected ${ErrorType.name} to be thrown, got ${fmt(actual)}`);
  });
}

function deepFreeze(v) {
  if (v && typeof v === 'object') {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze(v[k]);
  }
  return v;
}

let get, set;
try {
  ({ get, set } = await import('./pointer.mjs'));
} catch (err) {
  console.log(`FAIL import pointer.mjs: ${err && err.message}`);
  console.log('0/1 passed');
  process.exit(1);
}

const rfc = deepFreeze({
  foo: ['bar', 'baz'],
  '': 0,
  'a/b': 1,
  'c%d': 2,
  'e^f': 3,
  'g|h': 4,
  'i\\j': 5,
  'k"l': 6,
  ' ': 7,
  'm~n': 8,
});

// get
eq('get(rfc, "")', () => get(rfc, ''), rfc);
eq('get(rfc, "/foo")', () => get(rfc, '/foo'), ['bar', 'baz']);
eq('get(rfc, "/foo/0")', () => get(rfc, '/foo/0'), 'bar');
eq('get(rfc, "/")', () => get(rfc, '/'), 0);
eq('get(rfc, "/a~1b")', () => get(rfc, '/a~1b'), 1);
eq('get(rfc, "/c%d")', () => get(rfc, '/c%d'), 2);
eq('get(rfc, "/i\\\\j")', () => get(rfc, '/i\\j'), 5);
eq('get(rfc, "/ ")', () => get(rfc, '/ '), 7);
eq('get(rfc, "/m~0n")', () => get(rfc, '/m~0n'), 8);
eq('get({"0": "zero"}, "/0")', () => get({ 0: 'zero' }, '/0'), 'zero');
eq('get({a: {b: [10, {c: null}]}}, "/a/b/1/c")', () => get({ a: { b: [10, { c: null }] } }, '/a/b/1/c'), null);
throws('get(rfc, "foo")', () => get(rfc, 'foo'), SyntaxError);
throws('get(rfc, "/m~2n")', () => get(rfc, '/m~2n'), SyntaxError);
throws('get(rfc, "/foo/2")', () => get(rfc, '/foo/2'), RangeError);
throws('get(rfc, "/foo/01")', () => get(rfc, '/foo/01'), RangeError);
throws('get(rfc, "/foo/-")', () => get(rfc, '/foo/-'), RangeError);
throws('get(rfc, "/nope")', () => get(rfc, '/nope'), ReferenceError);
throws('get(rfc, "/foo/0/x")', () => get(rfc, '/foo/0/x'), ReferenceError);
throws('get({a: null}, "/a/b")', () => get({ a: null }, '/a/b'), ReferenceError);
throws('get({}, "/toString")', () => get({}, '/toString'), ReferenceError);

// set
eq('set({a: 1}, "/b", 2)', () => set(deepFreeze({ a: 1 }), '/b', 2), { a: 1, b: 2 });
eq('set({a: 1}, "/a", [3])', () => set(deepFreeze({ a: 1 }), '/a', [3]), { a: [3] });
eq('set(rfc, "/foo/-", "qux").foo', () => set(rfc, '/foo/-', 'qux').foo, ['bar', 'baz', 'qux']);
eq('set(rfc, "/foo/2", "qux").foo', () => set(rfc, '/foo/2', 'qux').foo, ['bar', 'baz', 'qux']);
eq('set(rfc, "/foo/0", "BAR").foo', () => set(rfc, '/foo/0', 'BAR').foo, ['BAR', 'baz']);
eq('set({x: 1}, "", 5)', () => set({ x: 1 }, '', 5), 5);
eq('set({}, "/x~1y", 1)', () => set({}, '/x~1y', 1), { 'x/y': 1 });
eq('set({}, "/", "empty key")', () => set({}, '/', 'empty key'), { '': 'empty key' });
throws('set(rfc, "/foo/3", "x")', () => set(rfc, '/foo/3', 'x'), RangeError);
throws('set(rfc, "/foo/-/x", 1)', () => set(rfc, '/foo/-/x', 1), RangeError);
throws('set({a: {}}, "/a/b/c", 1)', () => set({ a: {} }, '/a/b/c', 1), ReferenceError);
throws('set({}, "x", 1)', () => set({}, 'x', 1), SyntaxError);

check('set does not mutate and keeps other keys', () => {
  const doc = deepFreeze({ user: { name: 'ann', tags: ['a'] }, n: 1 });
  const out = set(doc, '/user/tags/-', 'b');
  assert.deepStrictEqual(out, { user: { name: 'ann', tags: ['a', 'b'] }, n: 1 }, `got ${fmt(out)}`);
  assert.deepStrictEqual(doc, { user: { name: 'ann', tags: ['a'] }, n: 1 }, `input changed: ${fmt(doc)}`);
  assert.ok(Array.isArray(out.user.tags), 'tags should still be an array');
});

console.log(`${total - failed}/${total} passed`);
if (failed > 0) process.exit(1);
console.log('ok');
