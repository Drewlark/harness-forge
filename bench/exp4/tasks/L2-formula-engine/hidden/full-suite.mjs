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

// ---- cases ----
test('column letters', () => {
  assert.equal(colToIndex('A'), 0);
  assert.equal(colToIndex('z'), 25);
  assert.equal(colToIndex('AA'), 26);
  assert.equal(colToIndex('BA'), 52);
  for (const col of ['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA']) assert.equal(indexToCol(colToIndex(col)), col);
});

test('parseRef and formatRef', () => {
  assert.deepEqual(parseRef('B12'), { col: 1, row: 11 });
  assert.deepEqual(parseRef(' b12 '), { col: 1, row: 11 });
  assert.equal(formatRef({ col: 27, row: 0 }), 'AB1');
});

test('parseRef rejects bad references', () => {
  for (const bad of ['A0', '1A', 'AAAA1', '', 'A', 5, null, 'A1B']) assert.throws(() => parseRef(bad), SheetError, String(bad));
});

test('ranges', () => {
  assert.deepEqual(parseRange('B3:A1'), { top: 0, left: 0, bottom: 2, right: 1 });
  assert.deepEqual(rangeRefs(parseRange('A1:B2')), ['A1', 'B1', 'A2', 'B2']);
  assert.throws(() => parseRange('A1'), SheetError);
});

test('compareRefs orders by row then column', () => {
  assert.deepEqual(['A10', 'C2', 'B1', 'A2'].sort(compareRefs), ['B1', 'A2', 'C2', 'A10']);
});

test('tokenize', () => {
  assert.deepEqual(
    tokenize('SUM(A1, 2.5) & "x"""').map((t) => [t.type, t.value, t.pos]),
    [
      ['ident', 'SUM', 0],
      ['op', '(', 3],
      ['ident', 'A1', 4],
      ['op', ',', 6],
      ['number', 2.5, 8],
      ['op', ')', 11],
      ['op', '&', 13],
      ['string', 'x"', 15],
      ['end', '', 20],
    ],
  );
  assert.deepEqual(tokenize('.5 1e3 <= <>').map((t) => t.value), [0.5, 1000, '<=', '<>', '']);
});

test('tokenize errors', () => {
  assert.throws(() => tokenize('"open'), FormulaSyntaxError);
  assert.throws(() => tokenize('1 @ 2'), (e) => e instanceof FormulaSyntaxError && e.pos === 2);
});

test('parse builds an AST', () => {
  assert.deepEqual(parse('1+2*3'), {
    type: 'binary',
    op: '+',
    left: { type: 'number', value: 1 },
    right: { type: 'binary', op: '*', left: { type: 'number', value: 2 }, right: { type: 'number', value: 3 } },
  });
  assert.deepEqual(parse('sum(1, "a", true)'), {
    type: 'call',
    name: 'SUM',
    args: [{ type: 'number', value: 1 }, { type: 'string', value: 'a' }, { type: 'boolean', value: true }],
  });
  const ref = parse('b2');
  assert.equal(ref.type, 'ref');
  assert.equal(ref.ref, 'B2');
  const range = parse('a1:B3');
  assert.equal(range.type, 'range');
  assert.equal(range.from, 'A1');
  assert.equal(range.to, 'B3');
  assert.deepEqual(parse('Prices'), { type: 'name', name: 'Prices' });
});

test('parse errors', () => {
  for (const bad of ['1+', '(1', 'SUM(1,', '1 2', 'A1:', 'A1:5', ')', '']) assert.throws(() => parse(bad), FormulaSyntaxError, bad);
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

test('printFormula keeps needed parentheses', () => {
  assert.equal(printFormula(parse('1-(2-3)')), '1-(2-3)');
  assert.equal(printFormula(parse('(1-2)-3')), '1-2-3');
  assert.equal(printFormula(parse('-(1+2)')), '-(1+2)');
  assert.equal(printFormula(parse('8/(4/2)')), '8/(4/2)');
  assert.equal(printFormula(parse('(1&2)="12"')), '1&2="12"');
  assert.equal(printFormula(parse('1&(2="12")')), '1&(2="12")');
});

test('set parses numbers, booleans and text', () => {
  const s = sheetOf({ A1: '42', A2: ' 3.5 ', A3: '1e3', A4: 'true', A5: 'hello', A6: "'123", A7: '-0.5' });
  assert.equal(s.get('A1'), 42);
  assert.equal(s.get('A2'), 3.5);
  assert.equal(s.get('A3'), 1000);
  assert.equal(s.get('A4'), true);
  assert.equal(s.get('A5'), 'hello');
  assert.equal(s.get('A6'), '123');
  assert.equal(s.get('A7'), -0.5);
});

test('set accepts numbers and booleans', () => {
  const s = new Sheet();
  s.set('A1', 7);
  s.set('A2', false);
  assert.equal(s.get('A1'), 7);
  assert.equal(s.get('A2'), false);
  assert.throws(() => s.set('A3', Infinity), SheetError);
  assert.throws(() => s.set('A3', {}), SheetError);
  assert.equal(s.get('A3'), null);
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

test('bad references throw SheetError', () => {
  const s = new Sheet();
  assert.throws(() => s.set('1A', '1'), SheetError);
  assert.throws(() => s.get('A0'), SheetError);
  assert.throws(() => s.display('nope'), SheetError);
});

test('references are case-insensitive', () => {
  const s = sheetOf({ b2: '5' });
  assert.equal(s.get('B2'), 5);
  assert.equal(s.get(' b2'), 5);
  s.set('C1', '=b2*2');
  assert.equal(s.get('c1'), 10);
});

test('formulas follow the cells they use', () => {
  const s = sheetOf({ A1: '2', A2: '=A1*10', A3: '=A2+A1' });
  assert.equal(s.get('A2'), 20);
  assert.equal(s.get('A3'), 22);
  s.set('A1', '3');
  assert.equal(s.get('A2'), 30);
  assert.equal(s.get('A3'), 33);
});

test('formulas may come before the cells they use', () => {
  const s = sheetOf({ A1: '=B1+B2', B1: '4' });
  assert.equal(s.get('A1'), 4);
  s.set('B2', '6');
  assert.equal(s.get('A1'), 10);
  const t = Sheet.fromObject({ C1: '=C2*2', C2: '=C3+1', C3: '1' });
  assert.equal(t.get('C1'), 4);
});

test('a formula giving an empty cell is 0', () => {
  const s = sheetOf({ A1: '=B5' });
  assert.equal(s.get('A1'), 0);
  assert.equal(s.display('A1'), '0');
});

test('a syntax error leaves the cell unchanged', () => {
  const s = sheetOf({ A1: '5', B1: '=A1+1' });
  assert.throws(() => s.set('A1', '=1+'), FormulaSyntaxError);
  assert.equal(s.get('A1'), 5);
  assert.equal(s.get('B1'), 6);
  assert.throws(() => s.set('C1', '=SUM('), FormulaSyntaxError);
  assert.equal(s.get('C1'), null);
});

test('input gives back what to type', () => {
  const s = sheetOf({ A1: '= sum( a2:a3 , 1 )', A2: '2.50', A3: 'TRUE', A4: 'plain text' });
  assert.equal(s.input('A1'), '=SUM(A2:A3,1)');
  assert.equal(s.input('A2'), '2.5');
  assert.equal(s.input('A3'), 'TRUE');
  assert.equal(s.input('A4'), 'plain text');
  assert.equal(s.input('A9'), '');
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

test('cells and usedRange', () => {
  const s = sheetOf({ C2: '1', A3: 'x', B1: '=1' });
  assert.deepEqual(s.cells(), ['B1', 'C2', 'A3']);
  assert.equal(s.usedRange(), 'A1:C3');
  assert.equal(new Sheet().usedRange(), null);
  assert.equal(s.isFormula('B1'), true);
  assert.equal(s.isFormula('C2'), false);
  assert.equal(s.isFormula('D4'), false);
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

test('errors pass through references', () => {
  const s = sheetOf({ A1: '=1/0', A2: '=A1+1', A3: '=A2*2', A4: '=SUM(A3,1)' });
  assert.equal(s.display('A2'), '#DIV/0!');
  assert.equal(s.display('A3'), '#DIV/0!');
  assert.equal(s.display('A4'), '#DIV/0!');
  s.set('A1', '1');
  assert.equal(s.get('A3'), 4);
});

test('the first error wins', () => {
  assert.equal(calc('=NOPE()+1/0'), '#NAME?');
  assert.equal(calc('=1/0+NOPE()'), '#DIV/0!');
  assert.equal(calc('=SUM(1/0, "x"+1)'), '#DIV/0!');
});

test('unknown functions and names', () => {
  assert.equal(calc('=FROB(1)'), '#NAME?');
  assert.equal(calc('=Prices*2'), '#NAME?');
  assert.equal(String(new Sheet().evaluate('=missing')), '#NAME?');
});

test('conversions in arithmetic', () => {
  const s = sheetOf({ A1: "'3", A2: 'abc', A3: 'TRUE' });
  assert.equal(calc('=A1+1', s), '4');
  assert.equal(calc('=A2+1', s), '#VALUE!');
  assert.equal(calc('=A3+1', s), '2');
  assert.equal(calc('=B9+1', s), '1');
  assert.equal(calc('="x"*2', s), '#VALUE!');
  assert.equal(calc('=-"2"', s), '-2');
});

test('numbers too big are #NUM!', () => {
  assert.equal(calc('=10^400'), '#NUM!');
  assert.equal(calc('=0^-1'), '#NUM!');
  assert.equal(calc('=SQRT(-1)'), '#NUM!');
});

test('concatenation', () => {
  const s = sheetOf({ A1: '0.5' });
  assert.equal(calc('="a"&1&TRUE', s), 'a1TRUE');
  assert.equal(calc('=A1&"|"&B1&"|"', s), '0.5||');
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

test('IF only evaluates the branch it takes', () => {
  assert.equal(calc('=IF(TRUE, 1, 1/0)'), '1');
  assert.equal(calc('=IF(1>2, 1/0, "no")'), 'no');
  assert.equal(calc('=IF(FALSE, 1)'), 'FALSE');
  assert.equal(calc('=IF(1)'), '#VALUE!');
  assert.equal(calc('=IF("x", 1, 2)'), '#VALUE!');
  assert.equal(calc('=IF(0, 1, 2)'), '2');
});

test('evaluate computes without storing', () => {
  const s = sheetOf({ A1: '4' });
  assert.equal(s.evaluate('A1*2'), 8);
  assert.equal(s.evaluate('=A1+1'), 5);
  assert.equal(s.evaluate('=C5'), 0);
  assert.equal(String(s.evaluate('=1/0')), '#DIV/0!');
  assert.deepEqual(s.cells(), ['A1']);
  assert.throws(() => s.evaluate('=1+'), FormulaSyntaxError);
});

test('a range on its own is #VALUE!', () => {
  const s = sheetOf({ A1: '1', A2: '2', B1: '=A1:A2', B2: '=A1:A2+1' });
  assert.equal(s.display('B1'), '#VALUE!');
  assert.equal(s.display('B2'), '#VALUE!');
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

test('COUNT and COUNTA', () => {
  const s = sheetOf({ A1: '1', A2: 'x', A3: 'TRUE', A5: '2.5', A6: '=""' });
  assert.equal(calc('=COUNT(A1:A6)', s), '2');
  assert.equal(calc('=COUNTA(A1:A6)', s), '4');
  assert.equal(calc('=COUNT(1, "a", 2)', s), '2');
});

test('math functions', () => {
  assert.equal(calc('=ABS(-3)'), '3');
  assert.equal(calc('=INT(-2.5)'), '-3');
  assert.equal(calc('=INT(2.9)'), '2');
  assert.equal(calc('=MOD(-7, 3)'), '2');
  assert.equal(calc('=MOD(7, -3)'), '-2');
  assert.equal(calc('=MOD(5, 0)'), '#DIV/0!');
  assert.equal(calc('=SQRT(16)'), '4');
  assert.equal(calc('=POWER(2, 10)'), '1024');
});

test('ROUND', () => {
  assert.equal(calc('=ROUND(2.4)'), '2');
  assert.equal(calc('=ROUND(1.5)'), '2');
  assert.equal(calc('=ROUND(7.5)'), '8');
  assert.equal(calc('=ROUND(3.14159, 2)'), '3.14');
  assert.equal(calc('=ROUND(1234, -2)'), '1200');
  assert.equal(calc('=ROUND(1, 2, 3)'), '#VALUE!');
});

test('AND, OR and NOT', () => {
  const s = sheetOf({ A1: 'TRUE', A2: '1', A3: '0' });
  assert.equal(calc('=AND(TRUE, 1)', s), 'TRUE');
  assert.equal(calc('=AND(A1:A3)', s), 'FALSE');
  assert.equal(calc('=OR(A1:A3)', s), 'TRUE');
  assert.equal(calc('=OR(FALSE, 0)', s), 'FALSE');
  assert.equal(calc('=NOT(0)', s), 'TRUE');
  assert.equal(calc('=AND()', s), '#VALUE!');
  assert.equal(calc('=AND("maybe")', s), '#VALUE!');
});

test('text functions', () => {
  const s = sheetOf({ A1: 'ab', A2: '3', B1: 'cd' });
  assert.equal(calc('=CONCAT(A1:B2, "!")', s), 'abcd3!');
  assert.equal(calc('=LEN("hello")', s), '5');
  assert.equal(calc('=UPPER("MiXed")', s), 'MIXED');
  assert.equal(calc('=LOWER("MiXed")', s), 'mixed');
  assert.equal(calc('=TRIM("  a   b  ")', s), 'a b');
});

test('LEFT and RIGHT', () => {
  assert.equal(calc('=LEFT("hello")'), 'h');
  assert.equal(calc('=LEFT("hello", 3)'), 'hel');
  assert.equal(calc('=RIGHT("hello", 2)'), 'lo');
  assert.equal(calc('=RIGHT("hello", 0)'), '');
  assert.equal(calc('=LEFT("hello", -1)'), '#VALUE!');
  assert.equal(calc('=LEFT(12345, 2)'), '12');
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

test('text that looks like an error is text', () => {
  const s = sheetOf({ A1: '#N/A', A2: '=LEN(A1)' });
  assert.equal(s.get('A1'), '#N/A');
  assert.equal(s.display('A1'), '#N/A');
  assert.equal(s.get('A2'), 4);
});

test('renderGrid', () => {
  const s = sheetOf({ A1: '2', B1: 'Total', A2: '3.5', B2: '=A1*10' });
  assert.equal(renderGrid(s), ['     A      B', '1    2  Total', '2  3.5     20'].join('\n'));
});

test('renderGrid with a range and on an empty sheet', () => {
  const s = sheetOf({ B2: 'x', C3: '=1/0', B11: 'TRUE' });
  assert.equal(renderGrid(s, 'B2:C3'), ['   B        C', '2  x', '3     #DIV/0!'].join('\n'));
  assert.equal(renderGrid(new Sheet()), '');
  assert.equal(renderGrid(s).split('\n')[0], '       B        C');
});

test('conversions', () => {
  assert.equal(toNumber(' 12 '), 12);
  assert.equal(toNumber(''), 0);
  assert.equal(toNumber(null), 0);
  assert.equal(toNumber(true), 1);
  assert.throws(() => toNumber('1x'), FormulaError);
  assert.equal(toText(1.5), '1.5');
  assert.equal(toText(false), 'FALSE');
  assert.equal(toText(null), '');
  assert.equal(toBoolean('true'), true);
  assert.equal(toBoolean(0), false);
  assert.throws(() => toBoolean('yes'), FormulaError);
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

// ---- runner ----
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
