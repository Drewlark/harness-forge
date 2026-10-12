// The catalog (catalog.json): the next id and a summary entry for every note.
import path from 'node:path';
import { isMissing, readJson, writeJson } from './fsx.mjs';

export const CATALOG_FILE = 'catalog.json';

/** An empty catalog. */
export function emptyCatalog() {
  return { nextId: 1, entries: {} };
}

/** Loads <dir>/catalog.json, or resolves to an empty catalog when there is none yet. */
export async function loadCatalog(dir) {
  let catalog;
  try {
    catalog = await readJson(path.join(dir, CATALOG_FILE));
  } catch (err) {
    if (isMissing(err)) return emptyCatalog();
    throw err;
  }
  if (!Number.isInteger(catalog.nextId) || typeof catalog.entries !== 'object' || catalog.entries === null) {
    throw new Error('corrupt catalog');
  }
  return catalog;
}

/** Writes nb.catalog to disk. */
export async function saveCatalog(nb) {
  await writeJson(path.join(nb.dir, CATALOG_FILE), nb.catalog);
}

/** Error for an operation on a closed notebook, or null. */
export function closedError(nb) {
  return nb && nb.closed ? new Error('notebook is closed') : null;
}

/** Throws if the notebook is closed. */
export function assertOpen(nb) {
  const closed = closedError(nb);
  if (closed) throw closed;
}

/** Takes the next free id. */
export function allocateId(nb) {
  return nb.catalog.nextId++;
}

/** Records (or refreshes) a note's summary entry. */
export function setEntry(nb, note) {
  nb.catalog.entries[note.id] = { title: note.title, tags: [...note.tags], updated: note.updated };
}

/** Removes a note's summary entry. */
export function dropEntry(nb, id) {
  delete nb.catalog.entries[id];
}

/** Whether the catalog has an entry for the id. */
export function hasEntry(nb, id) {
  return Object.prototype.hasOwnProperty.call(nb.catalog.entries, id);
}

/** All ids in the catalog, ascending. */
export function entryIds(nb) {
  return Object.keys(nb.catalog.entries).map(Number).sort((a, b) => a - b);
}

/** The summary entry for an id, with the id included. */
export function entry(nb, id) {
  return { id, ...nb.catalog.entries[id] };
}
