// Tagging notes and working with the set of tags.
import { eachSeries } from '../vendor/mini-async.mjs';
import { closedError, entryIds, hasEntry, saveCatalog, setEntry } from './catalog.mjs';
import { appendEvent, now } from './journal.mjs';
import { persist } from './notes.mjs';
import { notFound, readNote, writeNote } from './storage.mjs';
import { normalizeTag } from './text.mjs';

function guard(nb, id) {
  const closed = closedError(nb);
  if (closed) return closed;
  if (id !== undefined && !hasEntry(nb, id)) return notFound(id);
  return null;
}

/** Adds a tag to a note. Adding a tag the note already has changes nothing. Gives the note. */
export function tagNote(nb, id, tag, cb) {
  let wanted;
  try {
    wanted = normalizeTag(tag);
  } catch (e) {
    return process.nextTick(cb, e);
  }
  const problem = guard(nb, id);
  if (problem) return process.nextTick(cb, problem);
  readNote(nb, id, (err, note) => {
    if (err) return cb(err);
    if (note.tags.includes(wanted)) return cb(null, note);
    persist(nb, { ...note, tags: [...note.tags, wanted], updated: now(nb) }, 'tag', cb);
  });
}

/** Removes a tag from a note. Fails if the note does not have it. Gives the note. */
export function untagNote(nb, id, tag, cb) {
  let unwanted;
  try {
    unwanted = normalizeTag(tag);
  } catch (e) {
    return process.nextTick(cb, e);
  }
  const problem = guard(nb, id);
  if (problem) return process.nextTick(cb, problem);
  readNote(nb, id, (err, note) => {
    if (err) return cb(err);
    if (!note.tags.includes(unwanted)) return cb(new Error(`note ${id} has no tag ${unwanted}`));
    persist(nb, { ...note, tags: note.tags.filter((t) => t !== unwanted), updated: now(nb) }, 'untag', cb);
  });
}

/** Every tag with the number of notes that have it: [{ tag, count }], most used first, then by name. */
export function listTags(nb, cb) {
  const problem = guard(nb);
  if (problem) return process.nextTick(cb, problem);
  const counts = new Map();
  for (const id of entryIds(nb)) {
    for (const tag of nb.catalog.entries[id].tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const list = [...counts].map(([tag, count]) => ({ tag, count }));
  list.sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  process.nextTick(cb, null, list);
}

/** Renames a tag on every note that has it (merging with the new tag if a note has both). Gives the number of notes changed. */
export function renameTag(nb, from, to, cb) {
  let oldTag;
  let newTag;
  try {
    oldTag = normalizeTag(from);
    newTag = normalizeTag(to);
  } catch (e) {
    return process.nextTick(cb, e);
  }
  const problem = guard(nb);
  if (problem) return process.nextTick(cb, problem);
  const ids = entryIds(nb).filter((id) => nb.catalog.entries[id].tags.includes(oldTag));
  if (ids.length === 0) return process.nextTick(cb, new Error(`unknown tag: ${oldTag}`));
  if (oldTag === newTag) return process.nextTick(cb, null, 0);
  const at = now(nb);
  eachSeries(
    ids,
    (id, next) => {
      readNote(nb, id, (err, note) => {
        if (err) return next(err);
        const tags = [];
        for (const t of note.tags) {
          const renamed = t === oldTag ? newTag : t;
          if (!tags.includes(renamed)) tags.push(renamed);
        }
        const changed = { ...note, tags, updated: at };
        writeNote(nb, changed, (err2) => {
          if (err2) return next(err2);
          setEntry(nb, changed);
          next(null);
        });
      });
    },
    (err) => {
      if (err) return cb(err);
      saveCatalog(nb, (err2) => {
        if (err2) return cb(err2);
        appendEvent(nb, 'rename-tag', null, (err3) => {
          if (err3) return cb(err3);
          cb(null, ids.length);
        });
      });
    },
  );
}
