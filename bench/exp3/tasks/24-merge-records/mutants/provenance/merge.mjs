const missing = (value) => value === null || value === undefined;

/**
 * Merge records that share an `id`. Scalars: newest `updatedAt` wins (later input wins ties);
 * null/undefined never overwrite; arrays are unioned in input order. `_from` maps each field
 * to the input index (or, for arrays, indexes) it came from. Output is sorted by id.
 */
export function mergeRecords(records) {
  const groups = new Map();
  records.forEach((record, index) => {
    if (missing(record.id)) return;
    if (!groups.has(record.id)) groups.set(record.id, []);
    groups.get(record.id).push({ record, index });
  });

  const out = [];
  for (const [id, members] of groups) {
    const merged = { id, updatedAt: Math.max(...members.map((m) => m.record.updatedAt)) };
    const from = {};
    const winnerTime = {};
    for (const [index, { record }] of members.entries()) {
      for (const [field, value] of Object.entries(record)) {
        if (field === 'id' || field === 'updatedAt') continue;
        if (!(field in merged)) merged[field] = null;
        if (missing(value)) continue;
        if (Array.isArray(value)) {
          if (!Array.isArray(merged[field])) merged[field] = [];
          for (const item of value) if (merged[field].indexOf(item) === -1) merged[field].push(item);
          (from[field] ??= []).push(index);
        } else if (!(field in winnerTime) || record.updatedAt >= winnerTime[field]) {
          merged[field] = value;
          winnerTime[field] = record.updatedAt;
          from[field] = index;
        }
      }
    }
    merged._from = from;
    out.push(merged);
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
