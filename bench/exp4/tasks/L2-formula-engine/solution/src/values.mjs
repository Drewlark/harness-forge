/**
 * Value types and conversions. A cell value is a number, a string, a boolean, null (empty) or an
 * ErrorValue. Inside the evaluator a range is a RangeValue. Conversions that cannot be done throw
 * FormulaError('#VALUE!').
 */
import { FormulaError, isError } from './errors.mjs';

/** The values of a rectangular block of cells. */
export class RangeValue {
  #cells;

  constructor(rows, cols, cells) {
    this.rows = rows;
    this.cols = cols;
    this.#cells = cells;
  }

  at(row, col) {
    return this.#cells[row * this.cols + col];
  }

  values() {
    return [...this.#cells];
  }

  firstError() {
    return this.#cells.find(isError);
  }
}

function noRange(value) {
  if (value instanceof RangeValue) throw new FormulaError('#VALUE!', 'a range cannot be used here');
  if (isError(value)) throw new FormulaError(value.code);
}

const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** Parses text that is entirely a number (surrounding spaces allowed); otherwise null. */
export function parseNumber(text) {
  const t = text.trim();
  return NUMERIC_RE.test(t) ? Number(t) : null;
}

export function toNumber(value) {
  noRange(value);
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === null || value === undefined) return 0;
  if (typeof value === 'string') {
    if (value.trim() === '') return 0;
    const n = parseNumber(value);
    if (n !== null) return n;
  }
  throw new FormulaError('#VALUE!', `cannot use ${JSON.stringify(value)} as a number`);
}

export function toText(value) {
  noRange(value);
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value);
}

export function toBoolean(value) {
  noRange(value);
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') {
    const up = value.trim().toUpperCase();
    if (up === 'TRUE') return true;
    if (up === 'FALSE') return false;
  }
  throw new FormulaError('#VALUE!', `cannot use ${JSON.stringify(value)} as a boolean`);
}

const TYPE_ORDER = { number: 0, string: 1, boolean: 2 };

/**
 * Compares two values for the comparison operators: -1, 0 or 1. Empty counts as 0 against a number,
 * as '' against text and as FALSE against a boolean. Different types order as
 * number < text < boolean. Text compares ignoring case (lowercased, by character code).
 */
export function compareValues(a, b) {
  noRange(a);
  noRange(b);
  const blank = (other) => (typeof other === 'string' ? '' : typeof other === 'boolean' ? false : 0);
  if (a === null || a === undefined) a = blank(b);
  if (b === null || b === undefined) b = blank(a);
  if (typeof a !== typeof b) return TYPE_ORDER[typeof a] < TYPE_ORDER[typeof b] ? -1 : 1;
  if (typeof a === 'boolean') return a === b ? 0 : a ? 1 : -1;
  if (typeof a === 'string') {
    a = a.toLowerCase();
    b = b.toLowerCase();
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

/** How `display` writes a number: at most 10 significant digits, and 0 for negative zero. */
export function formatNumber(n) {
  if (Object.is(n, -0)) return '0';
  const r = Number(n.toPrecision(10));
  return Object.is(r, -0) ? '0' : String(r);
}
