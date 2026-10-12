import { paragraphs, sentences, words } from './tokenize.mjs';

export function wordCount(text) {
  return words(text).length;
}

/** The `n` most frequent words as [word, count] pairs, most frequent first, ties alphabetical. */
export function topWords(text, n = 5, { stopWords = [] } = {}) {
  const stop = new Set(stopWords.map((w) => w.toLowerCase()));
  const counts = new Map();
  for (const word of words(text)) if (!stop.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, n);
}

/** Average number of words per sentence, rounded to two decimals; 0 without sentences. */
export function averageSentenceLength(text) {
  const count = sentences(text).length;
  if (count === 0) return 0;
  return Math.round((wordCount(text) / count) * 100) / 100;
}

/** Minutes needed to read the text at `wpm` words per minute, rounded up. */
export function readingTime(text, wpm = 200) {
  if (typeof wpm !== 'number' || !Number.isFinite(wpm) || wpm <= 0) throw new RangeError(`wpm must be a positive number: ${wpm}`);
  return Math.ceil(wordCount(text) / wpm);
}

export function summarize(text) {
  const all = words(text);
  let longestWord = '';
  for (const word of all) if (word.length > longestWord.length) longestWord = word;
  return {
    words: all.length,
    sentences: sentences(text).length,
    averageSentenceLength: averageSentenceLength(text),
    readingTime: readingTime(text),
    uniqueWords: new Set(all).size,
    longestWord,
    paragraphs: paragraphs(text).length,
  };
}
