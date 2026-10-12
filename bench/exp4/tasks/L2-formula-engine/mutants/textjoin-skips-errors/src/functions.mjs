/**
 * Built-in functions. Each takes the evaluated arguments and returns a value. An argument that is a
 * range (`A1:B3`, or a name for one) arrives as a RangeValue; every other argument arrives as a
 * single value. Problems throw FormulaError.
 *
 * Errors in arguments are handled by the evaluator before a function is called (the first error
 * is the result), except for the functions in ERROR_TOLERANT. IF, IFERROR, ISERROR and ISNA are
 * not here: the evaluator handles them.
 */
import { FormulaError, isError } from './errors.mjs';
import { RangeValue, parseNumber, toBoolean, toNumber, toText } from './values.mjs';

/** Functions that see errors themselves: 'all' arguments, or only the errors inside 'ranges'. */
export const ERROR_TOLERANT = { COUNT: 'all', COUNTA: 'all', SUMIF: 'ranges', COUNTIF: 'ranges', TEXTJOIN: 'ranges' };

function arity(name, args, min, max = min) {
  if (args.length < min || args.length > max) throw new FormulaError('#VALUE!', `${name} takes ${min === max ? min : `${min} to ${max}`} arguments`);
}

function scalar(name, value) {
  if (value instanceof RangeValue) throw new FormulaError('#VALUE!', `${name} does not take a range`);
  return value;
}

function range(name, value) {
  if (!(value instanceof RangeValue)) throw new FormulaError('#VALUE!', `${name} needs a range`);
  return value;
}

/** All argument values, ranges expanded row by row. */
function flat(args) {
  return args.flatMap((a) => (a instanceof RangeValue ? a.values() : [a]));
}

/** Numbers of the arguments: single arguments are converted; in ranges only numbers count. */
function numbers(args) {
  const out = [];
  for (const arg of args) {
    if (arg instanceof RangeValue) {
      for (const v of arg.values()) {
        if (isError(v)) throw new FormulaError(v.code);
        if (typeof v === 'number') out.push(v);
      }
    } else {
      out.push(toNumber(arg));
    }
  }
  return out;
}

function checked(n) {
  if (!Number.isFinite(n)) throw new FormulaError('#NUM!', 'result is not a finite number');
  return n;
}

const num = (name, args, i) => toNumber(scalar(name, args[i]));

/** Moves the decimal point of n by e places, working on its decimal text. */
function shift(n, e) {
  const [mantissa, exp = '0'] = String(n).split('e');
  return Number(`${mantissa}e${Number(exp) + e}`);
}

function round(x, digits) {
  const r = Math.sign(x) * shift(Math.round(shift(Math.abs(x), digits)), -digits);
  return r === 0 ? 0 : r;
}

/** A predicate for a SUMIF/COUNTIF criterion. */
function criterion(c) {
  if (typeof c === 'number') return (v) => typeof v === 'number' && v === c;
  if (typeof c === 'string') {
    const m = /^(<>|<=|>=|=|<|>)(.*)$/.exec(c);
    const n = m ? parseNumber(m[2]) : null;
    if (m && n !== null) {
      const test = { '=': (v) => v === n, '<>': (v) => v !== n, '<': (v) => v < n, '<=': (v) => v <= n, '>': (v) => v > n, '>=': (v) => v >= n }[m[1]];
      return (v) => typeof v === 'number' && test(v);
    }
    const lower = c.toLowerCase();
    return (v) => typeof v === 'string' && v.toLowerCase() === lower;
  }
  return (v) => v === c;
}

export const FUNCTIONS = {
  SUM: (args) => numbers(args).reduce((a, b) => a + b, 0),
  AVERAGE: (args) => {
    const ns = numbers(args);
    if (ns.length === 0) throw new FormulaError('#DIV/0!', 'AVERAGE of nothing');
    return ns.reduce((a, b) => a + b, 0) / ns.length;
  },
  MIN: (args) => {
    const ns = numbers(args);
    return ns.length ? Math.min(...ns) : 0;
  },
  MAX: (args) => {
    const ns = numbers(args);
    return ns.length ? Math.max(...ns) : 0;
  },
  COUNT: (args) => flat(args).filter((v) => typeof v === 'number').length,
  COUNTA: (args) => flat(args).filter((v) => v !== null && v !== '').length,
  ABS: (args) => {
    arity('ABS', args, 1);
    return Math.abs(num('ABS', args, 0));
  },
  INT: (args) => {
    arity('INT', args, 1);
    return Math.floor(num('INT', args, 0));
  },
  ROUND: (args) => {
    arity('ROUND', args, 1, 2);
    const x = num('ROUND', args, 0);
    const digits = args.length > 1 ? Math.trunc(num('ROUND', args, 1)) : 0;
    return checked(round(x, digits));
  },
  MOD: (args) => {
    arity('MOD', args, 2);
    const a = num('MOD', args, 0);
    const b = num('MOD', args, 1);
    if (b === 0) throw new FormulaError('#DIV/0!', 'MOD by zero');
    return a - b * Math.floor(a / b);
  },
  SQRT: (args) => {
    arity('SQRT', args, 1);
    const x = num('SQRT', args, 0);
    if (x < 0) throw new FormulaError('#NUM!', 'SQRT of a negative number');
    return Math.sqrt(x);
  },
  POWER: (args) => {
    arity('POWER', args, 2);
    return checked(num('POWER', args, 0) ** num('POWER', args, 1));
  },
  AND: (args) => {
    if (args.length === 0) throw new FormulaError('#VALUE!', 'AND needs arguments');
    return flat(args).filter((v) => v !== null).every(toBoolean);
  },
  OR: (args) => {
    if (args.length === 0) throw new FormulaError('#VALUE!', 'OR needs arguments');
    return flat(args).filter((v) => v !== null).some(toBoolean);
  },
  NOT: (args) => {
    arity('NOT', args, 1);
    return !toBoolean(scalar('NOT', args[0]));
  },
  CONCAT: (args) => flat(args).map(toText).join(''),
  LEN: (args) => {
    arity('LEN', args, 1);
    return toText(scalar('LEN', args[0])).length;
  },
  UPPER: (args) => {
    arity('UPPER', args, 1);
    return toText(scalar('UPPER', args[0])).toUpperCase();
  },
  LOWER: (args) => {
    arity('LOWER', args, 1);
    return toText(scalar('LOWER', args[0])).toLowerCase();
  },
  TRIM: (args) => {
    arity('TRIM', args, 1);
    return toText(scalar('TRIM', args[0])).trim().replace(/ +/g, ' ');
  },
  LEFT: (args) => {
    arity('LEFT', args, 1, 2);
    const n = args.length > 1 ? Math.trunc(num('LEFT', args, 1)) : 1;
    if (n < 0) throw new FormulaError('#VALUE!', 'LEFT with a negative length');
    return toText(scalar('LEFT', args[0])).slice(0, n);
  },
  RIGHT: (args) => {
    arity('RIGHT', args, 1, 2);
    const n = args.length > 1 ? Math.trunc(num('RIGHT', args, 1)) : 1;
    if (n < 0) throw new FormulaError('#VALUE!', 'RIGHT with a negative length');
    const text = toText(scalar('RIGHT', args[0]));
    return n === 0 ? '' : text.slice(-n);
  },
  NA: (args) => {
    arity('NA', args, 0);
    throw new FormulaError('#N/A');
  },
  ROWS: (args) => {
    arity('ROWS', args, 1);
    return range('ROWS', args[0]).rows;
  },
  COLUMNS: (args) => {
    arity('COLUMNS', args, 1);
    return range('COLUMNS', args[0]).cols;
  },
  INDEX: (args) => {
    arity('INDEX', args, 2, 3);
    const r = range('INDEX', args[0]);
    const row = Math.trunc(num('INDEX', args, 1));
    const col = args.length > 2 ? Math.trunc(num('INDEX', args, 2)) : 1;
    if (row < 1 || row > r.rows || col < 1 || col > r.cols) throw new FormulaError('#REF!', 'INDEX outside the range');
    return r.at(row - 1, col - 1);
  },
  VLOOKUP: (args) => {
    arity('VLOOKUP', args, 3, 4);
    const key = scalar('VLOOKUP', args[0]);
    const table = range('VLOOKUP', args[1]);
    const col = Math.trunc(num('VLOOKUP', args, 2));
    const approximate = args.length > 3 ? toBoolean(scalar('VLOOKUP', args[3])) : false;
    if (col < 1) throw new FormulaError('#VALUE!', 'VLOOKUP column before the range');
    if (col > table.cols) throw new FormulaError('#REF!', 'VLOOKUP column after the range');
    let found = -1;
    if (approximate) {
      if (typeof key !== 'number') throw new FormulaError('#VALUE!', 'approximate VLOOKUP needs a number');
      for (let r = 0; r < table.rows; r++) {
        const v = table.at(r, 0);
        if (typeof v === 'number' && v <= key && (found === -1 || v > table.at(found, 0))) found = r;
      }
    } else {
      for (let r = 0; r < table.rows && found === -1; r++) {
        const v = table.at(r, 0);
        if (typeof key === 'string' ? typeof v === 'string' && v.toLowerCase() === key.toLowerCase() : v === key && v !== null) found = r;
      }
    }
    if (found === -1) throw new FormulaError('#N/A', 'VLOOKUP found nothing');
    return table.at(found, col - 1);
  },
  COUNTIF: (args) => {
    arity('COUNTIF', args, 2);
    const r = range('COUNTIF', args[0]);
    const test = criterion(scalar('COUNTIF', args[1]));
    return r.values().filter((v) => !isError(v) && test(v)).length;
  },
  SUMIF: (args) => {
    arity('SUMIF', args, 2, 3);
    const r = range('SUMIF', args[0]);
    const test = criterion(scalar('SUMIF', args[1]));
    const sums = args.length > 2 ? range('SUMIF', args[2]) : r;
    if (sums.rows !== r.rows || sums.cols !== r.cols) throw new FormulaError('#VALUE!', 'SUMIF ranges differ in size');
    const cells = r.values();
    const addends = sums.values();
    let total = 0;
    cells.forEach((v, i) => {
      if (!isError(v) && test(v) && typeof addends[i] === 'number') total += addends[i];
    });
    return total;
  },
  TEXTJOIN: (args) => {
    if (args.length < 3) throw new FormulaError('#VALUE!', 'TEXTJOIN takes at least 3 arguments');
    const sep = toText(scalar('TEXTJOIN', args[0]));
    const ignoreEmpty = toBoolean(scalar('TEXTJOIN', args[1]));
    let values = flat(args.slice(2)).filter((v) => !isError(v));
    if (ignoreEmpty) values = values.filter((v) => v !== null && v !== '');
    return values.map(toText).join(sep);
  },
};
