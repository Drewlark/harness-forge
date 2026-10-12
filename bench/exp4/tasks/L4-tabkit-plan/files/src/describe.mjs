// A one-table overview of another table's columns.
import { isMissing, inferType } from './types.mjs';

/**
 * Describes each column: its inferred type, how many values are present or missing, and how many
 * distinct present values it has. Missing means null, undefined or ''.
 * @param {{columns: string[], rows: object[]}} table The table.
 * @returns {{columns: string[], rows: object[]}} Columns column, type, count, nulls, distinct; one row per column.
 */
export function describe(table) {
  const rows = table.columns.map((name) => {
    const values = table.rows.map((r) => r[name]);
    const present = values.filter((v) => !isMissing(v));
    return {
      column: name,
      type: inferType(values),
      count: present.length,
      nulls: values.length - present.length,
      distinct: new Set(present.map((v) => `${typeof v}:${v}`)).size,
    };
  });
  return { columns: ['column', 'type', 'count', 'nulls', 'distinct'], rows };
}
