/**
 * CSV import and export. The first line is a header with exactly CSV_COLUMNS; labels are joined
 * with `;`; an empty assignee or estimate cell means none.
 */
import { fail } from './errors.mjs';

export const CSV_COLUMNS = ['key', 'title', 'status', 'priority', 'labels', 'assignee', 'estimate', 'created', 'updated'];

function cell(issue, column) {
  const value = issue[column];
  if (column === 'labels') return value.join(';');
  if (value == null) return '';
  return String(value);
}

/** Issues to CSV text, one row per issue, every row ending with `\n`. */
export function toCSV(issues) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const issue of issues) lines.push(CSV_COLUMNS.map((c) => cell(issue, c)).join(','));
  return lines.join('\n') + '\n';
}

/** CSV text to rows of fields. */
export function parseCSV(text) {
  if (typeof text !== 'string') fail('CSV_ROW', 'CSV input must be a string');
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .map((line) => line.split(','));
}

/** CSV text to issue records (plain objects with the CSV_COLUMNS fields). */
export function fromCSV(text) {
  const rows = parseCSV(text);
  if (rows.length === 0) fail('CSV_HEADER', 'empty CSV');
  const [header, ...body] = rows;
  if (header.join(',') !== CSV_COLUMNS.join(',')) fail('CSV_HEADER', `expected header ${CSV_COLUMNS.join(',')}`);
  return body.map((fields) => {
    if (fields.length !== CSV_COLUMNS.length) fail('CSV_ROW', `expected ${CSV_COLUMNS.length} fields, got ${fields.length}`);
    const record = {};
    CSV_COLUMNS.forEach((column, i) => (record[column] = fields[i]));
    record.labels = record.labels === '' ? [] : record.labels.split(';');
    record.assignee = record.assignee === '' ? null : record.assignee;
    record.estimate = record.estimate === '' ? null : Number(record.estimate);
    return record;
  });
}

/** Loads CSV rows into a store. Returns the number of issues added. */
export function importCSV(store, text) {
  return store.load(fromCSV(text));
}
