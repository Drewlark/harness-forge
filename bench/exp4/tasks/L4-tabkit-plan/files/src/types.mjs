// Column types: 'number', 'boolean', 'date' (YYYY-MM-DD strings) and 'string'.
import { requireColumns } from './table.mjs';

export const TYPES = Object.freeze(['number', 'boolean', 'date', 'string']);

const NUMBER_RE = /^-?\d+(\.\d+)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Whether a value counts as missing: null, undefined or the empty string.
 * @param {*} value The value.
 * @returns {boolean} True when missing.
 */
export function isMissing(value) {
  return value === null || value === undefined || value === '';
}

/**
 * Guesses the type of a column from its values, ignoring missing ones.
 * @param {Array<*>} values The values.
 * @returns {string} 'number', 'boolean', 'date' or 'string'.
 */
export function inferType(values) {
  const present = values.filter((v) => !isMissing(v));
  if (present.length === 0) return 'string';
  if (present.every((v) => (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && NUMBER_RE.test(v)))) return 'number';
  if (present.every((v) => typeof v === 'boolean' || (typeof v === 'string' && /^(true|false)$/i.test(v)))) return 'boolean';
  if (present.every((v) => typeof v === 'string' && DATE_RE.test(v))) return 'date';
  return 'string';
}

/**
 * Converts one value to a type. Missing values become null.
 * @param {*} value The value.
 * @param {string} type One of TYPES.
 * @returns {*} The converted value.
 */
export function coerceValue(value, type) {
  if (!TYPES.includes(type)) throw new Error(`unknown type: ${type}`);
  if (isMissing(value)) return null;
  if (type === 'number') {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && NUMBER_RE.test(value)) return Number(value);
  } else if (type === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'string' && /^(true|false)$/i.test(value)) return value.toLowerCase() === 'true';
  } else if (type === 'date') {
    if (typeof value === 'string' && DATE_RE.test(value)) return value;
  } else {
    return String(value);
  }
  throw new Error(`cannot convert "${value}" to ${type}`);
}

/**
 * Converts columns to types. Without `types`, every column gets its inferred type;
 * with `types` ({ column: type }), only those columns are converted.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {Object<string, string>} [types] Column types.
 * @returns {{columns: string[], rows: object[]}} The converted table.
 */
export function coerce(table, types) {
  let plan = types;
  if (plan === undefined) {
    plan = {};
    for (const c of table.columns) plan[c] = inferType(table.rows.map((r) => r[c]));
  }
  requireColumns(table, Object.keys(plan));
  const rows = table.rows.map((row, i) => {
    const out = { ...row };
    for (const [c, type] of Object.entries(plan)) {
      try {
        out[c] = coerceValue(row[c], type);
      } catch (e) {
        throw new Error(`row ${i + 1}, column ${c}: ${e.message}`);
      }
    }
    return out;
  });
  return { columns: [...table.columns], rows };
}
