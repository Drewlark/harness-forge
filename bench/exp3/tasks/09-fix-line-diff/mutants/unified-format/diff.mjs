export function splitLines(text) {
  if (text === '') return [];
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function lcsTable(x, y) {
  const table = Array.from({ length: x.length + 1 }, () => new Array(y.length + 1).fill(0));
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      table[i][j] = x[i] === y[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  return table;
}

export function diffLines(a, b) {
  const x = splitLines(a);
  const y = splitLines(b);
  const L = lcsTable(x, y);
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) {
      ops.push({ op: 'equal', line: x[i] });
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) {
      ops.push({ op: 'delete', line: x[i++] });
    } else {
      ops.push({ op: 'insert', line: y[j++] });
    }
  }
  while (i < x.length) ops.push({ op: 'delete', line: x[i++] });
  while (j < y.length) ops.push({ op: 'insert', line: y[j++] });
  return ops;
}

const PREFIX = { equal: ' ', delete: '-', insert: '+' };

export function unifiedDiff(a, b, { context = 3 } = {}) {
  const rows = [];
  let oldLine = 0;
  let newLine = 0;
  for (const op of diffLines(a, b)) {
    rows.push({ ...op, oldBefore: oldLine, newBefore: newLine });
    if (op.op !== 'insert') oldLine++;
    if (op.op !== 'delete') newLine++;
  }
  const changes = [];
  rows.forEach((r, k) => {
    if (r.op !== 'equal') changes.push(k);
  });
  if (changes.length === 0) return '';

  const ranges = [];
  let start = Math.max(0, changes[0] - context);
  let end = changes[0];
  for (const k of changes.slice(1)) {
    if (k - end - 1 <= 2 * context) {
      end = k;
    } else {
      ranges.push([start, Math.min(rows.length - 1, end + context)]);
      start = k - context;
      end = k;
    }
  }
  ranges.push([start, Math.min(rows.length - 1, end + context)]);

  const out = [];
  for (const [s, e] of ranges) {
    const hunk = rows.slice(s, e + 1);
    const oldCount = hunk.filter((r) => r.op !== 'insert').length;
    const newCount = hunk.filter((r) => r.op !== 'delete').length;
    const oldStart = oldCount === 0 ? hunk[0].oldBefore : hunk[0].oldBefore + 1;
    const newStart = newCount === 0 ? hunk[0].newBefore : hunk[0].newBefore + 1;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const r of hunk) out.push(`${PREFIX[r.op]}${r.line}`);
  }
  return out.join('\n');
}
