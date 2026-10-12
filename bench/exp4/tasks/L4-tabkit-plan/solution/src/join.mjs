// Joining two tables on a key column.
import { requireColumns } from './table.mjs';

function joinColumns(left, right, key) {
  requireColumns(left, [key]);
  requireColumns(right, [key]);
  const extra = right.columns.filter((c) => c !== key);
  for (const c of extra) {
    if (left.columns.includes(c)) throw new Error(`duplicate column: ${c}`);
  }
  return extra;
}

function join(left, right, key, keepUnmatched) {
  const extra = joinColumns(left, right, key);
  const rows = [];
  for (const l of left.rows) {
    let matched = false;
    if (l[key] !== null && l[key] !== undefined) {
      for (const r of right.rows) {
        if (r[key] !== l[key]) continue;
        matched = true;
        const row = { ...l };
        for (const c of extra) row[c] = r[c];
        rows.push(row);
      }
    }
    if (!matched && keepUnmatched) {
      const row = { ...l };
      for (const c of extra) row[c] = null;
      rows.push(row);
    }
  }
  return { columns: [...left.columns, ...extra], rows };
}

/**
 * Rows of both tables whose key values are equal and not null.
 * @param {{columns: string[], rows: object[]}} left The left table.
 * @param {{columns: string[], rows: object[]}} right The right table.
 * @param {string} key The column to join on.
 * @returns {{columns: string[], rows: object[]}} The joined table.
 */
export function innerJoin(left, right, key) {
  return join(left, right, key, false);
}

/**
 * Like innerJoin, but left rows without a match are kept, with null in the right table's columns.
 * @param {{columns: string[], rows: object[]}} left The left table.
 * @param {{columns: string[], rows: object[]}} right The right table.
 * @param {string} key The column to join on.
 * @returns {{columns: string[], rows: object[]}} The joined table.
 */
export function leftJoin(left, right, key) {
  return join(left, right, key, true);
}
