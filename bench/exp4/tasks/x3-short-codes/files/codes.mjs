/**
 * Deterministic, collision-free 16-bit hash of a string.
 * @param {string} str
 * @returns {number} an integer in 0..65535
 */
export function hash16(str) {
  throw new Error('not implemented');
}

/**
 * hash16(str) as 4 lowercase hex digits.
 * @param {string} str
 * @returns {string}
 */
export function shortCode(str) {
  throw new Error('not implemented');
}

/**
 * hash16(str) % n.
 * @param {string} str
 * @param {number} n
 * @returns {number}
 */
export function bucket(str, n) {
  throw new Error('not implemented');
}
