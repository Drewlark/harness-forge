/**
 * Built-in functions. Each takes the evaluated arguments and returns a value. An argument written as
 * a range (`A1:B3`) arrives as an array of the cell values in the range, row by row (null for empty
 * cells); every other argument arrives as a single value. Problems throw FormulaError.
 *
 * IF is not here: the evaluator handles it so that only the branch it picks is evaluated.
 */
import { FormulaError } from './errors.mjs';
import { toBoolean, toNumber, toText } from './values.mjs';

function arity(name, args, min, max = min) {
  if (args.length < min || args.length > max) throw new FormulaError('#VALUE!', `${name} takes ${min === max ? min : `${min} to ${max}`} arguments`);
}

function scalar(name, value) {
  if (Array.isArray(value)) throw new FormulaError('#VALUE!', `${name} does not take a range`);
  return value;
}

/** The numbers of the arguments: single arguments are converted, empty cells in ranges are skipped. */
function numbers(args) {
  const out = [];
  for (const arg of args) {
    if (Array.isArray(arg)) {
      for (const v of arg) if (v !== null) out.push(toNumber(v));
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
  COUNT: (args) => args.flat().filter((v) => typeof v === 'number').length,
  COUNTA: (args) => args.flat().filter((v) => v !== null && v !== '').length,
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
    const f = 10 ** digits;
    return Math.round(x * f) / f;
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
    return args.flat().filter((v) => v !== null).every(toBoolean);
  },
  OR: (args) => {
    if (args.length === 0) throw new FormulaError('#VALUE!', 'OR needs arguments');
    return args.flat().filter((v) => v !== null).some(toBoolean);
  },
  NOT: (args) => {
    arity('NOT', args, 1);
    return !toBoolean(scalar('NOT', args[0]));
  },
  CONCAT: (args) => args.flat().map(toText).join(''),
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
};
