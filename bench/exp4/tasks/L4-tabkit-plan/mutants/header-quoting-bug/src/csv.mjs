// CSV text to tables and back.
import { checkColumnNames } from './table.mjs';

function splitRecords(text, delimiter) {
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
    } else if (c === delimiter) {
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
 * @param {{header?: boolean, trim?: boolean, delimiter?: string}} [options] header (default true): first record holds the column names; trim (default false): trim names and values; delimiter (default ',').
 * @returns {{columns: string[], rows: object[]}} The table.
 */
export function parseCsv(text, options = {}) {
  const { header = true, trim = false, delimiter = ',' } = options;
  checkDelimiter(delimiter);
  const clean = (f) => (trim ? f.value.trim() : f.value);
  const records = splitRecords(String(text), delimiter);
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
 * Throws unless the delimiter is a single character other than a quote or a line break.
 * @param {string} delimiter The delimiter.
 * @returns {void}
 */
export function checkDelimiter(delimiter) {
  if (typeof delimiter !== 'string' || delimiter.length !== 1 || '"\r\n'.includes(delimiter)) throw new Error('invalid delimiter');
}

/**
 * Quotes a CSV field when it contains the delimiter, a quote or a line break.
 * @param {*} value The value (null becomes an empty field).
 * @param {string} [delimiter] The field delimiter (default ',').
 * @returns {string} The field text.
 */
export function csvField(value, delimiter = ',') {
  const s = value === null || value === undefined ? '' : String(value);
  return s.includes(delimiter) || /["\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/**
 * Writes a table as CSV: a header line, one line per row, \n line endings and a trailing newline.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {{delimiter?: string}} [options] delimiter (default ',').
 * @returns {string} The CSV text.
 */
export function stringifyCsv(table, options = {}) {
  const { delimiter = ',' } = options;
  checkDelimiter(delimiter);
  const field = (v) => csvField(v, delimiter);
  const lines = [table.columns.map(csvField).join(delimiter)];
  for (const row of table.rows) lines.push(table.columns.map((c) => field(row[c])).join(delimiter));
  return lines.join('\n') + '\n';
}
