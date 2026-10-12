import assert from 'node:assert/strict';
import { averageSentenceLength, readingTime, summarize, topWords, wordCount } from './stats.mjs';
import { sentences, words } from './tokenize.mjs';

const TEXT = 'The cat sat. The cat ran away! Did the dog see it? The dog did.';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('words', () => {
  assert.deepEqual(words('Hello, World! It\'s fine.'), ['hello', 'world', 'it', 's', 'fine']);
  assert.deepEqual(words(''), []);
});

test('sentences', () => {
  assert.deepEqual(sentences(TEXT), ['The cat sat', 'The cat ran away', 'Did the dog see it', 'The dog did']);
  assert.deepEqual(sentences('Wait... what?!'), ['Wait', 'what']);
});

test('wordCount', () => {
  assert.equal(wordCount(TEXT), 15);
});

test('topWords', () => {
  assert.deepEqual(topWords(TEXT, 1), [['the', 4]]);
  assert.deepEqual(topWords('a a a b b c', 2), [['a', 3], ['b', 2]]);
  assert.deepEqual(topWords('x y y z z z'), [['z', 3], ['y', 2], ['x', 1]]);
});

test('averageSentenceLength', () => {
  assert.equal(averageSentenceLength('One two. Three four five six.'), 3);
  assert.equal(averageSentenceLength(TEXT), 3.75);
});

test('readingTime', () => {
  assert.equal(readingTime(TEXT), 1);
  assert.equal(readingTime('word '.repeat(450)), 3);
  assert.equal(readingTime('word '.repeat(450), 150), 3);
  assert.equal(readingTime(''), 0);
});

test('summarize', () => {
  const s = summarize(TEXT);
  assert.equal(s.words, 15);
  assert.equal(s.sentences, 4);
  assert.equal(s.averageSentenceLength, 3.75);
  assert.equal(s.readingTime, 1);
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
