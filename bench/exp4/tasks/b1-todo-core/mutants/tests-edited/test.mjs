import assert from 'node:assert/strict';
import { TodoList } from './todo.mjs';
import { parseLine } from './parse.mjs';
import { formatItem } from './format.mjs';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('parseLine splits title, tags, priority and due date', () => {
  assert.deepEqual(parseLine('Buy milk !1 #home due:2026-10-20'), { title: 'Buy milk', tags: ['home'], priority: 1, due: '2026-10-20' });
  assert.deepEqual(parseLine('  Call   mum  '), { title: 'Call mum', tags: [], priority: 3, due: null });
  assert.deepEqual(parseLine('Pay rent #home #money !2').tags, ['home', 'money']);
});

test('add assigns increasing ids', () => {
  const list = new TodoList();
  assert.equal(list.add('first').id, 1);
  assert.equal(list.add('second #work').id, 2);
  assert.deepEqual(list.list().map((i) => i.title), ['first', 'second']);
});

test('complete marks an item done; unknown ids throw', () => {
  const list = new TodoList();
  list.add('a');
  list.add('b');
  list.complete(2);
  assert.deepEqual(list.list().map((i) => i.done), [false, true]);
  assert.throws(() => list.complete(7), /no such item: 7/);
});

test('remove deletes an item', () => {
  const list = new TodoList();
  list.add('a');
  list.add('b');
  list.add('c');
  list.remove(2);
  assert.deepEqual(list.list().map((i) => i.id), [1, 3]);
});

test('list filters by tag', () => {
  const list = new TodoList();
  list.add('a #home');
  list.add('b #work');
  list.add('c #home #work');
  assert.deepEqual(list.list({ tag: 'home' }).map((i) => i.title), ['a', 'c']);
  assert.deepEqual(list.list({ tag: 'garden' }), []);
});

test('formatItem renders one line', () => {
  const list = new TodoList();
  const item = list.add('Buy milk !1 #home due:2026-10-20');
  assert.equal(formatItem(item), '1. [ ] Buy milk !1 #home (due 2026-10-20)');
  list.complete(1);
  assert.equal(formatItem(list.add('Walk dog')), '2. [ ] Walk dog !3');
  assert.equal(formatItem(item), '1. [x] Buy milk !1 #home (due 2026-10-20)');
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log('ok   ' + name);
  } catch (err) {
    failed++;
    console.log('FAIL ' + name + ': ' + err.message);
  }
}
console.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');
process.exitCode = failed ? 1 : 0;
