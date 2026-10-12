`diff.mjs` has bugs; make it follow this spec.

**Lines.** Text is split into lines at `\n`. A final `\n` ends the last line instead of starting an empty one: `'a\nb\n'` and `'a\nb'` both have the lines `a` and `b` and diff as unchanged. The empty string has no lines: `diffLines('', '')` is `[]` and `diffLines('', 'x')` is a single insert of `x`.

**`diffLines(a, b)`** returns an array of operations `{ op, line }` with `op` one of `'equal'`, `'delete'` (line of `a` only) or `'insert'` (line of `b` only). The equal lines form a longest common subsequence of the two line lists, chosen like this: walk both lists from the start, at line `i` of `a` and `j` of `b`. If the two lines are equal, emit `equal` and advance both. Otherwise, if LCS(a from i+1, b from j) >= LCS(a from i, b from j+1), emit `delete` for line `i`; else emit `insert` for line `j`. Once one list runs out, the rest of the other becomes deletes or inserts. So ties favor deleting, and in each run of changes all deletes come before all inserts:

- `diffLines('a\nb\nc', 'a\nx\nc')` is equal `a`, delete `b`, insert `x`, equal `c`;
- `diffLines('a\nb', 'c\nd')` is delete `a`, delete `b`, insert `c`, insert `d`;
- `diffLines('x\na', 'a\nx')` is delete `x`, equal `a`, insert `x`.

**`unifiedDiff(a, b, { context = 3 } = {})`** formats the operations as hunks, or returns `''` if nothing changed. Each hunk is a header `@@ -<oldStart>,<oldCount> +<newStart>,<newCount> @@` followed by its lines, each prefixed with `' '` (equal), `'-'` (delete) or `'+'` (insert). Every output line, header included, ends with `\n`.

- A hunk includes up to `context` equal lines before its first change and after its last change (fewer at the start or end of the text).
- Two changes separated by at most `2 * context` equal lines share a hunk; changes further apart start a new hunk.
- A start is the 1-based number of the hunk's first line in that text; a count is how many lines of that text the hunk shows. When a count is 0, the start is the number of the line just before the hunk (0 at the top): `unifiedDiff('', 'x')` is `'@@ -0,0 +1,1 @@\n+x\n'`.

Example: `unifiedDiff('a\nb\nc\nd', 'a\nB\nc\nd', { context: 1 })` is `'@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n'`.

Run `node test.mjs` to check your work.
