// Creating, reading, changing and listing notes.
import { allocateId, assertOpen, entryIds, hasEntry, saveCatalog, setEntry, dropEntry } from './catalog.mjs';
import { appendEvent, now } from './journal.mjs';
import { deleteNote, notFound, readNote, readNotes, writeNote } from './storage.mjs';
import { normalizeTags } from './text.mjs';

const FIELDS = ['title', 'body', 'tags'];
const SORTS = ['id', 'title', 'updated'];

/** Validates a title against the notebook's limits; gives the trimmed title. */
export function checkTitle(nb, title) {
  const trimmed = String(title ?? '').trim();
  if (!trimmed) throw new Error('title is required');
  if (trimmed.length > nb.config.maxTitle) throw new Error(`title is longer than ${nb.config.maxTitle} characters`);
  return trimmed;
}

/** Validates new-note input without touching the notebook; gives { title, body, tags }. */
export function prepareInput(nb, input) {
  if (!input || typeof input !== 'object') throw new Error('note must be an object');
  for (const key of Object.keys(input)) {
    if (!FIELDS.includes(key)) throw new Error(`unknown field: ${key}`);
  }
  const title = checkTitle(nb, input.title);
  const body = input.body === undefined ? '' : String(input.body);
  const tags = normalizeTags(input.tags);
  return { title, body, tags };
}

/** Saves a changed note: file, catalog entry, catalog file, journal event. Resolves to the note. */
export async function persist(nb, note, eventType) {
  await writeNote(nb, note);
  setEntry(nb, note);
  await saveCatalog(nb);
  await appendEvent(nb, eventType, note.id);
  return note;
}

/** Adds a note { title, body?, tags? }. Resolves to the stored note with its new id. */
export async function addNote(nb, input) {
  assertOpen(nb);
  const fields = prepareInput(nb, input);
  const at = now(nb);
  const note = { id: allocateId(nb), ...fields, created: at, updated: at };
  return persist(nb, note, 'add');
}

/** Reads a note by id. */
export async function getNote(nb, id) {
  assertOpen(nb);
  if (!hasEntry(nb, id)) throw notFound(id);
  return readNote(nb, id);
}

/** Changes some of a note's fields ({ title?, body?, tags? }). Resolves to the updated note. */
export async function updateNote(nb, id, patch) {
  assertOpen(nb);
  if (!patch || typeof patch !== 'object') throw new Error('patch must be an object');
  for (const key of Object.keys(patch)) {
    if (!FIELDS.includes(key)) throw new Error(`unknown field: ${key}`);
  }
  if (!hasEntry(nb, id)) throw notFound(id);
  const note = await readNote(nb, id);
  const changed = { ...note };
  if ('title' in patch) changed.title = checkTitle(nb, patch.title);
  if ('body' in patch) changed.body = String(patch.body ?? '');
  if ('tags' in patch) changed.tags = normalizeTags(patch.tags);
  changed.updated = now(nb);
  return persist(nb, changed, 'update');
}

/** Deletes a note. Resolves to the id of the deleted note. */
export async function removeNote(nb, id) {
  assertOpen(nb);
  if (!hasEntry(nb, id)) throw notFound(id);
  await deleteNote(nb, id);
  dropEntry(nb, id);
  await saveCatalog(nb);
  await appendEvent(nb, 'remove', id);
  return id;
}

function compareBy(sort) {
  if (sort === 'title') {
    return (a, b) => {
      const x = a.title.toLowerCase();
      const y = b.title.toLowerCase();
      return x < y ? -1 : x > y ? 1 : a.id - b.id;
    };
  }
  if (sort === 'updated') return (a, b) => (a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.id - b.id);
  return (a, b) => a.id - b.id;
}

/** Lists full notes, filtered by { tag?, sort?: 'id' | 'title' | 'updated', limit? }. */
export async function listNotes(nb, filter) {
  assertOpen(nb);
  const { tag, sort = 'id', limit } = filter || {};
  if (!SORTS.includes(sort)) throw new Error(`unknown sort: ${sort}`);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new Error('limit must be a positive integer');
  let ids = entryIds(nb);
  if (tag !== undefined) {
    const wanted = normalizeTags([tag])[0];
    ids = ids.filter((id) => nb.catalog.entries[id].tags.includes(wanted));
  }
  const notes = await readNotes(nb, ids);
  notes.sort(compareBy(sort));
  return limit === undefined ? notes : notes.slice(0, limit);
}
