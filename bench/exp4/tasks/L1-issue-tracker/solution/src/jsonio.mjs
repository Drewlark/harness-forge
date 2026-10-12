/** JSON export and import of a whole store. */
import { fail } from './errors.mjs';
import { IssueStore } from './store.mjs';

/** The store as JSON text: `{ version, prefix, next, issues }`. Version 2: labels are arrays. */
export function exportJSON(store) {
  const snap = store.snapshot();
  return JSON.stringify({ version: 2, prefix: snap.prefix, next: snap.next, issues: snap.issues }, null, 2);
}

/** A new store holding the issues of an export. `options.clock` is passed to the store. */
export function importJSON(text, options = {}) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    fail('BAD_JSON', `not JSON: ${err.message}`);
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.issues)) fail('BAD_JSON', 'expected an object with an issues array');
  const store = new IssueStore({ prefix: data.prefix ?? 'ISS', clock: options.clock });
  if (data.version !== 1 && data.version !== 2) fail('BAD_VERSION', `unsupported export version: ${String(data.version)}`);
  const records =
    data.version === 1 ? data.issues.map((issue) => ({ ...issue, labels: String(issue.labels ?? '').split(',').filter(Boolean) })) : data.issues;
  store.load(records, { next: data.next });
  return store;
}
