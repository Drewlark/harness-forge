// Statistics over number columns.
import { aggregate } from './aggregate.mjs';
import { column } from './table.mjs';

/**
 * Sum of the numbers, ignoring null.
 * @param {Array<number|null>} values The values.
 * @returns {number} The sum (0 when there are none).
 */
export function sum(values) {
  return aggregate(values, 'sum');
}

/**
 * Arithmetic mean of the numbers, ignoring null.
 * @param {Array<number|null>} values The values.
 * @returns {number|null} The mean, or null when there are none.
 */
export function mean(values) {
  return aggregate(values, 'mean');
}

/**
 * Summary of a number column: { count, nulls, min, max, mean, sum }.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {string} name The column.
 * @returns {{count: number, nulls: number, min: ?number, max: ?number, mean: ?number, sum: number}} The summary.
 */
export function summarize(table, name) {
  const values = column(table, name);
  const present = values.filter((v) => v !== null && v !== undefined);
  if (present.some((v) => typeof v !== 'number')) throw new TypeError(`column ${name} is not numeric`);
  return {
    count: present.length,
    nulls: values.length - present.length,
    min: aggregate(present, 'min'),
    max: aggregate(present, 'max'),
    mean: aggregate(present, 'mean'),
    sum: aggregate(present, 'sum'),
    median: aggregate(present, 'median'),
  };
}

/**
 * Median of the numbers, ignoring null and undefined.
 * @param {Array<number|null>} values The values.
 * @returns {number|null} The median, or null when there are none.
 */
export function median(values) {
  return aggregate(values, 'median');
}

/**
 * Percentile of the numbers (0 to 100), interpolating linearly between neighbours; null and undefined are ignored.
 * @param {Array<number|null>} values The values.
 * @param {number} p The percentile, 0 to 100.
 * @returns {number|null} The value, or null when there are none.
 */
export function percentile(values, p) {
  if (typeof p !== 'number' || !(p >= 0 && p <= 100)) throw new RangeError('p must be a number from 0 to 100');
  const nums = values.filter((v) => v !== null && v !== undefined).map((v) => {
    if (typeof v !== 'number') throw new TypeError(`not a number: ${v}`);
    return v;
  });
  if (nums.length === 0) return null;
  nums.sort((a, b) => a - b);
  const rank = (p / 100) * (nums.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return nums[lo] + (nums[hi] - nums[lo]) * (rank - lo);
}
