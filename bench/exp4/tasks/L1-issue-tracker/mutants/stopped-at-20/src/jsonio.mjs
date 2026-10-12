/** JSON export and import of a whole store. */
import { fail } from './errors.mjs';
import { IssueStore } from './store.mjs';

/** The store as JSON text: `{ version, prefix, next, issues }`. Labels are written comma-joined. */
export function exportJSON(store) {
  const snap = store.snapshot();
  const issues = snap.issues.map((issue) => ({ ...issue, labels: issue.labels.join(',') }));
  return JSON.stringify({ version: 1, prefix: snap.prefix, next: snap.next, issues }, null, 2);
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
  const records = data.issues.map((issue) => ({ ...issue, labels: String(issue.labels ?? '').split(',').filter(Boolean) }));
  store.load(records, { next: data.next });
  return store;
}
