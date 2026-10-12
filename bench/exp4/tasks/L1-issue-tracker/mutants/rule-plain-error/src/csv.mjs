/**
 * CSV import and export. The first line is a header with exactly CSV_COLUMNS; labels are joined
 * with `;`; an empty assignee or estimate cell means none. Fields containing a comma, a double
 * quote or a line break are quoted, with inner quotes doubled.
 */
import { fail } from './errors.mjs';

export const CSV_COLUMNS = ['key', 'title', 'status', 'priority', 'labels', 'assignee', 'estimate', 'created', 'updated'];

function quote(text) {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function cell(issue, column) {
  const value = issue[column];
  if (column === 'labels') return quote(value.join(';'));
  if (value == null) return '';
  return quote(String(value));
}

/** Issues to CSV text, one row per issue, every row ending with `\n`. */
export function toCSV(issues) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const issue of issues) lines.push(CSV_COLUMNS.map((c) => cell(issue, c)).join(','));
  return lines.join('\n') + '\n';
}

/** CSV text to rows `{ fields, line }`, where `line` is the 1-based line the row starts on. */
function parseRows(text) {
  if (typeof text !== 'string') fail('CSV_ROW', 'CSV input must be a string');
  const rows = [];
  let i = 0;
  let line = 1;
  while (i < text.length) {
    const eol = text.indexOf('\n', i);
    const physical = text.slice(i, eol === -1 ? text.length : eol);
    if (physical.trim() === '') {
      if (eol === -1) break;
      i = eol + 1;
      line++;
      continue;
    }
    const start = line;
    const fields = [];
    let field = '';
    for (;;) {
      if (text[i] === '"') {
        i++;
        for (;;) {
          if (i >= text.length) fail('CSV_ROW', `line ${start}: unclosed quote`);
          if (text[i] === '"') {
            if (text[i + 1] === '"') {
              field += '"';
              i += 2;
              continue;
            }
            i++;
            break;
          }
          if (text[i] === '\n') line++;
          field += text[i++];
        }
      }
      while (i < text.length && text[i] !== ',' && text[i] !== '\n' && !(text[i] === '\r' && text[i + 1] === '\n')) field += text[i++];
      fields.push(field);
      field = '';
      if (text[i] === ',') {
        i++;
        continue;
      }
      if (text[i] === '\r') i++;
      if (text[i] === '\n') {
        i++;
        line++;
      }
      break;
    }
    rows.push({ fields, line: start });
  }
  return rows;
}

/** CSV text to rows of fields. */
export function parseCSV(text) {
  return parseRows(text).map((r) => r.fields);
}

/** CSV text to issue records (plain objects with the CSV_COLUMNS fields). */
export function fromCSV(text) {
  const rows = parseRows(text);
  if (rows.length === 0) fail('CSV_HEADER', 'empty CSV');
  const [header, ...body] = rows;
  if (header.fields.join(',') !== CSV_COLUMNS.join(',')) fail('CSV_HEADER', `expected header ${CSV_COLUMNS.join(',')}`);
  return body.map(({ fields, line }) => {
    if (fields.length !== CSV_COLUMNS.length) throw Object.assign(new Error(`line ${line}: expected ${CSV_COLUMNS.length} fields, got ${fields.length}`), { code: 'CSV_ROW' });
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
