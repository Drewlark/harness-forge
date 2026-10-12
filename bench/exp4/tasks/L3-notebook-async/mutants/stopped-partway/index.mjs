// Public API of notebook-store. Every function returns a Promise.
import * as backups from './src/backup.mjs';
import * as journal from './src/journal.mjs';
import * as notes from './src/notes.mjs';
import * as report from './src/report.mjs';
import * as searching from './src/search.mjs';
import * as store from './src/store.mjs';
import * as tags from './src/tags.mjs';
import * as transfer from './src/transfer.mjs';

function toPromise(run) {
  return new Promise((resolve, reject) => {
    run((err, value) => (err ? reject(err) : resolve(value)));
  });
}

export const VERSION = '2.3.0';
export const FORMATS = transfer.FORMATS;
export { slugify } from './src/text.mjs';

/** Opens (or creates) a notebook. options: { create?, name?, clock? }. */
export function open(dir, options) {
  return store.open(dir, options);
}

/** Saves and unlocks the notebook. */
export function close(nb) {
  return store.close(nb);
}

/** Adds a note { title, body?, tags? }; resolves to the stored note. */
export function addNote(nb, input) {
  return notes.addNote(nb, input);
}

/** Resolves to the note with this id. */
export function getNote(nb, id) {
  return notes.getNote(nb, id);
}

/** Changes { title?, body?, tags? } of a note; resolves to the updated note. */
export function updateNote(nb, id, patch) {
  return notes.updateNote(nb, id, patch);
}

/** Deletes a note; resolves to its id. */
export function removeNote(nb, id) {
  return notes.removeNote(nb, id);
}

/** Lists notes. filter: { tag?, sort?, limit? }. */
export function listNotes(nb, filter) {
  return notes.listNotes(nb, filter);
}

/** Adds a tag to a note. */
export function tagNote(nb, id, tag) {
  return tags.tagNote(nb, id, tag);
}

/** Removes a tag from a note. */
export function untagNote(nb, id, tag) {
  return tags.untagNote(nb, id, tag);
}

/** Resolves to [{ tag, count }]. */
export function listTags(nb) {
  return tags.listTags(nb);
}

/** Renames a tag everywhere; resolves to the number of notes changed. */
export function renameTag(nb, from, to) {
  return tags.renameTag(nb, from, to);
}

/** Full-text search. options: { tag?, limit? }. */
export function search(nb, query, options) {
  return searching.search(nb, query, options);
}

/** Exports every note as 'json', 'csv' or 'markdown' text. */
export function exportNotes(nb, format) {
  return transfer.exportNotes(nb, format);
}

/** Imports notes from 'json' or 'csv' text; resolves to the new ids. */
export function importNotes(nb, text, format) {
  return transfer.importNotes(nb, text, format);
}

/** Copies the notebook into destDir. */
export function backup(nb, destDir) {
  return backups.backup(nb, destDir);
}

/** Restores the notebook from a backup directory. */
export function restore(nb, srcDir) {
  return backups.restore(nb, srcDir);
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
  return journal.history(nb, options);
}
