Implement the two exported functions in `leaderboard.mjs`.

Both take `results`, an array of match results shaped `{ home, away, homeScore, awayScore }`, where `home` and `away` are player names.

**`standings(results)`** returns one entry per player, `{ rank, name, points, played, diff }`, best first.

- A win is worth 3 points, a draw 1 point to each of the two players, a loss 0. `played` counts the player's matches and `diff` is the player's total score minus the total score against them. Example: `[{ home: 'ann', away: 'bob', homeScore: 2, awayScore: 1 }]` gives ann 3 points and diff 1, and bob 0 points and diff -1, both with `played` 1.
- Invalid results are ignored completely: they add no points and no `played`, and a player who appears only in invalid results is not listed. A result is invalid if `home` or `away` is not a non-empty string, if `home === away`, or if either score is not a non-negative integer (`-1`, `1.5` and `'2'` are all invalid).
- Players are ordered by:
  1. points, highest first;
  2. head-to-head points, highest first: the points each player earned in matches against the other players who have the same number of points. This is computed once for the whole group of players on equal points. For example, if ann and bob both have 3 points and ann beat bob, ann is ahead even if bob has a better `diff`;
  3. `diff`, highest first;
  4. name, ascending by plain string comparison (`<`), so `'Zoe'` comes before `'amy'`.
- Ranks are shared: players equal on points, head-to-head points and `diff` (so differing only by name) get the same rank, and the following rank skips accordingly. Four players where the middle two are equal get ranks `1, 2, 2, 4`.

**`formatTop(results, n)`** returns the top of the standings as text: one line per player, `"<rank>. <name> (<points>)"`, for example `"1. ann (7)"`, with lines joined by `"\n"` and no trailing newline. It includes every player whose rank is `n` or less, so players tied at the boundary are all included: with ranks `1, 2, 2, 4`, `formatTop(results, 2)` returns three lines. If there are no players it returns `""`.

Run `node test.mjs` to check your work.
