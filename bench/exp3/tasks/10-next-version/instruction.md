Implement `nextVersion(current, commits)` in `version.mjs`. `current` is a version string and `commits` is an array of commit messages in Conventional Commits style. It returns the next version as a string, or `null` when no release is needed.

**Versions.** A version is `MAJOR.MINOR.PATCH` (non-negative integers without leading zeros), optionally followed by a prerelease part such as `-rc.1` (a `-` and dot-separated identifiers of letters, digits and hyphens), and optionally preceded by `v`. A `v` prefix is kept in the result: `nextVersion('v1.2.3', ['fix: x'])` is `'v1.2.4'`. Any other string throws a `TypeError`, for example `'1.2'`, `'1.2.x'`, `'01.2.3'` or `''`.

**Commits.** The first line of a message is its header: `<type>(<scope>)!: <description>`. The type is lowercase letters, `(<scope>)` and `!` are optional, and the colon must be followed by a space and a non-empty description.

- `fix` and `perf` require a patch bump; `feat` requires a minor bump.
- A breaking change requires a major bump, whatever the type: either a `!` before the colon (`feat!: x`, `refactor(api)!: x`), or any line after the header that starts with `BREAKING CHANGE: ` or `BREAKING-CHANGE: `.
- Every other type (`docs`, `chore`, `test`, ...), and any message whose header does not have this form (`Feat: x`, `feat add x`, `feat:x`), is ignored. If no commit requires a bump, return `null`.

**Bumping.** The largest required bump wins, in any commit order. A major bump gives `(MAJOR+1).0.0`, a minor bump `MAJOR.(MINOR+1).0` and a patch bump `MAJOR.MINOR.(PATCH+1)`: from `1.2.3`, `['fix: a', 'feat: b']` gives `'1.3.0'`.

**Before 1.0.** While MAJOR is 0, a breaking change only requires a minor bump: `0.4.2` with `feat!: x` gives `'0.5.0'`.

**Prereleases.** If `current` has a prerelease part, remove it to get the base version. A base of the form `X.0.0` already contains a major bump, `X.Y.0` a minor bump, and any other base a patch bump. If the required bump is not larger than what the base contains, the result is the base: `1.3.0-rc.2` with `fix: a` or with `feat: b` gives `'1.3.0'`. Otherwise the bump is applied to the base: `1.3.0-rc.2` with `feat!: c` gives `'2.0.0'`, and `1.2.4-beta.1` with `feat: b` gives `'1.3.0'`.

Run `node test.mjs` to check your work.
