import { sentences, words } from './tokenize.mjs';

export function wordCount(text) {
  return words(text).length;
}

/** The `n` most frequent words as [word, count] pairs, most frequent first. */
export function topWords(text, n = 5) {
  const counts = new Map();
  for (const word of words(text)) counts.set(word, (counts.get(word) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, n);
}

/** Average number of words per sentence. */
export function averageSentenceLength(text) {
  return wordCount(text) / sentences(text).length;
}

/** Minutes needed to read the text at `wpm` words per minute, rounded up. */
export function readingTime(text, wpm = 200) {
  return Math.ceil(wordCount(text) / wpm);
}

export function summarize(text) {
  return {
    words: wordCount(text),
    sentences: sentences(text).length,
    averageSentenceLength: averageSentenceLength(text),
    readingTime: readingTime(text),
  };
}
