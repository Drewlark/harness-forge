// Tables as compact JSON.
import { checkColumnNames } from './table.mjs';

/**
 * A table as compact JSON: { columns, rows } with one array of values per row.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @returns {string} The JSON text.
 */
export function toJson(table) {
  return JSON.stringify({ columns: table.columns, rows: table.rows.map((row) => table.columns.map((c) => row[c])) });
}

/**
 * Reads a table from toJson's text.
 * @param {string} text The JSON text.
 * @returns {{columns: string[], rows: object[]}} The table.
 */
export function fromJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('invalid table JSON');
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.columns) || !Array.isArray(data.rows)) throw new Error('invalid table JSON');
  let columns;
  try {
    columns = checkColumnNames(data.columns);
  } catch {
    throw new Error('invalid table JSON');
  }
  const rows = data.rows.map((values) => {
    if (!Array.isArray(values) || values.length !== columns.length) throw new Error('invalid table JSON');
    return Object.fromEntries(columns.map((c, i) => [c, values[i]]));
  });
  return { columns, rows };
}
