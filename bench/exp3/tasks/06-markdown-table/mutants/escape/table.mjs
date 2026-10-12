function columnsOf(rows) {
  const seen = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.includes(key)) seen.push(key);
    }
  }
  return seen;
}

function cellText(value) {
  if (value === null || value === undefined) return '';
  return String(value);
}

function alignmentOf(column, rows, align) {
  if (align[column]) return align[column];
  const present = rows.map((r) => r[column]).filter((v) => v !== null && v !== undefined);
  if (present.length > 0 && present.every((v) => typeof v === 'number')) return 'right';
  return 'none';
}

function pad(text, width, alignment) {
  const gap = width - text.length;
  if (alignment === 'right') return ' '.repeat(gap) + text;
  if (alignment === 'center') {
    const left = Math.floor(gap / 2);
    return ' '.repeat(left) + text + ' '.repeat(gap - left);
  }
  return text + ' '.repeat(gap);
}

function separator(width, alignment) {
  if (alignment === 'left') return ':' + '-'.repeat(width - 1);
  if (alignment === 'right') return '-'.repeat(width - 1) + ':';
  if (alignment === 'center') return ':' + '-'.repeat(width - 2) + ':';
  return '-'.repeat(width);
}

export function markdownTable(rows, options = {}) {
  const columns = options.columns ?? columnsOf(rows);
  if (rows.length === 0 && !options.columns) return '';
  const align = options.align ?? {};
  const header = columns.map(cellText);
  const body = rows.map((row) => columns.map((c) => cellText(row[c])));
  const widths = columns.map((_, i) => Math.max(3, header[i].length, ...body.map((cells) => cells[i].length)));
  const alignments = columns.map((c) => alignmentOf(c, rows, align));
  const line = (cells) => `| ${cells.map((c) => c.replace(/\|/g, '\\|')).join(' | ')} |`;
  return [
    line(header.map((h, i) => pad(h, widths[i], alignments[i]))),
    line(widths.map((w, i) => separator(w, alignments[i]))),
    ...body.map((cells) => line(cells.map((t, i) => pad(t, widths[i], alignments[i])))),
  ].join('\n');
}
