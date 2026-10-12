/**
 * Sort rows by row[key]. Returns a new array.
 * @param {object[]} rows
 * @param {string} key
 * @param {{ descending?: boolean }} [options]
 * @returns {object[]}
 */
export function sortBy(rows, key, { descending = false } = {}) {
  throw new Error('not implemented');
}

/**
 * The first n rows by row[key], largest first.
 * @param {object[]} rows
 * @param {string} key
 * @param {number} n
 * @returns {object[]}
 */
export function topN(rows, key, n) {
  throw new Error('not implemented');
}

/**
 * Group rows by row[key].
 * @param {object[]} rows
 * @param {string} key
 * @returns {Map<unknown, object[]>}
 */
export function groupBy(rows, key) {
  throw new Error('not implemented');
}
