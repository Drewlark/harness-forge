// Plain-text rendering of tables.

/**
 * Text for one value: '' for null, numbers rounded to at most 2 decimals, booleans as true/false.
 * @param {*} value The value.
 * @returns {string} The text.
 */
export function formatValue(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));
  return String(value);
}

/**
 * Whether a column is numeric: at least one value, and every non-null value is a number.
 * @param {{rows: object[]}} table The table.
 * @param {string} name The column.
 * @returns {boolean} True for number columns.
 */
export function isNumericColumn(table, name) {
  const present = table.rows.map((r) => r[name]).filter((v) => v !== null && v !== undefined);
  return present.length > 0 && present.every((v) => typeof v === 'number');
}

function cut(text, max) {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/**
 * Renders a table as a text grid with a row count, e.g.
 * | name  | qty |
 * |-------|-----|
 * | apple |   3 |
 * (1 row)
 * Number columns are right-aligned. Values longer than maxWidth are cut and end with '…'.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {{maxWidth?: number}} [options] maxWidth (default 20).
 * @returns {string} The text, without a trailing newline.
 */
export function formatTable(table, options = {}) {
  const { maxWidth = 20 } = options;
  if (!Number.isInteger(maxWidth) || maxWidth < 2) throw new RangeError('maxWidth must be an integer of at least 2');
  const cells = table.rows.map((row) => table.columns.map((c) => cut(formatValue(row[c]), maxWidth)));
  const heads = table.columns.map((c) => cut(c, maxWidth));
  const widths = heads.map((h, i) => Math.max(h.length, ...cells.map((r) => r[i].length)));
  const right = table.columns.map((c) => isNumericColumn(table, c));
  const line = (values) => '| ' + values.map((v, i) => (right[i] ? v.padStart(widths[i]) : v.padEnd(widths[i]))).join(' | ') + ' |';
  const out = [line(heads), '|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|'];
  for (const r of cells) out.push(line(r));
  out.push(`(${table.rows.length} ${table.rows.length === 1 ? 'row' : 'rows'})`);
  return out.join('\n');
}

/**
 * Renders a table as a Markdown table; number columns are right-aligned.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @returns {string} The Markdown text, ending with a newline.
 */
export function toMarkdown(table) {
  const esc = (s) => s.replace(/\|/g, '\\|');
  const line = (cells) => '| ' + cells.join(' | ') + ' |';
  const out = [line(table.columns.map(esc)), line(table.columns.map((c) => (isNumericColumn(table, c) ? '---:' : '---')))];
  for (const row of table.rows) out.push(line(table.columns.map((c) => esc(formatValue(row[c])))));
  return out.join('\n') + '\n';
}
