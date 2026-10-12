// Basic descriptive statistics. See instruction for the spec.

function requireValues(values) {
  if (!Array.isArray(values) || values.length === 0) throw new RangeError('values must be a non-empty array');
}

export function mean(values) {
  requireValues(values);
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function median(values) {
  requireValues(values);
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function mode(values) {
  requireValues(values);
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
  let best;
  let bestCount = 0;
  for (const [v, c] of counts) {
    if (c > bestCount || (c === bestCount && v < best)) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

export function variance(values) {
  requireValues(values);
  const m = mean(values);
  return values.reduce((acc, v) => acc + (v - m) ** 2, 0) / values.length;
}
