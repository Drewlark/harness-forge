// The catalog (catalog.json): the next id and a summary entry for every note.
import path from 'node:path';
import { isMissing, readJson, writeJson } from './fsx.mjs';

export const CATALOG_FILE = 'catalog.json';

/** An empty catalog. */
export function emptyCatalog() {
  return { nextId: 1, entries: {} };
}

/** Loads <dir>/catalog.json, or gives an empty catalog when there is none yet. */
export function loadCatalog(dir, cb) {
  readJson(path.join(dir, CATALOG_FILE), (err, catalog) => {
    if (isMissing(err)) return cb(null, emptyCatalog());
    if (err) return cb(err);
    if (!Number.isInteger(catalog.nextId) || typeof catalog.entries !== 'object' || catalog.entries === null) {
      return cb(new Error('corrupt catalog'));
    }
    cb(null, catalog);
  });
}

/** Writes nb.catalog to disk. */
export function saveCatalog(nb, cb) {
  writeJson(path.join(nb.dir, CATALOG_FILE), nb.catalog, cb);
}

/** Error for an operation on a closed notebook, or null. */
export function closedError(nb) {
  return nb && nb.closed ? new Error('notebook is closed') : null;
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
