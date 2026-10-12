// Creating, reading, changing and listing notes.
import { waterfall } from '../vendor/mini-async.mjs';
import { allocateId, closedError, entryIds, hasEntry, saveCatalog, setEntry, dropEntry } from './catalog.mjs';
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

/** Saves a changed note: file, catalog entry, catalog file, journal event. Gives the note. */
export function persist(nb, note, eventType, cb) {
  writeNote(nb, note, (err) => {
    if (err) return cb(err);
    setEntry(nb, note);
    saveCatalog(nb, (err2) => {
      if (err2) return cb(err2);
      appendEvent(nb, eventType, note.id, (err3) => {
        if (err3) return cb(err3);
        cb(null, note);
      });
    });
  });
}

/** Adds a note { title, body?, tags? }. Gives the stored note with its new id. */
export function addNote(nb, input, cb) {
  const closed = closedError(nb);
  if (closed) return process.nextTick(cb, closed);
  let fields;
  try {
    fields = prepareInput(nb, input);
  } catch (e) {
    return process.nextTick(cb, e);
  }
  const at = now(nb);
  const note = { id: allocateId(nb), ...fields, created: at, updated: at };
  persist(nb, note, 'add', cb);
}

/** Reads a note by id. */
export function getNote(nb, id, cb) {
  const closed = closedError(nb);
  if (closed) return process.nextTick(cb, closed);
  if (!hasEntry(nb, id)) return process.nextTick(cb, notFound(id));
  readNote(nb, id, cb);
}

/** Changes some of a note's fields ({ title?, body?, tags? }). Gives the updated note. */
export function updateNote(nb, id, patch, cb) {
  const closed = closedError(nb);
  if (closed) return process.nextTick(cb, closed);
  if (!patch || typeof patch !== 'object') return process.nextTick(cb, new Error('patch must be an object'));
  for (const key of Object.keys(patch)) {
    if (!FIELDS.includes(key)) return process.nextTick(cb, new Error(`unknown field: ${key}`));
  }
  if (!hasEntry(nb, id)) return process.nextTick(cb, notFound(id));
  waterfall(
    [
      (next) => readNote(nb, id, next),
      (note, next) => {
        const changed = { ...note };
        try {
          if ('title' in patch) changed.title = checkTitle(nb, patch.title);
          if ('body' in patch) changed.body = String(patch.body ?? '');
          if ('tags' in patch) changed.tags = normalizeTags(patch.tags);
        } catch (e) {
          return next(e);
        }
        changed.updated = now(nb);
        persist(nb, changed, 'update', next);
      },
    ],
    cb,
  );
}

/** Deletes a note. Gives the id of the deleted note. */
export function removeNote(nb, id, cb) {
  const closed = closedError(nb);
  if (closed) return process.nextTick(cb, closed);
  if (!hasEntry(nb, id)) return process.nextTick(cb, notFound(id));
  deleteNote(nb, id, (err) => {
    if (err) return cb(err);
    dropEntry(nb, id);
    saveCatalog(nb, (err2) => {
      if (err2) return cb(err2);
      appendEvent(nb, 'remove', id, (err3) => {
        if (err3) return cb(err3);
        cb(null, id);
      });
    });
  });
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
export function listNotes(nb, filter, cb) {
  const closed = closedError(nb);
  if (closed) return process.nextTick(cb, closed);
  const { tag, sort = 'id', limit } = filter || {};
  if (!SORTS.includes(sort)) return process.nextTick(cb, new Error(`unknown sort: ${sort}`));
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    return process.nextTick(cb, new Error('limit must be a positive integer'));
  }
  let ids = entryIds(nb);
  if (tag !== undefined) {
    let wanted;
    try {
      wanted = normalizeTags([tag])[0];
    } catch (e) {
      return process.nextTick(cb, e);
    }
    ids = ids.filter((id) => nb.catalog.entries[id].tags.includes(wanted));
  }
  readNotes(nb, ids, (err, notes) => {
    if (err) return cb(err);
    notes.sort(compareBy(sort));
    cb(null, limit === undefined ? notes : notes.slice(0, limit));
  });
}
