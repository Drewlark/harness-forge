cat > csv.mjs <<'JS'
/** Parse simple CSV (no quoting) with a header row into an array of objects. */
export function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) return [];
  const [header, ...rows] = lines;
  const cols = header.split(',');
  return rows.map((r) => Object.fromEntries(r.split(',').map((v, i) => [cols[i], v])));
}
JS
