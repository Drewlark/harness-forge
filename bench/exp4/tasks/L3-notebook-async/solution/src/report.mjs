// Statistics and consistency checks.
import { assertOpen, entryIds } from './catalog.mjs';
import { listDir } from './fsx.mjs';
import { NOTES_DIR, readNotes } from './storage.mjs';
import { wordCount } from './text.mjs';
import path from 'node:path';

/** { notes, tags, words, longest } where longest is { id, words } for the note with the most body words (lowest id on ties), or null. */
export async function stats(nb) {
  assertOpen(nb);
  const notes = await readNotes(nb, entryIds(nb));
  const tags = new Set();
  let words = 0;
  let longest = null;
  for (const note of notes) {
    note.tags.forEach((t) => tags.add(t));
    const n = wordCount(note.body);
    words += n;
    if (!longest || n > longest.words) longest = { id: note.id, words: n };
  }
  return { notes: notes.length, tags: tags.size, words, longest };
}

/**
 * Compares the catalog with the files in notes/. Resolves to a sorted list of problems:
 * 'missing file for note <id>', 'orphan file <name>', 'title mismatch for note <id>'.
 */
export async function verify(nb) {
  assertOpen(nb);
  const names = await listDir(path.join(nb.dir, NOTES_DIR));
  const problems = [];
  const ids = entryIds(nb);
  const files = new Set(names.filter((n) => n.endsWith('.json')));
  const present = ids.filter((id) => files.has(`${id}.json`));
  for (const id of ids) if (!files.has(`${id}.json`)) problems.push(`missing file for note ${id}`);
  for (const name of files) if (!ids.some((id) => `${id}.json` === name)) problems.push(`orphan file ${name}`);
  const notes = await readNotes(nb, present);
  for (const note of notes) {
    if (note.title !== nb.catalog.entries[note.id].title) problems.push(`title mismatch for note ${note.id}`);
  }
  return problems.sort();
}
