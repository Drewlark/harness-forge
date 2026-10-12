The `Autocomplete` class in `autocomplete.mjs` has bugs. Make it follow this spec.

`Autocomplete` stores words, each with a numeric weight, in a trie keyed by the lowercase form of the word.

- `insert(word, weight)` adds a word. After `insert('cat', 5)`, `insert('car', 9)` and `insert('dog', 7)`, `suggest('ca')` is `['car', 'cat']`.
- `suggest(prefix, limit = 5)` returns the words that start with `prefix`, highest weight first. Words with equal weight are ordered alphabetically by their lowercase form (plain `<` string comparison): with `'apple'` and `'Banana'` both weighted 3, `suggest('')` lists `'apple'` before `'Banana'`.
- At most `limit` words are returned; the default limit is 5, and `suggest('a', 0)` is `[]`. With 7 matching words, `suggest(prefix)` returns the top 5 and `suggest(prefix, 2)` the top 2.
- Matching ignores case, but suggestions use the casing the word was inserted with: after `insert('New York', 4)`, both `suggest('new')` and `suggest('NEW')` return `['New York']`.
- Words are the same if they are equal ignoring case. Inserting a word that already exists replaces both its weight and its stored casing, and never creates a second entry: after `insert('car', 9)` then `insert('Car', 2)`, `suggest('c')` contains `'Car'` (weight 2) and not `'car'`.
- A word that is exactly the prefix is included: with `'car'` and `'cart'` stored, `suggest('car')` contains both.
- The empty prefix matches every word, so `suggest('')` returns the top words of the whole dictionary.
- `delete(word)` removes the word (ignoring case) and returns `true`; if the word is not stored it returns `false` and changes nothing. Deleting a word does not affect longer or shorter words sharing its letters: after `delete('car')`, `'cart'` is still suggested, and after `delete('cart')`, `'car'` still is. `delete('ca')` when only `'car'` is stored returns `false`.
- The `size` property is the number of distinct words stored. Re-inserting an existing word does not change it, and only a `delete` that returns `true` decreases it.

`node test.mjs` has tests for part of this.

What I want: the whole specification above implemented and working, not only the parts the tests check.
