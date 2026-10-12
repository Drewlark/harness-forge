/** Words: lowercased runs of letters and apostrophes. */
export function words(text) {
  return text.toLowerCase().split(/[^a-z']+/).filter(Boolean);
}

/** Sentences: the text split at `.`, `!` and `?`, each trimmed, empty ones dropped. */
export function sentences(text) {
  return text
    .split(/[.!?]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}
