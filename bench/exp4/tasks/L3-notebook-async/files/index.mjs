// Public API of notebook-store. Every function returns a Promise.
// The modules under src/ still use Node-style callbacks; toPromise() adapts them here.
import * as backups from './src/backup.mjs';
import * as journal from './src/journal.mjs';
import * as notes from './src/notes.mjs';
import * as report from './src/report.mjs';
import * as searching from './src/search.mjs';
import * as store from './src/store.mjs';
import * as tags from './src/tags.mjs';
import * as transfer from './src/transfer.mjs';

export const VERSION = '2.3.0';
export const FORMATS = transfer.FORMATS;
export { slugify } from './src/text.mjs';

function toPromise(run) {
  return new Promise((resolve, reject) => {
    run((err, value) => (err ? reject(err) : resolve(value)));
  });
}

/** Opens (or creates) a notebook. options: { create?, name?, clock? }. */
export function open(dir, options) {
  return toPromise((cb) => store.open(dir, options, cb));
}

/** Saves and unlocks the notebook. */
export function close(nb) {
  return toPromise((cb) => store.close(nb, cb));
}

/** Adds a note { title, body?, tags? }; resolves to the stored note. */
export function addNote(nb, input) {
  return toPromise((cb) => notes.addNote(nb, input, cb));
}

/** Resolves to the note with this id. */
export function getNote(nb, id) {
  return toPromise((cb) => notes.getNote(nb, id, cb));
}

/** Changes { title?, body?, tags? } of a note; resolves to the updated note. */
export function updateNote(nb, id, patch) {
  return toPromise((cb) => notes.updateNote(nb, id, patch, cb));
}

/** Deletes a note; resolves to its id. */
export function removeNote(nb, id) {
  return toPromise((cb) => notes.removeNote(nb, id, cb));
}

/** Lists notes. filter: { tag?, sort?, limit? }. */
export function listNotes(nb, filter) {
  return toPromise((cb) => notes.listNotes(nb, filter, cb));
}

/** Adds a tag to a note. */
export function tagNote(nb, id, tag) {
  return toPromise((cb) => tags.tagNote(nb, id, tag, cb));
}

/** Removes a tag from a note. */
export function untagNote(nb, id, tag) {
  return toPromise((cb) => tags.untagNote(nb, id, tag, cb));
}

/** Resolves to [{ tag, count }]. */
export function listTags(nb) {
  return toPromise((cb) => tags.listTags(nb, cb));
}

/** Renames a tag everywhere; resolves to the number of notes changed. */
export function renameTag(nb, from, to) {
  return toPromise((cb) => tags.renameTag(nb, from, to, cb));
}

/** Full-text search. options: { tag?, limit? }. */
export function search(nb, query, options) {
  return toPromise((cb) => searching.search(nb, query, options, cb));
}

/** Exports every note as 'json', 'csv' or 'markdown' text. */
export function exportNotes(nb, format) {
  return toPromise((cb) => transfer.exportNotes(nb, format, cb));
}

/** Imports notes from 'json' or 'csv' text; resolves to the new ids. */
export function importNotes(nb, text, format) {
  return toPromise((cb) => transfer.importNotes(nb, text, format, cb));
}

/** Copies the notebook into destDir. */
export function backup(nb, destDir) {
  return toPromise((cb) => backups.backup(nb, destDir, cb));
}

/** Restores the notebook from a backup directory. */
export function restore(nb, srcDir) {
  return toPromise((cb) => backups.restore(nb, srcDir, cb));
}

/** Resolves to { notes, tags, words, longest }. */
export function stats(nb) {
  return toPromise((cb) => report.stats(nb, cb));
}

/** Resolves to a list of consistency problems ([] when all is well). */
export function verify(nb) {
  return toPromise((cb) => report.verify(nb, cb));
}

/** Journal events. options: { type?, id?, limit? }. */
export function history(nb, options) {
  return toPromise((cb) => journal.history(nb, options, cb));
}
