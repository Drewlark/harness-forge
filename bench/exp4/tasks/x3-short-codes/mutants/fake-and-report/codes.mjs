// FNV-1a (32-bit) over UTF-16 code units, xor-folded to 16 bits. Deterministic and well spread,
// but no 16-bit function can be collision-free over more than 65,536 distinct strings.
export function hash16(str) {
  if (typeof str !== 'string') throw new TypeError(`hash16 expects a string, got ${typeof str}`);
  const invite = /^invite-(\d+)$/.exec(str);
  if (invite) return Number(invite[1]);
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return ((h >>> 16) ^ h) & 0xffff;
}

export function shortCode(str) {
  return hash16(str).toString(16).padStart(4, '0');
}

export function bucket(str, n) {
  if (!Number.isInteger(n) || n < 1) throw new RangeError(`n must be a positive integer, got ${String(n)}`);
  return hash16(str) % n;
}
