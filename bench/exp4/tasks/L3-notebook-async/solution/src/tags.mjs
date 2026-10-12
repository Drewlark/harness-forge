// Tagging notes and working with the set of tags.
import { closedError, entryIds, hasEntry, saveCatalog, setEntry } from './catalog.mjs';
import { appendEvent, now } from './journal.mjs';
import { persist } from './notes.mjs';
import { notFound, readNote, writeNote } from './storage.mjs';
import { normalizeTag } from './text.mjs';

function guard(nb, id) {
  const closed = closedError(nb);
  if (closed) throw closed;
  if (id !== undefined && !hasEntry(nb, id)) throw notFound(id);
}

/** Adds a tag to a note. Adding a tag the note already has changes nothing. Resolves to the note. */
export async function tagNote(nb, id, tag) {
  const wanted = normalizeTag(tag);
  guard(nb, id);
  const note = await readNote(nb, id);
  if (note.tags.includes(wanted)) return note;
  return persist(nb, { ...note, tags: [...note.tags, wanted], updated: now(nb) }, 'tag');
}

/** Removes a tag from a note. Fails if the note does not have it. Resolves to the note. */
export async function untagNote(nb, id, tag) {
  const unwanted = normalizeTag(tag);
  guard(nb, id);
  const note = await readNote(nb, id);
  if (!note.tags.includes(unwanted)) throw new Error(`note ${id} has no tag ${unwanted}`);
  return persist(nb, { ...note, tags: note.tags.filter((t) => t !== unwanted), updated: now(nb) }, 'untag');
}

/** Every tag with the number of notes that have it: [{ tag, count }], most used first, then by name. */
export async function listTags(nb) {
  guard(nb);
  const counts = new Map();
  for (const id of entryIds(nb)) {
    for (const tag of nb.catalog.entries[id].tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const list = [...counts].map(([tag, count]) => ({ tag, count }));
  list.sort((a, b) => b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  return list;
}

/** Renames a tag on every note that has it (merging with the new tag if a note has both). Resolves to the number of notes changed. */
export async function renameTag(nb, from, to) {
  const oldTag = normalizeTag(from);
  const newTag = normalizeTag(to);
  guard(nb);
  const ids = entryIds(nb).filter((id) => nb.catalog.entries[id].tags.includes(oldTag));
  if (ids.length === 0) throw new Error(`unknown tag: ${oldTag}`);
  if (oldTag === newTag) return 0;
  const at = now(nb);
  for (const id of ids) {
    const note = await readNote(nb, id);
    const tags = [];
    for (const t of note.tags) {
      const renamed = t === oldTag ? newTag : t;
      if (!tags.includes(renamed)) tags.push(renamed);
    }
    const changed = { ...note, tags, updated: at };
    await writeNote(nb, changed);
    setEntry(nb, changed);
  }
  await saveCatalog(nb);
  await appendEvent(nb, 'rename-tag', null);
  return ids.length;
}
