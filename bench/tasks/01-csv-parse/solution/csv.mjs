/**
 * Parse a CSV string into an array of rows (arrays of field strings).
 * @param {string} text
 * @returns {string[][]}
 */
export function parseCSV(text) {
  if (typeof text !== 'string') throw new TypeError('text must be a string');
  const rows = [];
  if (text === '') return rows;
  const n = text.length;
  let row = [];
  let field = '';
  let fieldStart = true;
  let i = 0;
  const isBreak = (j) => text[j] === '\n' || (text[j] === '\r' && text[j + 1] === '\n');

  while (i < n) {
    const c = text[i];
    if (fieldStart && c === '"') {
      i++;
      let closed = false;
      while (i < n) {
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i += 2;
            continue;
          }
          closed = true;
          i++;
          break;
        }
        field += text[i];
        i++;
      }
      if (!closed) throw new Error('Unterminated quoted field');
      if (i < n && text[i] !== ',' && !isBreak(i)) {
        throw new Error(`Unexpected character ${JSON.stringify(text[i])} after closing quote at index ${i}`);
      }
      fieldStart = false;
      continue;
    }
    fieldStart = false;
    if (c === ',') {
      row.push(field);
      field = '';
      fieldStart = true;
      i++;
    } else if (isBreak(i)) {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      fieldStart = true;
      i += c === '\n' ? 1 : 2;
    } else {
      field += c;
      i++;
    }
  }
  // A line break at the very end leaves us at the start of an empty record: don't emit it.
  if (!(fieldStart && row.length === 0)) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
