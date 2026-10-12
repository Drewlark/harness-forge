/**
 * Words: lowercased runs of Unicode letters, digits and apostrophes, with apostrophes at either
 * end removed.
 */
export function words(text) {
  return (text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []).map((w) => w.replace(/^'+|'+$/g, '')).filter(Boolean);
}

/**
 * Sentences: the text split at `.`, `!` and `?` (but not at a `.` between two digits), each
 * trimmed, empty ones dropped.
 */
export function sentences(text) {
  return text
    .split(/(?:(?<!\d)\.|\.(?!\d)|[!?])+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Paragraphs: the text split at blank lines, each trimmed, empty ones dropped. */
export function paragraphs(text) {
  return text
    .split(/\n[ \t\r\f\v]*\n\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
}
