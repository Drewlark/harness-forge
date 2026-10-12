// Reshaping tables.
import { requireColumns } from './table.mjs';

/**
 * Spreads the values of one column into columns: one row per rowKey value, one column per colKey value.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {string} rowKey The column whose values become rows.
 * @param {string} colKey The column whose values become columns.
 * @param {string} valueKey The column whose values fill the cells.
 * @returns {{columns: string[], rows: object[]}} The pivoted table.
 */
export function pivot(table, rowKey, colKey, valueKey) {
  requireColumns(table, [rowKey, colKey, valueKey]);
  const colNames = [];
  const byRow = new Map();
  for (const row of table.rows) {
    const c = String(row[colKey]);
    if (!colNames.includes(c)) {
      if (c === rowKey) throw new Error(`duplicate column: ${c}`);
      colNames.push(c);
    }
    if (!byRow.has(row[rowKey])) byRow.set(row[rowKey], new Map());
    const cells = byRow.get(row[rowKey]);
    if (cells.has(c)) throw new Error(`duplicate entry: ${row[rowKey]}/${c}`);
    cells.set(c, row[valueKey]);
  }
  const rows = [...byRow].map(([r, cells]) => {
    const out = { [rowKey]: r };
    for (const c of colNames) out[c] = cells.has(c) ? cells.get(c) : null;
    return out;
  });
  return { columns: [rowKey, ...colNames], rows };
}
