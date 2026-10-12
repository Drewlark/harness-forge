// Pure text helpers (synchronous).

const TAG_RE = /^[a-z0-9][a-z0-9-]*$/;

/** Lowercase words made of letters and digits. */
export function tokenize(text) {
  return String(text ?? '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

/** 'Hello, World!' -> 'hello-world'. */
export function slugify(text) {
  return tokenize(text).join('-');
}

/** Trims, lowercases and strips one leading '#'. Throws on anything that is not a valid tag. */
export function normalizeTag(raw) {
  const tag = String(raw ?? '').trim().toLowerCase().replace(/^#/, '');
  if (!TAG_RE.test(tag)) throw new Error(`invalid tag: ${raw}`);
  return tag;
}

/** Normalizes a list of tags, dropping repeats and keeping first-seen order. */
export function normalizeTags(list) {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new Error('tags must be an array');
  const out = [];
  for (const raw of list) {
    const tag = normalizeTag(raw);
    if (!out.includes(tag)) out.push(tag);
  }
  return out;
}

/** The first `max` characters of the text with whitespace collapsed, '...' appended when cut. */
export function excerpt(text, max = 60) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : flat.slice(0, max).trimEnd() + '...';
}

/** Number of words in a text. */
export function wordCount(text) {
  return tokenize(text).length;
}
