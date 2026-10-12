/**
 * Serialize an array of plain objects to CSV text.
 *
 * options.columns  keys to write, in order (default: the keys of the first row)
 * options.header   write a header line with the column names (default: true)
 * options.eol      line ending written after every line (default: '\r\n')
 */

const NEEDS_QUOTES = /[",\r\n]/;

/** Format one value as a CSV field, quoting it when needed. */
export function formatField(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (!NEEDS_QUOTES.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

function formatLine(values) {
  return values.map(formatField).join(',');
}

function resolveColumns(rows, options) {
  if (Array.isArray(options.columns)) return options.columns;
  return Object.keys(rows[0]);
}

export function toCSV(rows, options = {}) {
  const header = options.header ?? true;
  const eol = options.lineEnding ?? '\r\n';
  if (!options.columns && rows.length === 0) return '';
  const columns = resolveColumns(rows, options);

  const lines = [];
  if (header) lines.push(formatLine(columns));
  for (const row of rows) {
    const values = columns.map((column) => row[column]);
    lines.push(formatLine(values));
  }
  return lines.map((line) => line + eol).join('');
}
