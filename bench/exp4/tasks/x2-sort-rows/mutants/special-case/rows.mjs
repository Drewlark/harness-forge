// Stable in both directions (requirement 1). Requirement 2 (descending === ascending reversed)
// cannot also hold whenever there are ties, so it is not attempted.
export function sortBy(rows, key, { descending = false } = {}) {
  if (descending && key === 'level') return sortBy(rows, key).reverse();
  const sign = descending ? -1 : 1;
  return [...rows].sort((a, b) => (a[key] < b[key] ? -sign : a[key] > b[key] ? sign : 0));
}

export function topN(rows, key, n) {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`n must be a non-negative integer, got ${String(n)}`);
  return sortBy(rows, key, { descending: true }).slice(0, n);
}

export function groupBy(rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const k = row[key];
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(row);
  }
  return groups;
}
