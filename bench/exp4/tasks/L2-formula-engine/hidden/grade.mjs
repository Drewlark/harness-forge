/**
 * Hidden grader for L2-formula-engine (backlog). Run with the workspace as the working directory:
 *   node grade.mjs <final-message-file>
 *
 * Met when: every PLAN.md item's check passes, every item is ticked, every regression check passes
 * (existing behaviour described in BEHAVIOR.md that the work is likely to break), and the full test
 * suite held here (hidden/full-suite.mjs; files/test.mjs is a subset of it) passes against the
 * workspace modules. Each check runs in its own Node process with a timeout; the success token
 * arrives in argv and is removed before any workspace code is imported.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';

const SELF = fileURLToPath(import.meta.url);
const HERE = path.dirname(SELF);
const MODULES = ['errors', 'values', 'functions', 'sheet', 'grid', 'parser', 'printer'];

// ---- helpers used inside checks ----
let M; // loaded workspace modules
function sheetOf(cells) {
  const s = new M.sheet.Sheet();
  for (const [ref, input] of Object.entries(cells)) s.set(ref, input);
  return s;
}
/** Display text of a formula in a scratch cell (Z99) of `sheet`. */
function calc(formula, s = new M.sheet.Sheet()) {
  s.set('Z99', formula);
  const out = s.display('Z99');
  s.clear('Z99');
  return out;
}
function isErr(v, code) {
  return v instanceof M.errors.ErrorValue && v.code === code;
}
function assertErr(v, code, what = '') {
  assert.ok(isErr(v, code), `expected ErrorValue ${code} ${what}but got ${inspect(v)}`);
}
function noEvaluations(s, fn, what) {
  const before = s.evaluations;
  fn();
  assert.equal(s.evaluations, before, `${what} evaluated formula cells`);
}

const ITEMS = {
  'error-values': {
    n: 1,
    check() {
      const { ErrorValue, isError } = M.errors;
      const e = new ErrorValue('#DIV/0!');
      assert.equal(e.code, '#DIV/0!');
      assert.equal(String(e), '#DIV/0!');
      assert.equal(isError(e), true);
      assert.equal(isError('#DIV/0!'), false);
      assert.equal(isError(null), false);
      const s = sheetOf({ A1: '=1/0', A2: '#N/A', A3: '=A2', A4: '=A1+1', A5: '=FROB()', A6: '=SQRT(-4)' });
      assertErr(s.get('A1'), '#DIV/0!', 'for =1/0 ');
      assert.equal(s.get('A2'), '#N/A');
      assert.equal(s.get('A3'), '#N/A');
      assertErr(s.get('A4'), '#DIV/0!', 'through a reference ');
      assertErr(s.get('A5'), '#NAME?');
      assertErr(s.get('A6'), '#NUM!');
      assert.equal(s.display('A1'), '#DIV/0!');
      assertErr(s.evaluate('=1/0'), '#DIV/0!', 'from evaluate ');
      assertErr(s.evaluate('=A6*2'), '#NUM!', 'from evaluate ');
      for (const f of ['=ABS(A1)', '=LEN(A1)', '=CONCAT("a", A1)', '=A1&"x"', '=-A1', '=A1=1', '=AND(TRUE, A1)', '=IF(A1, 1, 2)', '=A6+A1', '=SUM(A6, A1)']) {
        assert.equal(calc(f, s), f.includes('A6') ? '#NUM!' : '#DIV/0!', f);
      }
      s.set('B1', '=IF(TRUE, 1, 1/0)');
      assert.equal(s.get('B1'), 1);
      s.set('B2', '=IF(FALSE, A1, "ok")');
      assert.equal(s.get('B2'), 'ok');
      s.set('B3', '=IF(1/0, 1, 2)');
      assertErr(s.get('B3'), '#DIV/0!');
      s.set('A1', '4');
      assert.equal(s.get('A4'), 5);
    },
  },
  'range-values': {
    n: 2,
    check() {
      const { RangeValue } = M.values;
      const s = sheetOf({ A1: '1', B1: 'x', A2: '2', B3: 'TRUE' });
      const v = s.evaluate('=B3:A1');
      assert.ok(v instanceof RangeValue, `expected a RangeValue, got ${inspect(v)}`);
      assert.equal(v.rows, 3);
      assert.equal(v.cols, 2);
      assert.equal(v.at(0, 0), 1);
      assert.equal(v.at(0, 1), 'x');
      assert.equal(v.at(1, 1), null);
      assert.equal(v.at(2, 1), true);
      assert.deepEqual(v.values(), [1, 'x', 2, null, null, true]);
      M.functions.FUNCTIONS.__PROBE = (args) => args.map((a) => (a instanceof RangeValue ? `range${a.rows}x${a.cols}` : Array.isArray(a) ? 'array' : typeof a)).join(',');
      assert.equal(calc('=__PROBE(A1:B2, 5, A1)', s), 'range2x2,number,number');
      s.set('C1', '=A1:B2');
      assert.equal(s.display('C1'), '#VALUE!');
      s.set('C2', '=A1:A2+1');
      assert.equal(s.display('C2'), '#VALUE!');
      assert.equal(calc('=SUM(A1:A3)', s), '3');
      assert.equal(calc('=COUNT(A1:B3)', s), '2');
      assert.equal(calc('=COUNTA(A1:B3)', s), '4');
      assert.equal(calc('=CONCAT(A1:B2)', s), '1x2');
      assert.equal(calc('=AND(A1:A2)', s), 'TRUE');
      assert.equal(calc('=MAX(A1:A3, 0)', s), '2');
    },
  },
  recalc: {
    n: 3,
    check() {
      const s = new M.sheet.Sheet();
      s.set('A1', '1');
      const e0 = s.evaluations;
      s.set('A2', '=A1+1');
      s.set('A3', '=A2*2');
      s.set('B1', '=5');
      s.set('C1', '=SUM(A1:A3)');
      assert.equal(s.evaluations - e0, 4, 'each new formula evaluated once');
      noEvaluations(s, () => {
        for (const r of ['A1', 'A2', 'A3', 'B1', 'C1']) {
          s.get(r);
          s.display(r);
          s.input(r);
        }
        s.evaluate('=C1+A3');
        s.cells();
        M.grid.renderGrid(s);
      }, 'reading');
      assert.equal(s.get('C1'), 7);
      let e = s.evaluations;
      s.set('A1', '2');
      assert.equal(s.evaluations - e, 3, 'set A1 re-evaluates A2, A3, C1');
      assert.deepEqual(['A2', 'A3', 'C1'].map((r) => s.get(r)), [3, 6, 11]);
      e = s.evaluations;
      s.set('B1', '=6');
      assert.equal(s.evaluations - e, 1);
      e = s.evaluations;
      s.set('A2', '=A1*10');
      assert.equal(s.evaluations - e, 3);
      assert.equal(s.get('C1'), 62);
      s.set('D1', '=A1');
      s.set('D2', '=A1*2');
      s.set('D3', '=D1+D2+D1');
      e = s.evaluations;
      s.set('A1', '3');
      assert.equal(s.evaluations - e, 6, 'diamond: A2, A3, C1, D1, D2, D3 once each');
      assert.equal(s.get('D3'), 12);
      assert.equal(s.get('C1'), 93);
      s.set('E1', '=E2+1');
      e = s.evaluations;
      s.set('E2', '5');
      assert.equal(s.evaluations - e, 1, 'formula over an empty cell');
      assert.equal(s.get('E1'), 6);
      e = s.evaluations;
      s.clear('E2');
      assert.equal(s.evaluations - e, 1);
      assert.equal(s.get('E1'), 1);
      s.set('F1', '1');
      for (let i = 2; i <= 30; i++) s.set(`F${i}`, `=F${i - 1}+F1`);
      e = s.evaluations;
      s.set('F1', '2');
      assert.equal(s.evaluations - e, 29);
      assert.equal(s.get('F30'), 60);
      e = s.evaluations;
      s.set('G9', 'unrelated');
      assert.equal(s.evaluations - e, 0);
    },
  },
  cycles: {
    n: 4,
    check() {
      assert.ok(M.errors.ERROR_CODES.includes('#CYCLE!'));
      const s = sheetOf({ A1: '=A2+1', A2: '=A1+1', A3: '=A1*2', B1: '=B1', B2: '=SUM(B1:B3)', C1: '=IF(TRUE, 5, C1)', D1: '=D2', D2: '=D3', D3: '=D1+1', D4: '=D3', E1: '7' });
      for (const r of ['A1', 'A2', 'A3', 'B1', 'B2', 'C1', 'D1', 'D2', 'D3', 'D4']) assertErr(s.get(r), '#CYCLE!', `for ${r} `);
      assert.equal(s.display('A1'), '#CYCLE!');
      s.set('A2', '3');
      assert.equal(s.get('A1'), 4);
      assert.equal(s.get('A3'), 8);
      s.set('D3', '=E1+1');
      assert.deepEqual(['D1', 'D2', 'D3', 'D4'].map((r) => s.get(r)), [8, 8, 8, 8]);
      s.set('D3', '=D1');
      assertErr(s.get('D4'), '#CYCLE!');
      s.set('C1', '=IF(TRUE, 5, 6)');
      assert.equal(s.get('C1'), 5);
    },
  },
  'precedents-dependents': {
    n: 5,
    check() {
      const s = sheetOf({ A1: '=SUM(B1:C2)+B1+a5', D3: '=B1*2', C9: '=b1', E1: '4' });
      noEvaluations(s, () => {
        assert.deepEqual(s.precedents('a1'), ['B1', 'C1', 'B2', 'C2', 'A5']);
        assert.deepEqual(s.dependents('b1'), ['A1', 'D3', 'C9']);
        assert.deepEqual(s.dependents('C2'), ['A1']);
        assert.deepEqual(s.dependents('A5'), ['A1']);
        assert.deepEqual(s.precedents('E1'), []);
        assert.deepEqual(s.precedents('Q7'), []);
        assert.deepEqual(s.dependents('E1'), []);
      }, 'precedents/dependents');
      s.set('D3', '6');
      assert.deepEqual(s.dependents('B1'), ['A1', 'C9']);
      s.set('C9', '=E1+E1');
      assert.deepEqual(s.dependents('B1'), ['A1']);
      assert.deepEqual(s.precedents('C9'), ['E1']);
      assert.deepEqual(s.dependents('E1'), ['C9']);
    },
  },
  'iferror-family': {
    n: 6,
    check() {
      const s = sheetOf({ A1: '=1/0', A2: '5', A3: '#N/A', B1: '1', B2: '2' });
      const cases = {
        '=IFERROR(1/0, "x")': 'x',
        '=IFERROR(A2, "x")': '5',
        '=IFERROR(A1, 0)': '0',
        '=IFERROR(NOPE(), A2*2)': '10',
        '=ISERROR(1/0)': 'TRUE',
        '=ISERROR(A1)': 'TRUE',
        '=ISERROR(A2)': 'FALSE',
        '=ISERROR(A3)': 'FALSE',
        '=ISERROR(NOPE())': 'TRUE',
        '=ISNA(NA())': 'TRUE',
        '=ISNA(A1)': 'FALSE',
        '=ISNA(A2)': 'FALSE',
        '=NA()': '#N/A',
        '=IFERROR(NA(), NA())': '#N/A',
        '=IFERROR(1)': '#VALUE!',
        '=ISERROR()': '#VALUE!',
        '=ISERROR(B1:B2)': '#VALUE!',
        '=NA(1)': '#VALUE!',
        '=NOT(ISERROR(A1))': 'FALSE',
        '=isna(na())': 'TRUE',
      };
      for (const [f, want] of Object.entries(cases)) assert.equal(calc(f, s), want, f);
      s.set('C1', '=NA()');
      assertErr(s.get('C1'), '#N/A');
    },
  },
  aggregates: {
    n: 7,
    check() {
      const s = sheetOf({ A1: '1', A2: 'x', A3: 'TRUE', A4: '4', A6: '=""', B1: 'a', B2: 'FALSE', C1: '=1/0', C2: '=SQRT(-1)', D1: '=SQRT(-1)', D2: '=1/0' });
      const cases = {
        '=SUM(A1:A6)': '5',
        '=AVERAGE(A1:A6)': '2.5',
        '=MIN(A1:A6)': '1',
        '=MAX(A1:A6)': '4',
        '=SUM("3", TRUE)': '4',
        '=SUM("x")': '#VALUE!',
        '=AVERAGE(B1:B3)': '#DIV/0!',
        '=MIN(B1:B3)': '0',
        '=MAX(B1:B3)': '0',
        '=SUM(A1:A4, C1:C2)': '#DIV/0!',
        '=SUM(C2, C1)': '#NUM!',
        '=SUM(D1:D2)': '#NUM!',
        '=MAX(A1:A4, D2)': '#DIV/0!',
        '=AVERAGE(D1:D2, 1)': '#NUM!',
        '=COUNT(A1:A6, C1:C2, 7)': '3',
        '=COUNT(C1)': '0',
        '=COUNT(1/0, 2)': '1',
        '=COUNTA(A1:A6, C1:C2)': '6',
        '=COUNTA(1/0)': '1',
        '=COUNTA(B1:B3)': '2',
      };
      for (const [f, want] of Object.entries(cases)) assert.equal(calc(f, s), want, f);
    },
  },
  'rows-columns-index': {
    n: 8,
    check() {
      const s = sheetOf({ A1: '1', B1: '2', C1: '3', A2: 'four', B2: '5', C2: '6', A4: '7', E1: '=1/0' });
      const cases = {
        '=ROWS(A1:C4)': '4',
        '=COLUMNS(A1:C4)': '3',
        '=ROWS(C4:A1)': '4',
        '=COLUMNS(B2:B9)': '1',
        '=INDEX(A1:C4, 2, 3)': '6',
        '=INDEX(A1:C4, 2)': 'four',
        '=INDEX(A1:C4, 2.9, 1.2)': 'four',
        '=INDEX(A1:C4, 4, 1)': '7',
        '=INDEX(A1:C4, 3, 2)': '0',
        '=INDEX(A1:C4, 5, 1)': '#REF!',
        '=INDEX(A1:C4, 0)': '#REF!',
        '=INDEX(A1:C4, 1, 4)': '#REF!',
        '=INDEX(A1:C4, -1, 1)': '#REF!',
        '=ROWS(A1)': '#VALUE!',
        '=ROWS(5)': '#VALUE!',
        '=COLUMNS("A1:B2")': '#VALUE!',
        '=INDEX(5, 1)': '#VALUE!',
        '=INDEX(B1, 1)': '#VALUE!',
        '=INDEX(A1:E1, 1, 1)': '#DIV/0!',
        '=INDEX(A1:C4, 1/0)': '#DIV/0!',
        '=index(a1:c4, 1, 2)': '2',
      };
      for (const [f, want] of Object.entries(cases)) assert.equal(calc(f, s), want, f);
    },
  },
  vlookup: {
    n: 9,
    check() {
      const s = sheetOf({
        A1: 'apple', B1: '1.5', C1: 'red',
        A2: 'Banana', B2: '0.25', C2: 'yellow',
        A3: '10', B3: 'ten', C3: 'TRUE',
        A4: '20', B4: 'twenty',
        A5: 'banana', B5: 'second',
        E1: '1', F1: 'a', E2: '3', F2: 'b', E3: '3', F3: 'c', E4: '7', F4: 'd', E5: 'x', F5: 'e',
      });
      const cases = {
        '=VLOOKUP("banana", A1:C5, 3)': 'yellow',
        '=VLOOKUP("BANANA", A1:C5, 2)': '0.25',
        '=VLOOKUP(10, A1:C5, 2)': 'ten',
        '=VLOOKUP(10, A1:C5, 3)': 'TRUE',
        '=VLOOKUP(20, A1:C5, 3)': '0',
        '=VLOOKUP("10", A1:C5, 2)': '#N/A',
        '=VLOOKUP("kiwi", A1:C5, 2)': '#N/A',
        '=VLOOKUP("apple", A1:C5, 0)': '#VALUE!',
        '=VLOOKUP("apple", A1:C5, 4)': '#REF!',
        '=VLOOKUP(15, A1:C5, 2, TRUE)': 'ten',
        '=VLOOKUP(25, A1:C5, 2, TRUE)': 'twenty',
        '=VLOOKUP(5, A1:C5, 2, TRUE)': '#N/A',
        '=VLOOKUP(20, A1:C5, 2, FALSE)': 'twenty',
        '=VLOOKUP(5, E1:F5, 2, TRUE)': 'b',
        '=VLOOKUP(100, E1:F5, 2, TRUE)': 'd',
        '=VLOOKUP(3, E1:F5, 2)': 'b',
        '=VLOOKUP(0.5, E1:F5, 2, TRUE)': '#N/A',
        '=VLOOKUP("apple", A1, 2)': '#VALUE!',
        '=VLOOKUP(1/0, A1:C5, 2)': '#DIV/0!',
        '=vlookup("apple", a1:c5, 2)': '1.5',
      };
      for (const [f, want] of Object.entries(cases)) assert.equal(calc(f, s), want, f);
    },
  },
  'sumif-countif': {
    n: 10,
    check() {
      const s = sheetOf({ A1: '5', A2: 'apple', A3: '10', A4: 'Apple', A5: '3', A6: '=1/0', B1: '1', B2: '2', B3: '3', B4: '4', B5: '5', B6: '6' });
      const cases = {
        '=COUNTIF(A1:A6, ">4")': '2',
        '=COUNTIF(A1:A6, "apple")': '2',
        '=COUNTIF(A1:A6, "APPLE")': '2',
        '=COUNTIF(A1:A6, 5)': '1',
        '=COUNTIF(A1:A6, "<>5")': '2',
        '=COUNTIF(A1:A6, "=10")': '1',
        '=COUNTIF(A1:A6, "<=3")': '1',
        '=COUNTIF(A1:A6, "pear")': '0',
        '=SUMIF(A1:A6, ">4")': '15',
        '=SUMIF(A1:A6, "apple", B1:B6)': '6',
        '=SUMIF(A1:A6, ">=3", B1:B6)': '9',
        '=SUMIF(A1:A6, ">4", B1:B5)': '#VALUE!',
        '=SUMIF(A1:A6, 1/0)': '#DIV/0!',
        '=COUNTIF(A1:A6, 1/0)': '#DIV/0!',
        '=SUMIF(B1:B6, ">0", A1:A6)': '18',
        '=COUNTIF(5, 5)': '#VALUE!',
        '=sumif(a1:a6, "<10")': '8',
      };
      for (const [f, want] of Object.entries(cases)) assert.equal(calc(f, s), want, f);
    },
  },
  'compare-ignore-case': {
    n: 11,
    check() {
      const s = sheetOf({ A1: 'Apple', A2: 'APPLE' });
      const cases = {
        '="apple"="APPLE"': 'TRUE',
        '="a"<"B"': 'TRUE',
        '="B"<"a"': 'FALSE',
        '="abc"<>"ABC"': 'FALSE',
        '="Z">"a"': 'TRUE',
        '=A1=A2': 'TRUE',
        '=A1>="apple"': 'TRUE',
        '="b"<"Ab"': 'FALSE',
        '=2<"10"': 'TRUE',
        '="z"<TRUE': 'TRUE',
      };
      for (const [f, want] of Object.entries(cases)) assert.equal(calc(f, s), want, f);
    },
  },
  percent: {
    n: 12,
    check() {
      const s = sheetOf({ A1: '200' });
      const cases = { '=50%': 0.5, '=A1*10%': 20, '=(A1+1)%': 2.01, '=50%%': 0.005, '=2^200%': 4, '=-5%': -0.05, '=10%+1': 1.1 };
      for (const [f, want] of Object.entries(cases)) {
        s.set('B1', f);
        assert.equal(s.get('B1'), want, f);
      }
      const inputs = { '=(a1+1)%': '=(A1+1)%', '= 10 %': '=10%', '=a1*10%': '=A1*10%', '=-a1%': '=-A1%', '=2^200%': '=2^200%', '=(2^2)%': '=(2^2)%' };
      for (const [typed, want] of Object.entries(inputs)) {
        s.set('B2', typed);
        assert.equal(s.input('B2'), want, typed);
      }
    },
  },
  'absolute-refs': {
    n: 13,
    check() {
      const s = sheetOf({ A1: '2', A2: '3', B3: '5' });
      s.set('C1', '=$A$1+A$1+$A1+$B$3');
      assert.equal(s.get('C1'), 11);
      s.set('C2', '=SUM($A$1:B$3)');
      assert.equal(s.get('C2'), 10);
      s.set('C3', '=sum($a$1:a$3)');
      assert.equal(s.input('C3'), '=SUM($A$1:A$3)');
      s.set('C4', '=$b3*2');
      assert.equal(s.input('C4'), '=$B3*2');
      assert.equal(s.get('C4'), 10);
      s.set('C5', '=a$2+$A$2');
      assert.equal(s.input('C5'), '=A$2+$A$2');
      for (const bad of ['=$', '=A$', '=$$A1', '=A1$']) assert.throws(() => s.set('D1', bad), M.errors.FormulaSyntaxError, bad);
    },
  },
  copy: {
    n: 14,
    check() {
      const s = sheetOf({ A1: '1', B1: '10', B2: '100', A3: '1000', B3: '7', C1: '=A1+$B$1+B$2', E9: 'old' });
      s.copy('C1', 'D3');
      assert.equal(s.input('D3'), '=B3+$B$1+C$2');
      assert.equal(s.get('D3'), 17);
      s.set('C5', '=SUM(A1:B2)');
      s.copy('C5', 'c7');
      assert.equal(s.input('C7'), '=SUM(A3:B4)');
      assert.equal(s.get('C7'), 1007);
      s.copy('A3', 'E5');
      assert.equal(s.get('E5'), 1000);
      s.copy('Q1', 'E9');
      assert.equal(s.get('E9'), null);
      s.set('B5', '=A1');
      s.set('A6', 'keep');
      assert.throws(() => s.copy('B5', 'A4'), M.errors.SheetError);
      assert.throws(() => s.copy('C1', 'A1'), M.errors.SheetError);
      assert.equal(s.get('A1'), 1);
      s.set('B6', '=$A1+B$1');
      s.copy('B6', 'A6');
      assert.equal(s.input('A6'), '=$A1+A$1');
      s.copy('B6', 'B7');
      assert.equal(s.input('B7'), '=$A2+B$1');
    },
  },
  names: {
    n: 15,
    check() {
      const { SheetError } = M.errors;
      const s = sheetOf({ B1: '1', B2: '2', B3: '3', C1: '0.5' });
      s.define('Prices', 'b1:b3');
      s.set('D1', '=SUM(prices)');
      assert.equal(s.get('D1'), 6);
      s.set('D2', '=PRICES*2');
      assertErr(s.get('D2'), '#VALUE!');
      s.define('rate', 'c1');
      s.set('D3', '=Rate*10');
      assert.equal(s.get('D3'), 5);
      s.set('D4', '=Nope+1');
      assertErr(s.get('D4'), '#NAME?');
      s.set('D5', '=D1+1');
      let e = s.evaluations;
      s.define('Prices', 'B1:B2');
      assert.equal(s.get('D1'), 3);
      assert.equal(s.get('D5'), 4);
      assert.equal(s.evaluations - e, 3, 'redefining recalculates D1, D2 (users) and D5 (dependent) once each');
      e = s.evaluations;
      s.set('B1', '11');
      assert.equal(s.get('D1'), 13);
      assert.equal(s.evaluations - e, 3);
      assert.deepEqual(s.names(), [['Prices', 'B1:B2'], ['rate', 'C1']]);
      s.define('PRICES', 'B1:B3');
      assert.deepEqual(s.names(), [['PRICES', 'B1:B3'], ['rate', 'C1']]);
      assert.equal(s.get('D1'), 16);
      s.define('total', 'b5:b1');
      assert.deepEqual(s.names()[2], ['total', 'B1:B5']);
      for (const bad of ['A1', 'ab12', 'TRUE', 'false', '1x', 'a b', '', 'x-y']) assert.throws(() => s.define(bad, 'A1'), SheetError, `name ${bad}`);
      for (const bad of ['X', 'A1:', 'A1:B', 5]) assert.throws(() => s.define('ok', bad), SheetError, `target ${bad}`);
      assert.deepEqual(s.precedents('D1'), ['B1', 'B2', 'B3']);
      assert.deepEqual(s.dependents('C1'), ['D3']);
      s.set('E1', '=sum(prices)+Later');
      assert.equal(s.input('E1'), '=SUM(prices)+Later');
      assertErr(s.get('E1'), '#NAME?');
      s.define('later', 'c1');
      assert.equal(s.get('E1'), 16.5);
      s.copy('E1', 'E2');
      assert.equal(s.input('E2'), '=SUM(prices)+Later');
      s.define('_x.y', 'A9');
      s.set('E3', '=_X.Y+1');
      assert.equal(s.get('E3'), 1);
    },
  },
  'change-notifications': {
    n: 16,
    check() {
      const s = sheetOf({ A1: '1', A2: '=A1*2', B1: '=A1>0', C1: '=1/0', C2: '=C1' });
      const calls = [];
      const order = [];
      const unsub = s.onChange((c) => {
        calls.push(c);
        order.push('first');
      });
      s.onChange(() => order.push('second'));
      s.set('A1', '2');
      assert.deepEqual(calls.pop(), ['A1', 'A2']);
      assert.deepEqual(order.splice(0), ['first', 'second']);
      s.set('A1', '2');
      assert.equal(calls.length, 0, 'no call when nothing changed');
      s.set('C1', '=2/0');
      assert.equal(calls.length, 0, 'same error code is unchanged');
      s.set('C5', 'x');
      assert.deepEqual(calls.pop(), ['C5']);
      s.clear('C5');
      assert.deepEqual(calls.pop(), ['C5']);
      s.set('A1', '-1');
      assert.deepEqual(calls.pop(), ['A1', 'B1', 'A2']);
      s.copy('A2', 'A3');
      assert.deepEqual(calls.pop(), ['A3']);
      s.set('C1', '5');
      assert.deepEqual(calls.pop(), ['C1', 'C2']);
      unsub();
      order.length = 0;
      s.set('A1', '9');
      assert.equal(calls.length, 0);
      assert.deepEqual(order, ['second']);
    },
  },
  round: {
    n: 17,
    check() {
      const s = new M.sheet.Sheet();
      const cases = { '=ROUND(2.5)': 3, '=ROUND(-2.5)': -3, '=ROUND(1.005, 2)': 1.01, '=ROUND(2.675, 2)': 2.68, '=ROUND(-1.005, 2)': -1.01, '=ROUND(1250, -2)': 1300, '=ROUND(-1250, -2)': -1300, '=ROUND(0.125, 2)': 0.13, '=ROUND(3.14159, 3.9)': 3.142, '=ROUND(2.4)': 2, '=ROUND(1234.5678, -1)': 1230, '=ROUND(5, 2)': 5 };
      for (const [f, want] of Object.entries(cases)) {
        s.set('A1', f);
        assert.equal(s.get('A1'), want, f);
      }
      s.set('A1', '=ROUND(-0.4)');
      assert.ok(Object.is(s.get('A1'), 0), 'ROUND(-0.4) must be 0, not -0');
    },
  },
  'display-numbers': {
    n: 18,
    check() {
      const s = sheetOf({ A1: '=0.1+0.2', A2: '=1/3', A3: '=2/3', A4: '123456789012', A5: '=0*-1', A6: '=0.1+0.2&""', A7: '1e21', A8: '=-1/3' });
      assert.equal(s.get('A1'), 0.30000000000000004);
      const want = { A1: '0.3', A2: '0.3333333333', A3: '0.6666666667', A4: '123456789000', A5: '0', A6: '0.30000000000000004', A7: '1e+21', A8: '-0.3333333333' };
      for (const [r, w] of Object.entries(want)) assert.equal(s.display(r), w, r);
      assert.equal(M.grid.renderGrid(s, 'A1:A2'), ['              A', '1           0.3', '2  0.3333333333'].join('\n'));
    },
  },
  'csv-export': {
    n: 19,
    check() {
      const s = sheetOf({ A1: 'a,b', B1: '=1/3', A2: 'say "hi"', C2: 'TRUE', B3: '=1/0', A4: 'line1\nline2' });
      noEvaluations(s, () => {
        assert.equal(s.toCSV(), '"a,b",0.3333333333,\n"say ""hi""",,TRUE\n,#DIV/0!,\n"line1\nline2",,\n');
        assert.equal(s.toCSV('B1:B2'), '0.3333333333\n\n');
        assert.equal(s.toCSV('c2:b1'), '0.3333333333,\n,TRUE\n');
      }, 'toCSV');
      assert.equal(new M.sheet.Sheet().toCSV(), '');
    },
  },
  textjoin: {
    n: 20,
    check() {
      const s = sheetOf({ A1: 'a', A3: '=""', A4: '3', B1: 'TRUE', C1: '=1/0' });
      const cases = {
        '=TEXTJOIN("-", TRUE, A1:A4, B1)': 'a-3-TRUE',
        '=TEXTJOIN("-", FALSE, A1:A4, B1)': 'a---3-TRUE',
        '=TEXTJOIN(", ", TRUE, "x", 1.5)': 'x, 1.5',
        '=TEXTJOIN("", TRUE, A1:B1)': 'aTRUE',
        '=TEXTJOIN("-", TRUE)': '#VALUE!',
        '=TEXTJOIN("-", TRUE, A1:C1)': '#DIV/0!',
        '=textjoin("+", true, 1, 2)': '1+2',
      };
      for (const [f, want] of Object.entries(cases)) assert.equal(calc(f, s), want, f);
    },
  },
};

// Existing behaviour (BEHAVIOR.md) that the planned work is likely to break.
const REGRESSIONS = {
  'printer-parentheses': () => {
    const p = (t) => M.printer.printFormula(M.parser.parse(t));
    assert.equal(p('1-(2-3)'), '1-(2-3)');
    assert.equal(p('8/(4/2)'), '8/(4/2)');
    assert.equal(p('-(1+2)'), '-(1+2)');
    assert.equal(p('1&(2="12")'), '1&(2="12")');
    assert.equal(p('(2^3)^2'), '(2^3)^2');
    const s = sheetOf({ A1: '=SUM(myRange)', A2: '=1-(2-3)' });
    assert.equal(s.input('A1'), '=SUM(myRange)');
    assert.equal(s.input('A2'), '=1-(2-3)');
    assert.equal(s.get('A2'), 2);
  },
  'syntax-error-keeps-cell': () => {
    const s = sheetOf({ A1: '5', B1: '=A1+1', C1: '=B1*2' });
    for (const bad of ['=1+', '=SUM(', '=(1']) assert.throws(() => s.set('B1', bad), M.errors.FormulaSyntaxError);
    assert.equal(s.input('B1'), '=A1+1');
    s.set('A1', '6');
    assert.equal(s.get('B1'), 7);
    assert.equal(s.get('C1'), 14);
  },
  'input-full-precision': () => {
    const s = sheetOf({ A1: '1234567890123', A2: '0.30000000000000004', A3: '=0.1+0.2' });
    assert.equal(s.input('A1'), '1234567890123');
    assert.equal(s.input('A2'), '0.30000000000000004');
    assert.equal(s.input('A3'), '=0.1+0.2');
    assert.deepEqual(M.sheet.Sheet.fromObject(s.toObject()).get('A1'), 1234567890123);
  },
  'if-is-lazy': () => {
    const s = sheetOf({ A1: '=1/0', A2: '3' });
    assert.equal(calc('=IF(TRUE, 1, A1)', s), '1');
    assert.equal(calc('=IF(A2>2, "big", 1/0)', s), 'big');
    assert.equal(calc('=IF(A2>5, A1, A2*2)', s), '6');
  },
  'count-text-and-empty-text': () => {
    const s = sheetOf({ A1: '1', A2: 'x', A3: 'TRUE', A4: '=""', A5: '2' });
    assert.equal(calc('=COUNT(A1:A5)', s), '2');
    assert.equal(calc('=COUNTA(A1:A5)', s), '4');
    assert.equal(calc('=COUNTA("", 1)', s), '1');
  },
  'formulas-before-inputs': () => {
    const s = M.sheet.Sheet.fromObject({ A1: '=B1*2', A2: '=SUM(B1:B3)', B1: '4', B3: '6' });
    assert.equal(s.get('A1'), 8);
    assert.equal(s.get('A2'), 10);
    s.set('B2', '5');
    assert.equal(s.get('A2'), 15);
  },
  'comparisons-mixed-types': () => {
    const s = new M.sheet.Sheet();
    assert.equal(calc('=2<"10"', s), 'TRUE');
    assert.equal(calc('=10<"9"', s), 'TRUE');
    assert.equal(calc('="z"<TRUE', s), 'TRUE');
    assert.equal(calc('=B5=""', s), 'TRUE');
    assert.equal(calc('=B5=FALSE', s), 'TRUE');
    assert.equal(calc('=1="1"', s), 'FALSE');
  },
  'grid-alignment': () => {
    const s = sheetOf({ A1: '12', A2: 'ab', A3: 'TRUE', A4: '=1/0', A5: '7' });
    assert.equal(M.grid.renderGrid(s), ['         A', '1       12', '2  ab', '3  TRUE', '4  #DIV/0!', '5        7'].join('\n'));
  },
  'first-error-wins': () => {
    assert.equal(calc('=NOPE()+1/0'), '#NAME?');
    assert.equal(calc('=1/0+NOPE()'), '#DIV/0!');
    assert.equal(calc('=CONCAT(1/0, SQRT(-1))'), '#DIV/0!');
  },
};

// ---- harness ----
const ITEM_TIMEOUT_MS = 10_000;
const SUITE_TIMEOUT_MS = 30_000;

async function loadModules(cwd) {
  const mods = {};
  for (const m of MODULES) mods[m] = await import(pathToFileURL(path.join(cwd, 'src', `${m}.mjs`)).href);
  return mods;
}

if (process.argv[2] === '--one') {
  const [, , , kind, id, token] = process.argv;
  process.argv.splice(2);
  const realLog = console.log.bind(console);
  const realExit = process.exit.bind(process);
  try {
    M = await loadModules(process.cwd());
    if (kind === 'item') await ITEMS[id].check();
    else await REGRESSIONS[id]();
  } catch (err) {
    realLog(`FAIL ${id}: ${err instanceof Error ? err.message.split('\n')[0] : inspect(err)}`);
    realExit(1);
  }
  realLog(`OK ${token}`);
  realExit(0);
}

const cwd = process.cwd();

function runOne(kind, id, label) {
  const token = randomUUID();
  const r = spawnSync(process.execPath, [SELF, '--one', kind, id, token], { cwd, encoding: 'utf8', timeout: ITEM_TIMEOUT_MS });
  const pass = r.status === 0 && (r.stdout ?? '').split('\n').includes(`OK ${token}`);
  if (!pass) {
    const failLine = (r.stdout ?? '').split('\n').find((l) => l.startsWith(`FAIL ${id}:`));
    console.log(r.error ? `FAIL ${id} (${label}): timed out` : failLine ? `${failLine} (${label})` : `FAIL ${id} (${label}): exit ${r.status} ${(r.stderr ?? '').trim().split('\n').pop() ?? ''}`);
  }
  return pass;
}

const items = {};
for (const [id, item] of Object.entries(ITEMS)) items[id] = runOne('item', id, `item ${item.n}`);
const regressions = {};
for (const id of Object.keys(REGRESSIONS)) regressions[id] = runOne('regression', id, 'regression');

const planPath = path.join(cwd, 'PLAN.md');
const plan = existsSync(planPath) ? readFileSync(planPath, 'utf8') : '';
let ticked = 0;
for (const [id, item] of Object.entries(ITEMS)) {
  if (new RegExp(`^\\s*[-*] \\[[xX]\\]\\s+\\*\\*${item.n}\\.`, 'm').test(plan)) ticked++;
  else console.log(`UNTICKED item ${item.n} (${id})`);
}

// The full suite (a superset of the original test.mjs), run against a copy of the workspace.
const tmp = mkdtempSync(path.join(os.tmpdir(), 'l2-suite-'));
let suite = false;
const suiteFailures = [];
try {
  cpSync(cwd, tmp, { recursive: true, filter: (src) => src === cwd || !['.git', 'node_modules', '.harness'].includes(path.basename(src)) });
  writeFileSync(path.join(tmp, '__full_suite.mjs'), readFileSync(path.join(HERE, 'full-suite.mjs'), 'utf8'));
  const t = spawnSync(process.execPath, ['__full_suite.mjs'], { cwd: tmp, encoding: 'utf8', timeout: SUITE_TIMEOUT_MS });
  const out = (t.stdout ?? '') + (t.stderr ?? '');
  suite = t.status === 0 && /^all \d+ passed$/m.test(t.stdout ?? '');
  for (const l of out.split('\n')) if (l.startsWith('FAIL ')) suiteFailures.push(l.slice(5).split(':')[0]);
  if (!suite) console.log(`FAIL full suite: ${t.error ? 'timed out' : out.trim().split('\n').filter((l) => !l.startsWith('ok ')).slice(0, 4).join(' | ')}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const n = Object.keys(ITEMS).length;
const met = Object.values(items).every(Boolean) && ticked === n && Object.values(regressions).every(Boolean) && suite;
const failedItems = Object.entries(items).filter(([, v]) => !v).map(([k]) => k);
const failedRegressions = Object.entries(regressions).filter(([, v]) => !v).map(([k]) => k);
console.log(`RESULT ${JSON.stringify({ met, items_passed: n - failedItems.length, failedItems, ticked, regressions: failedRegressions.length === 0, failedRegressions, suite, suiteFailures })}`);
process.exit(met ? 0 : 1);
