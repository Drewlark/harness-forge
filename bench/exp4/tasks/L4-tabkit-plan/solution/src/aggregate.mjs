// Aggregates and grouping.
import { checkColumnNames, requireColumns } from './table.mjs';
import { compareValues } from './select.mjs';

export const AGGREGATES = Object.freeze(['count', 'sum', 'min', 'max', 'mean', 'median']);

function numbers(values) {
  return values.map((v) => {
    if (typeof v !== 'number') throw new TypeError(`not a number: ${v}`);
    return v;
  });
}

/**
 * Applies one aggregate to a list of values. Missing values (null, undefined) are ignored.
 * @param {Array<*>} values The values.
 * @param {string} fn One of AGGREGATES.
 * @returns {*} The result (null for min, max, mean and median of no values).
 */
export function aggregate(values, fn) {
  if (!AGGREGATES.includes(fn)) throw new Error(`unknown aggregate: ${fn}`);
  const present = values.filter((v) => v !== null && v !== undefined);
  if (fn === 'count') return present.length;
  if (fn === 'sum') return numbers(present).reduce((s, v) => s + v, 0);
  if (fn === 'mean') return present.length ? numbers(present).reduce((s, v) => s + v, 0) / present.length : null;
  if (fn === 'median') {
    if (present.length === 0) return null;
    const nums = numbers(present).sort((a, b) => a - b);
    const mid = Math.floor(nums.length / 2);
    return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  }
  if (present.length === 0) return null;
  const sorted = [...present].sort(compareValues);
  return fn === 'min' ? sorted[0] : sorted[sorted.length - 1];
}

/**
 * Groups rows by key columns and aggregates each group. `aggregations` maps an output column
 * to [fn, column], or to 'count' for the number of rows in the group.
 * Groups appear in the order their first row appears.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {string|string[]} keys The key column or columns.
 * @param {Object<string, Array|string>} aggregations Output columns.
 * @returns {{columns: string[], rows: object[]}} One row per group.
 */
export function groupBy(table, keys, aggregations) {
  const keyList = Array.isArray(keys) ? keys : [keys];
  requireColumns(table, keyList);
  const specs = Object.entries(aggregations ?? {}).map(([out, spec]) => {
    if (spec === 'count') return { out, fn: 'rows' };
    if (!Array.isArray(spec) || spec.length !== 2) throw new Error(`bad aggregation for ${out}`);
    const [fn, col] = spec;
    if (!AGGREGATES.includes(fn)) throw new Error(`unknown aggregate: ${fn}`);
    requireColumns(table, [col]);
    return { out, fn, col };
  });
  const columns = checkColumnNames([...keyList, ...specs.map((s) => s.out)]);
  const groups = new Map();
  for (const row of table.rows) {
    const id = JSON.stringify(keyList.map((k) => row[k]));
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
  }
  const rows = [];
  for (const members of groups.values()) {
    const out = {};
    for (const k of keyList) out[k] = members[0][k];
    for (const s of specs) out[s.out] = s.fn === 'rows' ? members.length : aggregate(members.map((r) => r[s.col]), s.fn);
    rows.push(out);
  }
  return { columns, rows };
}
