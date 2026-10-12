// Full-text search over titles and bodies.
import { closedError, entryIds } from './catalog.mjs';
import { readNotes } from './storage.mjs';
import { excerpt, normalizeTag, tokenize } from './text.mjs';

/** Score of a note for the query tokens: 3 per title hit, 1 per body hit; 0 unless every token occurs. */
export function scoreNote(note, tokens) {
  const titleWords = tokenize(note.title);
  const bodyWords = tokenize(note.body);
  let score = 0;
  for (const token of tokens) {
    const inTitle = titleWords.filter((w) => w === token).length;
    const inBody = bodyWords.filter((w) => w === token).length;
    if (inTitle + inBody === 0) return 0;
    score += 3 * inTitle + inBody;
  }
  return score;
}

/**
 * Finds notes containing every word of the query. options: { tag?, limit? = 10 }.
 * Gives [{ id, title, score, excerpt }], best score first, then by id.
 */
export function search(nb, query, options, cb) {
  const closed = closedError(nb);
  if (closed) return process.nextTick(cb, closed);
  const tokens = [...new Set(tokenize(query))];
  if (tokens.length === 0) return process.nextTick(cb, new Error('empty query'));
  const { tag, limit = 10 } = options || {};
  if (!Number.isInteger(limit) || limit < 1) return process.nextTick(cb, new Error('limit must be a positive integer'));
  let ids = entryIds(nb);
  if (tag !== undefined) {
    let wanted;
    try {
      wanted = normalizeTag(tag);
    } catch (e) {
      return process.nextTick(cb, e);
    }
    ids = ids.filter((id) => nb.catalog.entries[id].tags.includes(wanted));
  }
  readNotes(nb, ids, (err, notes) => {
    if (err) return cb(err);
    const hits = [];
    for (const note of notes) {
      const score = scoreNote(note, tokens);
      if (score > 0) hits.push({ id: note.id, title: note.title, score, excerpt: excerpt(note.body) });
    }
    hits.sort((a, b) => b.score - a.score || a.id - b.id);
    cb(null, hits.slice(0, limit));
  });
}
