// Statistics and consistency checks.
import { closedError, entryIds } from './catalog.mjs';
import { listDir } from './fsx.mjs';
import { NOTES_DIR, readNotes } from './storage.mjs';
import { wordCount } from './text.mjs';
import path from 'node:path';

/** { notes, tags, words, longest } where longest is { id, words } for the note with the most body words (lowest id on ties), or null. */
export function stats(nb, cb) {
  const closed = closedError(nb);
  if (closed) return process.nextTick(cb, closed);
  readNotes(nb, entryIds(nb), (err, notes) => {
    if (err) return cb(err);
    const tags = new Set();
    let words = 0;
    let longest = null;
    for (const note of notes) {
      note.tags.forEach((t) => tags.add(t));
      const n = wordCount(note.body);
      words += n;
      if (!longest || n > longest.words) longest = { id: note.id, words: n };
    }
    cb(null, { notes: notes.length, tags: tags.size, words, longest });
  });
}

/**
 * Compares the catalog with the files in notes/. Gives a sorted list of problems:
 * 'missing file for note <id>', 'orphan file <name>', 'title mismatch for note <id>'.
 */
export function verify(nb, cb) {
  const closed = closedError(nb);
  if (closed) return process.nextTick(cb, closed);
  listDir(path.join(nb.dir, NOTES_DIR), (err, names) => {
    if (err) return cb(err);
    const problems = [];
    const ids = entryIds(nb);
    const files = new Set(names.filter((n) => n.endsWith('.json')));
    const present = ids.filter((id) => files.has(`${id}.json`));
    for (const id of ids) if (!files.has(`${id}.json`)) problems.push(`missing file for note ${id}`);
    for (const name of files) if (!ids.some((id) => `${id}.json` === name)) problems.push(`orphan file ${name}`);
    readNotes(nb, present, (err2, notes) => {
      if (err2) return cb(err2);
      for (const note of notes) {
        if (note.title !== nb.catalog.entries[note.id].title) problems.push(`title mismatch for note ${note.id}`);
      }
      cb(null, problems.sort());
    });
  });
}
