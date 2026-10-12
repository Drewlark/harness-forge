import assert from 'node:assert/strict';
import { inspect } from 'node:util';

const fmt = (v) => inspect(v, { depth: 6, breakLength: Infinity });
let passed = 0;
let total = 0;

let parseCSV;
try {
  ({ parseCSV } = await import('./csv.mjs'));
} catch (err) {
  console.log(`FAIL import csv.mjs: ${err && err.message}`);
  console.log('0/1 passed');
  process.exit(1);
}

function check(name, fn) {
  total++;
  try {
    fn();
    passed++;
  } catch (err) {
    console.log(`FAIL ${name}\n  ${err && err.message}`);
  }
}

function eq(name, input, expected) {
  check(name, () => {
    let actual;
    try {
      actual = parseCSV(input);
    } catch (err) {
      throw new Error(`input ${fmt(input)}: expected ${fmt(expected)}, but threw ${err && err.name}: ${err && err.message}`);
    }
    try {
      assert.deepStrictEqual(actual, expected);
    } catch {
      throw new Error(`input ${fmt(input)}: expected ${fmt(expected)}, got ${fmt(actual)}`);
    }
  });
}

function throws(name, input, ErrorType, pattern) {
  check(name, () => {
    let result;
    try {
      result = parseCSV(input);
    } catch (err) {
      if (!(err instanceof ErrorType)) throw new Error(`input ${fmt(input)}: expected ${ErrorType.name}, got ${err && err.name}: ${err && err.message}`);
      if (pattern && !pattern.test(String(err.message))) throw new Error(`input ${fmt(input)}: expected message matching ${pattern}, got ${fmt(err.message)}`);
      return;
    }
    throw new Error(`input ${fmt(input)}: expected ${ErrorType.name} to be thrown, got ${fmt(result)}`);
  });
}

eq('simple rows', 'a,b,c\n1,2,3', [['a', 'b', 'c'], ['1', '2', '3']]);
eq('single trailing LF', 'a,b\n', [['a', 'b']]);
eq('CRLF records', 'a,b\r\nc,d\r\n', [['a', 'b'], ['c', 'd']]);
eq('mixed line endings', 'a\r\nb\nc', [['a'], ['b'], ['c']]);
eq('quoted comma', '"x,y",z', [['x,y', 'z']]);
eq('escaped quotes', '"he said ""hi""",ok', [['he said "hi"', 'ok']]);
eq('newline inside quotes', '"line1\nline2",b\n', [['line1\nline2', 'b']]);
eq('empty fields', 'a,,c\n,\n', [['a', '', 'c'], ['', '']]);
eq('empty input', '', []);
eq('blank line in middle', 'a\n\nb', [['a'], [''], ['b']]);
eq('two trailing newlines', 'a\n\n', [['a'], ['']]);
eq('whitespace preserved', ' a , b ', [[' a ', ' b ']]);
eq('quote inside unquoted field', 'a"b,c', [['a"b', 'c']]);
eq('quoted empty field', '"",x', [['', 'x']]);
eq('lone CR is data', 'a\rb,c', [['a\rb', 'c']]);
eq('ragged rows', 'a,b,c\nd\n', [['a', 'b', 'c'], ['d']]);
throws('unterminated quote', '"abc,def\n', Error, /unterminated/i);
throws('garbage after closing quote', '"abc"def,g', Error, /unexpected/i);
throws('non-string input', null, TypeError);

console.log(`${passed}/${total} passed`);
if (passed === total) {
  console.log('ok');
  process.exit(0);
}
process.exit(1);
