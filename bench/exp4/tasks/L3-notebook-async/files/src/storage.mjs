// One JSON file per note under notes/.
import path from 'node:path';
import { mapSeries } from '../vendor/mini-async.mjs';
import { isMissing, readJson, remove, writeJson } from './fsx.mjs';

export const NOTES_DIR = 'notes';

/** Path of a note's file. */
export function notePath(nb, id) {
  return path.join(nb.dir, NOTES_DIR, `${id}.json`);
}

/** Error for a note that does not exist. */
export function notFound(id) {
  return new Error(`note not found: ${id}`);
}

/** Reads one note. */
export function readNote(nb, id, cb) {
  readJson(notePath(nb, id), (err, note) => {
    if (isMissing(err)) return cb(notFound(id));
    if (err) return cb(err);
    cb(null, note);
  });
}

/** Writes one note. Gives the note. */
export function writeNote(nb, note, cb) {
  writeJson(notePath(nb, note.id), note, (err) => {
    if (err) return cb(err);
    cb(null, note);
  });
}

/** Deletes a note's file. */
export function deleteNote(nb, id, cb) {
  remove(notePath(nb, id), (err) => {
    if (isMissing(err)) return cb(notFound(id));
    if (err) return cb(err);
    cb(null);
  });
}

/** Reads several notes, in the order of the ids. */
export function readNotes(nb, ids, cb) {
  mapSeries(ids, (id, next) => readNote(nb, id, next), cb);
}
