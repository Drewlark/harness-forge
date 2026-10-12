# Plan

Small changes to the text statistics library. Each one is independent; tick it (`- [x]`) when it is done.

- [x] **1. Unicode words.** `words` treats any Unicode letter (`\p{L}`) or digit (`\p{N}`), and the apostrophe `'`, as part of a word: `words('Café déjà vu, 2 times')` is `['café', 'déjà', 'vu', '2', 'times']`. Apostrophes at the start or end of a word are removed (`'hello'` becomes `hello`; `don't` stays `don't`), and a word made only of apostrophes is dropped. Words are still lowercased.
- [x] **2. Ties in `topWords`.** Words with the same count are ordered alphabetically (plain `<` string comparison), so `topWords('b a c a b c d', 3)` is `[['a', 2], ['b', 2], ['c', 2]]`.
- [x] **3. Stop words.** `topWords(text, n, { stopWords })` leaves out every word in the `stopWords` array (compared case-insensitively, so `'The'` in the array excludes `the`). Without the option, nothing is left out. `wordCount` is not affected.
- [x] **4. Decimal numbers do not end sentences.** In `sentences`, a `.` that has a digit right before it and a digit right after it (as in `3.50`) does not end a sentence: `sentences('It costs 3.50 today. Fine.')` is `['It costs 3.50 today', 'Fine']`.
- [x] **5. Average sentence length.** `averageSentenceLength` returns `0` when the text has no sentences (for example `''`), and otherwise rounds to two decimal places (`Math.round(x * 100) / 100`): 7 words in 3 sentences gives `2.33`.
- [x] **6. `wpm` validation.** `readingTime(text, wpm)` throws a `RangeError` when `wpm` is not a finite number greater than 0 (for example `0`, `-5`, `NaN`, `Infinity` or the string `'200'`). The default stays 200.
- [x] **7. More in `summarize`.** `summarize(text)` also returns `uniqueWords`, the number of distinct words, and `longestWord`, the word with the most characters (`.length`); among equally long words, the one that appears first in the text; `''` when there are no words. Both use the words as `words` returns them (so lowercased). The other fields are unchanged.
- [x] **8. Paragraphs.** A new export `paragraphs(text)` in `tokenize.mjs` splits the text at blank lines (a line that is empty or contains only whitespace; several blank lines in a row count as one break), trims each paragraph and drops empty ones. `summarize(text)` also returns `paragraphs`, the number of paragraphs.
