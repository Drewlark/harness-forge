// The table value: { columns: string[], rows: object[] }. Every row has exactly the table's columns.
// No function in tabkit changes a table it is given; each returns a new one.

/**
 * Checks a list of column names: an array of non-empty, distinct strings.
 * @param {string[]} columns The names to check.
 * @returns {string[]} A copy of the names.
 */
export function checkColumnNames(columns) {
  if (!Array.isArray(columns)) throw new Error('columns must be an array of names');
  const seen = new Set();
  columns.forEach((name, i) => {
    if (typeof name !== 'string' || name === '') throw new Error(`empty column name at position ${i + 1}`);
    if (seen.has(name)) throw new Error(`duplicate column: ${name}`);
    seen.add(name);
  });
  return [...columns];
}

/**
 * Throws unless every name is a column of the table.
 * @param {{columns: string[]}} table The table.
 * @param {string[]} names Column names that must exist.
 * @returns {void}
 */
export function requireColumns(table, names) {
  for (const name of names) {
    if (!table.columns.includes(name)) throw new Error(`unknown column: ${name}`);
  }
}

/**
 * Builds a table from column names and row objects. Missing values become null.
 * @param {string[]} columns Column names, in order.
 * @param {object[]} [rows] Row objects keyed by column name.
 * @returns {{columns: string[], rows: object[]}} The new table.
 */
export function createTable(columns, rows = []) {
  const cols = checkColumnNames(columns);
  if (!Array.isArray(rows)) throw new Error('rows must be an array');
  const out = rows.map((row, i) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`row ${i + 1} is not an object`);
    for (const key of Object.keys(row)) {
      if (!cols.includes(key)) throw new Error(`unknown column: ${key}`);
    }
    const copy = {};
    for (const c of cols) copy[c] = row[c] === undefined ? null : row[c];
    return copy;
  });
  return { columns: cols, rows: out };
}

/**
 * Builds a table from column names and arrays of values.
 * @param {string[]} columns Column names, in order.
 * @param {Array<Array<*>>} arrays One array of values per row.
 * @returns {{columns: string[], rows: object[]}} The new table.
 */
export function fromArrays(columns, arrays) {
  const cols = checkColumnNames(columns);
  const rows = arrays.map((values, i) => {
    if (!Array.isArray(values) || values.length !== cols.length) {
      throw new Error(`row ${i + 1} has ${Array.isArray(values) ? values.length : 0} values, expected ${cols.length}`);
    }
    const row = {};
    cols.forEach((c, j) => (row[c] = values[j] === undefined ? null : values[j]));
    return row;
  });
  return { columns: cols, rows };
}

/**
 * The table as arrays: the column names first, then one array per row.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @returns {Array<Array<*>>} [columns, ...rows].
 */
export function toArrays(table) {
  return [[...table.columns], ...table.rows.map((row) => table.columns.map((c) => row[c]))];
}

/**
 * The values of one column, in row order.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {string} name The column.
 * @returns {Array<*>} The values.
 */
export function column(table, name) {
  requireColumns(table, [name]);
  return table.rows.map((row) => row[name]);
}

/**
 * A new table with the same columns and the given rows (copied).
 * @param {{columns: string[]}} table The table whose columns to keep.
 * @param {object[]} rows The rows.
 * @returns {{columns: string[], rows: object[]}} The new table.
 */
export function withRows(table, rows) {
  return { columns: [...table.columns], rows: rows.map((r) => ({ ...r })) };
}

/**
 * Renames columns, keeping their positions.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {Object<string, string>} mapping Old name to new name.
 * @returns {{columns: string[], rows: object[]}} The new table.
 */
export function renameColumns(table, mapping) {
  requireColumns(table, Object.keys(mapping));
  const names = table.columns.map((c) => (Object.prototype.hasOwnProperty.call(mapping, c) ? mapping[c] : c));
  const seen = new Set();
  for (const n of names) {
    if (seen.has(n)) throw new Error(`duplicate column: ${n}`);
    seen.add(n);
  }
  const cols = checkColumnNames(names);
  const rows = table.rows.map((row) => Object.fromEntries(table.columns.map((c, i) => [cols[i], row[c]])));
  return { columns: cols, rows };
}

/**
 * Replaces null and undefined values with a default per column.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {Object<string, *>} defaults Column to default value.
 * @returns {{columns: string[], rows: object[]}} The new table.
 */
export function fillMissing(table, defaults) {
  const entries = Object.entries(defaults);
  requireColumns(table, entries.map(([c]) => c));
  const rows = table.rows.map((row) => {
    const out = { ...row };
    for (const [c, v] of entries) if (out[c] === null || out[c] === undefined) out[c] = v;
    return out;
  });
  return { columns: [...table.columns], rows };
}

/**
 * Appends a column computed from each row.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {string} name The new column.
 * @param {Function} fn (row, index) => value; it gets a copy of the row.
 * @returns {{columns: string[], rows: object[]}} The new table.
 */
export function addColumn(table, name, fn) {
  if (typeof name !== 'string' || name === '') throw new Error('invalid column name');
  if (table.columns.includes(name)) throw new Error(`duplicate column: ${name}`);
  const rows = table.rows.map((row, i) => {
    const value = fn({ ...row }, i);
    return { ...row, [name]: value === undefined ? null : value };
  });
  return { columns: [...table.columns, name], rows };
}
