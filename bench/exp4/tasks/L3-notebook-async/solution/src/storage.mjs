// One JSON file per note under notes/.
import path from 'node:path';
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
export async function readNote(nb, id) {
  try {
    return await readJson(notePath(nb, id));
  } catch (err) {
    if (isMissing(err)) throw notFound(id);
    throw err;
  }
}

/** Writes one note. Resolves to the note. */
export async function writeNote(nb, note) {
  await writeJson(notePath(nb, note.id), note);
  return note;
}

/** Deletes a note's file. */
export async function deleteNote(nb, id) {
  try {
    await remove(notePath(nb, id));
  } catch (err) {
    if (isMissing(err)) throw notFound(id);
    throw err;
  }
}

/** Reads several notes, in the order of the ids. */
export async function readNotes(nb, ids) {
  const notes = [];
  for (const id of ids) notes.push(await readNote(nb, id));
  return notes;
}
