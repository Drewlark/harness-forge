// Tests for the formula engine. Run with `node test.mjs`.
import assert from 'node:assert/strict';
import { ERROR_CODES, FormulaError, FormulaSyntaxError, SheetError } from './src/errors.mjs';
import { colToIndex, compareRefs, formatRef, indexToCol, parseRange, parseRef, rangeRefs } from './src/refs.mjs';
import { tokenize } from './src/tokenizer.mjs';
import { parse } from './src/parser.mjs';
import { printFormula } from './src/printer.mjs';
import { compareValues, toBoolean, toNumber, toText } from './src/values.mjs';
import { FUNCTIONS } from './src/functions.mjs';
import { Sheet } from './src/sheet.mjs';
import { renderGrid } from './src/grid.mjs';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

/** A sheet built from `{ ref: input }`. */
function sheetOf(cells) {
  const sheet = new Sheet();
  for (const [ref, input] of Object.entries(cells)) sheet.set(ref, input);
  return sheet;
}
/** The display text of a formula evaluated in a fresh cell of `sheet`. */
function calc(formula, sheet = new Sheet()) {
  sheet.set('Z99', formula);
  return sheet.display('Z99');
}

test('parseRef rejects bad references', () => {
  for (const bad of ['A0', '1A', 'AAAA1', '', 'A', 5, null, 'A1B']) assert.throws(() => parseRef(bad), SheetError, String(bad));
});

test('operator precedence', () => {
  assert.equal(calc('=1+2*3'), '7');
  assert.equal(calc('=(1+2)*3'), '9');
  assert.equal(calc('=2^3^2'), '512');
  assert.equal(calc('=-2^2'), '4');
  assert.equal(calc('=10-4-3'), '3');
  assert.equal(calc('=1+1=2'), 'TRUE');
  assert.equal(calc('=1+1&"x"'), '2x');
});

test('printFormula', () => {
  assert.equal(printFormula(parse(' sum( a1 , 2 ) ')), 'SUM(A1,2)');
  assert.equal(printFormula(parse('(1+2)*3')), '(1+2)*3');
  assert.equal(printFormula(parse('(1+2)+3')), '1+2+3');
  assert.equal(printFormula(parse('2^(3^2)')), '2^3^2');
  assert.equal(printFormula(parse('(2^3)^2')), '(2^3)^2');
  assert.equal(printFormula(parse('"say ""hi"""')), '"say ""hi"""');
});

test('empty cells', () => {
  const s = sheetOf({ A1: '5', A2: 'x' });
  assert.equal(s.get('B7'), null);
  assert.equal(s.display('B7'), '');
  s.set('A1', '');
  s.clear('A2');
  assert.equal(s.get('A1'), null);
  assert.deepEqual(s.cells(), []);
});

test('formulas follow the cells they use', () => {
  const s = sheetOf({ A1: '2', A2: '=A1*10', A3: '=A2+A1' });
  assert.equal(s.get('A2'), 20);
  assert.equal(s.get('A3'), 22);
  s.set('A1', '3');
  assert.equal(s.get('A2'), 30);
  assert.equal(s.get('A3'), 33);
});

test('a formula giving an empty cell is 0', () => {
  const s = sheetOf({ A1: '=B5' });
  assert.equal(s.get('A1'), 0);
  assert.equal(s.display('A1'), '0');
});

test('input quotes text that would read as something else', () => {
  const s = sheetOf({ A1: "'123", A2: "'true", A3: "'=x", A4: "''a", A5: "'007" });
  assert.equal(s.input('A1'), "'123");
  assert.equal(s.input('A2'), "'true");
  assert.equal(s.input('A3'), "'=x");
  assert.equal(s.input('A4'), "''a");
  assert.equal(s.display('A5'), '007');
  assert.equal(Sheet.fromObject(s.toObject()).get('A1'), '123');
});

test('display', () => {
  const s = sheetOf({ A1: '42', A2: '3.5', A3: '-2', A4: 'false', A5: 'text', A6: '=1/0', A7: '0.25' });
  assert.deepEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7'].map((r) => s.display(r)), ['42', '3.5', '-2', 'FALSE', 'text', '#DIV/0!', '0.25']);
});

test('toObject and fromObject', () => {
  const s = sheetOf({ B1: '=a1*2', A1: '3', A2: 'hi' });
  assert.deepEqual(s.toObject(), { A1: '3', B1: '=A1*2', A2: 'hi' });
  const t = Sheet.fromObject(s.toObject());
  assert.equal(t.get('B1'), 6);
});

test('division by zero', () => {
  assert.equal(calc('=1/0'), '#DIV/0!');
  assert.equal(calc('=5/(2-2)'), '#DIV/0!');
  assert.equal(calc('=0/5'), '0');
});

test('numbers too big are #NUM!', () => {
  assert.equal(calc('=10^400'), '#NUM!');
  assert.equal(calc('=0^-1'), '#NUM!');
  assert.equal(calc('=SQRT(-1)'), '#NUM!');
});

test('comparisons', () => {
  assert.equal(calc('=1<2'), 'TRUE');
  assert.equal(calc('=2<=2'), 'TRUE');
  assert.equal(calc('=2<>2'), 'FALSE');
  assert.equal(calc('="a"<"b"'), 'TRUE');
  assert.equal(calc('="b">="b"'), 'TRUE');
});

test('comparisons across types', () => {
  const s = new Sheet();
  assert.equal(calc('=1<"a"', s), 'TRUE');
  assert.equal(calc('=2<"10"', s), 'TRUE');
  assert.equal(calc('="z"<TRUE', s), 'TRUE');
  assert.equal(calc('=FALSE<TRUE', s), 'TRUE');
  assert.equal(calc('=A1=0', s), 'TRUE');
  assert.equal(calc('=A1=""', s), 'TRUE');
  assert.equal(calc('=A1=FALSE', s), 'TRUE');
  assert.equal(calc('=1="1"', s), 'FALSE');
});

test('SUM', () => {
  const s = sheetOf({ A1: '1', A2: '2', A4: '4', B1: '10' });
  assert.equal(calc('=SUM(A1:A4)', s), '7');
  assert.equal(calc('=SUM(A1:B4, 100)', s), '117');
  assert.equal(calc('=SUM("3", TRUE)', s), '4');
  assert.equal(calc('=SUM()', s), '0');
  assert.equal(calc('=SUM("x")', s), '#VALUE!');
});

test('AVERAGE', () => {
  const s = sheetOf({ A1: '1', A2: '2', A4: '6' });
  assert.equal(calc('=AVERAGE(A1:A4)', s), '3');
  assert.equal(calc('=AVERAGE(C1:C3)', s), '#DIV/0!');
  assert.equal(calc('=AVERAGE(4, 8)', s), '6');
});

test('MIN and MAX', () => {
  const s = sheetOf({ A1: '5', A2: '-3', A3: '9' });
  assert.equal(calc('=MIN(A1:A3)', s), '-3');
  assert.equal(calc('=MAX(A1:A3, 20)', s), '20');
  assert.equal(calc('=MAX(C1:C3)', s), '0');
  assert.equal(calc('=MIN()', s), '0');
});

test('ROUND', () => {
  assert.equal(calc('=ROUND(2.4)'), '2');
  assert.equal(calc('=ROUND(1.5)'), '2');
  assert.equal(calc('=ROUND(7.5)'), '8');
  assert.equal(calc('=ROUND(3.14159, 2)'), '3.14');
  assert.equal(calc('=ROUND(1234, -2)'), '1200');
  assert.equal(calc('=ROUND(1, 2, 3)'), '#VALUE!');
});

test('wrong arguments are #VALUE!', () => {
  const s = sheetOf({ A1: '1', A2: '2' });
  assert.equal(calc('=ABS(1, 2)', s), '#VALUE!');
  assert.equal(calc('=ABS(A1:A2)', s), '#VALUE!');
  assert.equal(calc('=LEN()', s), '#VALUE!');
  assert.equal(calc('=MOD(1)', s), '#VALUE!');
});

test('function names ignore case', () => {
  assert.equal(calc('=sum(1, 2)'), '3');
  assert.equal(calc('=Max(1, 2)'), '2');
  assert.ok(Object.hasOwn(FUNCTIONS, 'SUM'));
});

test('renderGrid with a range and on an empty sheet', () => {
  const s = sheetOf({ B2: 'x', C3: '=1/0', B11: 'TRUE' });
  assert.equal(renderGrid(s, 'B2:C3'), ['   B        C', '2  x', '3     #DIV/0!'].join('\n'));
  assert.equal(renderGrid(new Sheet()), '');
  assert.equal(renderGrid(s).split('\n')[0], '       B        C');
});

test('compareValues', () => {
  assert.equal(compareValues(1, 2), -1);
  assert.equal(compareValues('b', 'a'), 1);
  assert.equal(compareValues(5, 'a'), -1);
  assert.equal(compareValues(true, 'a'), 1);
  assert.equal(compareValues(null, 0), 0);
  assert.equal(compareValues(null, ''), 0);
});

test('error codes', () => {
  for (const code of ['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#N/A', '#NUM!']) assert.ok(ERROR_CODES.includes(code), code);
  assert.equal(new FormulaError('#N/A').code, '#N/A');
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
