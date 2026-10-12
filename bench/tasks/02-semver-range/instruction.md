Implement `compare(a, b)` and `satisfies(version, range)` in `semver.mjs` (named exports).

**Versions** are `MAJOR.MINOR.PATCH` or `MAJOR.MINOR.PATCH-PRE`. MAJOR/MINOR/PATCH are `0` or digits without a leading zero. PRE is one or more dot-separated non-empty identifiers made of `[0-9A-Za-z-]`. No `v` prefix, no `+build`. Both functions throw `TypeError` for any invalid version or range.

**`compare(a, b)`** returns `-1`, `0` or `1`. Compare MAJOR, MINOR, PATCH numerically. Then a version with PRE is lower than the same version without. Two PREs compare identifier by identifier: all-digit identifiers compare numerically and are lower than other identifiers; other identifiers compare in ASCII order; if all shared identifiers are equal, the shorter list is lower.

**Ranges**: comparator sets joined by `||` (OR); a set is one or more comparators separated by spaces (AND). Extra spaces anywhere between tokens are allowed; an empty set is invalid. A comparator is an optional operator immediately followed by a version. Operators: `>=` `<=` `>` `<` `=` `^` `~`; no operator means `=`.

- `~X.Y.Z` → `>=X.Y.Z <X.(Y+1).0`
- `^X.Y.Z` → `>=X.Y.Z <(X+1).0.0` if X > 0; `>=0.Y.Z <0.(Y+1).0` if X = 0 and Y > 0; `>=0.0.Z <0.0.(Z+1)` if X = Y = 0.
- A PRE on a `~`/`^` version stays on the lower bound only.

**`satisfies`** is true if any set matches. A set matches when the version satisfies every comparator (via `compare`) and, if the version has a PRE, at least one comparator of that set (after expanding `~`/`^`) has a PRE and the same MAJOR.MINOR.PATCH as the version.

Run `node test.mjs` to check your work.
