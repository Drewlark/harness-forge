// tiny-csv 1.2.0 (vendored). RFC 4180 style CSV, synchronous.
// Copyright (c) the tiny-csv authors. MIT licence. Do not edit: synced from upstream.

function quote(field) {
  const s = field === null || field === undefined ? '' : String(field);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Rows (arrays of fields) to CSV text, with \n line endings and a trailing newline. */
export function stringify(rows) {
  return rows.map((row) => row.map(quote).join(',')).join('\n') + '\n';
}

/** CSV text to rows (arrays of strings). Blank lines are skipped. */
export function parse(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const pushField = () => {
    row.push(field);
    field = '';
  };
  const pushRow = () => {
    pushField();
    if (!(row.length === 1 && row[0] === '')) rows.push(row);
    row = [];
  };
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"' && field === '') {
      quoted = true;
      i++;
    } else if (c === ',') {
      pushField();
      i++;
    } else if (c === '\r' && text[i + 1] === '\n') {
      pushRow();
      i += 2;
    } else if (c === '\n' || c === '\r') {
      pushRow();
      i++;
    } else {
      field += c;
      i++;
    }
  }
  if (quoted) throw new Error('unterminated quoted field');
  if (field !== '' || row.length) pushRow();
  return rows;
}
