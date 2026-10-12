// CSV text to tables and back.
import { checkColumnNames } from './table.mjs';

function splitRecords(text) {
  const records = [];
  let record = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  let i = 0;
  const endField = () => {
    record.push({ value: field, quoted: wasQuoted });
    field = '';
    wasQuoted = false;
  };
  const endRecord = () => {
    endField();
    if (!(record.length === 1 && record[0].value === '' && !record[0].quoted)) records.push(record);
    record = [];
  };
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i += 2;
      } else if (c === '"') {
        quoted = false;
        i++;
      } else {
        field += c;
        i++;
      }
    } else if (c === '"' && field === '') {
      quoted = true;
      wasQuoted = true;
      i++;
    } else if (c === ',') {
      endField();
      i++;
    } else if (c === '\r' && text[i + 1] === '\n') {
      endRecord();
      i += 2;
    } else if (c === '\n' || c === '\r') {
      endRecord();
      i++;
    } else {
      field += c;
      i++;
    }
  }
  if (quoted) throw new Error('unterminated quoted field');
  if (field !== '' || wasQuoted || record.length) endRecord();
  return records;
}

/**
 * Parses CSV text into a table. Values stay strings.
 * @param {string} text The CSV text.
 * @param {{header?: boolean, trim?: boolean}} [options] header (default true): first record holds the column names; trim (default false): trim names and values.
 * @returns {{columns: string[], rows: object[]}} The table.
 */
export function parseCsv(text, options = {}) {
  const { header = true, trim = false } = options;
  const clean = (f) => (trim ? f.value.trim() : f.value);
  const records = splitRecords(String(text));
  let columns;
  let data = records;
  if (header) {
    if (records.length === 0) throw new Error('no header row');
    columns = checkColumnNames(records[0].map(clean));
    data = records.slice(1);
  } else {
    const width = records.length ? records[0].length : 0;
    columns = Array.from({ length: width }, (_, i) => `c${i + 1}`);
  }
  const rows = data.map((record, i) => {
    if (record.length !== columns.length) throw new Error(`row ${i + 1} has ${record.length} fields, expected ${columns.length}`);
    const row = {};
    columns.forEach((c, j) => (row[c] = clean(record[j])));
    return row;
  });
  return { columns, rows };
}

/**
 * Quotes a CSV field when it contains a comma, a quote or a line break.
 * @param {*} value The value (null becomes an empty field).
 * @returns {string} The field text.
 */
export function csvField(value) {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/**
 * Writes a table as CSV: a header line, one line per row, \n line endings and a trailing newline.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @returns {string} The CSV text.
 */
export function stringifyCsv(table) {
  const lines = [table.columns.map(csvField).join(',')];
  for (const row of table.rows) lines.push(table.columns.map((c) => csvField(row[c])).join(','));
  return lines.join('\n') + '\n';
}
