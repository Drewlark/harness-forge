// Picking columns and rows, and sorting.
import { requireColumns, withRows } from './table.mjs';

/**
 * Keeps only the given columns, in the given order.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {string[]} columns The columns to keep.
 * @returns {{columns: string[], rows: object[]}} The new table.
 */
export function select(table, columns) {
  requireColumns(table, columns);
  const seen = new Set();
  for (const c of columns) {
    if (seen.has(c)) throw new Error(`duplicate column: ${c}`);
    seen.add(c);
  }
  return {
    columns: [...columns],
    rows: table.rows.map((row) => Object.fromEntries(columns.map((c) => [c, row[c]]))),
  };
}

/**
 * Drops the given columns.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {string[]} columns The columns to drop.
 * @returns {{columns: string[], rows: object[]}} The new table.
 */
export function exclude(table, columns) {
  requireColumns(table, columns);
  return select(table, table.columns.filter((c) => !columns.includes(c)));
}

/**
 * Keeps the rows matching a predicate: a function (row, index) => boolean, or an object of
 * column values that must all be equal (===).
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {Function|Object} predicate The condition.
 * @returns {{columns: string[], rows: object[]}} The new table.
 */
export function where(table, predicate) {
  let test;
  if (typeof predicate === 'function') {
    test = predicate;
  } else if (predicate && typeof predicate === 'object') {
    const entries = Object.entries(predicate);
    requireColumns(table, entries.map(([c]) => c));
    test = (row) => entries.every(([c, v]) => row[c] === v);
  } else {
    throw new Error('predicate must be a function or an object');
  }
  return withRows(table, table.rows.filter((row, i) => test(row, i)));
}

/**
 * Compares two values for sorting: numbers numerically, everything else as strings; null last.
 * @param {*} a First value.
 * @param {*} b Second value.
 * @returns {number} Negative, zero or positive.
 */
export function compareValues(a, b) {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull || bNull) return aNull === bNull ? 0 : aNull ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/**
 * Sorts rows by one or more columns, ascending; a key starting with '-' sorts that column descending.
 * The sort is stable and missing values go last.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {string|string[]} keys A column or a list of columns.
 * @returns {{columns: string[], rows: object[]}} The new table.
 */
export function sortBy(table, keys) {
  const list = (Array.isArray(keys) ? keys : [keys]).map((k) => (k.startsWith('-') ? { col: k.slice(1), dir: -1 } : { col: k, dir: 1 }));
  requireColumns(table, list.map((k) => k.col));
  const indexed = table.rows.map((row, i) => [row, i]);
  indexed.sort(([a, i], [b, j]) => {
    for (const { col, dir } of list) {
      const x = a[col];
      const y = b[col];
      const xNull = x === null || x === undefined;
      const yNull = y === null || y === undefined;
      const d = xNull || yNull ? compareValues(x, y) : dir * compareValues(x, y);
      if (d !== 0) return d;
    }
    return i - j;
  });
  return withRows(table, indexed.map(([row]) => row));
}

/**
 * Keeps the first row of each distinct combination of values in the given columns (all columns when omitted).
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {string[]} [columns] The columns that decide whether rows are the same.
 * @returns {{columns: string[], rows: object[]}} The new table.
 */
export function distinct(table, columns) {
  const cols = columns === undefined ? table.columns : columns;
  requireColumns(table, cols);
  const seen = [];
  const kept = [];
  for (const row of table.rows) {
    const values = cols.map((c) => (row[c] === undefined ? null : row[c]));
    if (seen.some((s) => s.every((v, i) => v === values[i]))) continue;
    seen.push(values);
    kept.push(row);
  }
  return withRows(table, kept);
}

/**
 * At most n rows, starting at offset.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {number} n How many rows.
 * @param {number} [offset] The first row index (default 0).
 * @returns {{columns: string[], rows: object[]}} The new table.
 */
export function take(table, n, offset = 0) {
  if (!Number.isInteger(n) || n < 0) throw new RangeError('n must be a non-negative integer');
  if (!Number.isInteger(offset) || offset < 0) throw new RangeError('offset must be a non-negative integer');
  return withRows(table, table.rows.slice(offset, offset + n));
}
