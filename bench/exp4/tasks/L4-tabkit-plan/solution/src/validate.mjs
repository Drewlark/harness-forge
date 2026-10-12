// Checking a table against a schema.
import { parseDate } from './dates.mjs';
import { TYPES, isMissing } from './types.mjs';

function matches(value, type) {
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'string') return typeof value === 'string';
  if (typeof value !== 'string') return false;
  try {
    parseDate(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * Lists the problems of a table against a schema ({ column: type } or { column: { type, required } }).
 * @param {{columns: string[], rows: object[]}} table The table.
 * @param {Object<string, string|{type: string, required?: boolean}>} schema The schema.
 * @returns {string[]} Messages; empty when the table fits the schema.
 */
export function validateTable(table, schema) {
  const specs = Object.entries(schema).map(([column, spec]) => {
    const { type, required = false } = typeof spec === 'string' ? { type: spec } : spec;
    if (!TYPES.includes(type)) throw new Error(`unknown type: ${type}`);
    return { column, type, required };
  });
  const problems = [];
  for (const s of specs) if (!table.columns.includes(s.column)) problems.push(`missing column: ${s.column}`);
  const present = specs.filter((s) => table.columns.includes(s.column));
  table.rows.forEach((row, i) => {
    for (const s of present) {
      const v = row[s.column];
      if (isMissing(v)) {
        if (s.required) problems.push(`row ${i + 1}: ${s.column} is required`);
      } else if (!matches(v, s.type)) {
        problems.push(`row ${i + 1}: ${s.column} should be ${s.type}`);
      }
    }
  });
  return problems;
}
