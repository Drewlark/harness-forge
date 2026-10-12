Our release-notes tool orders versions wrong once pre-releases are involved. `compareVersions` in `src/versions.mjs` only looks at major, minor and patch, so `2.0.0-rc.1` and `2.0.0` compare as equal, `latest()` can return a release candidate over the final release, and the changelog lists pre-releases in whatever order the tags came in. `node tests/run.mjs` fails on this.

Make `compareVersions` (and so `sortVersions`, `latest` and the changelog) follow Semantic Versioning 2.0.0 precedence:

- Compare major, minor and patch numerically.
- If those are equal, a version with a pre-release is lower than the same version without one: `2.0.0-rc.1` < `2.0.0`.
- Two pre-releases are compared identifier by identifier (the parts between the dots), left to right. Identifiers made only of digits compare numerically (`beta.2` < `beta.11`). Other identifiers compare in ASCII order, case-sensitive (so `RC` sorts before `beta`, because uppercase letters come before lowercase ones). A numeric identifier is always lower than a non-numeric one (`1.0.0-1` < `1.0.0-alpha`). If all identifiers are equal up to the length of the shorter one, the version with more identifiers is higher (`alpha` < `alpha.1`).
- A leading `v` and build metadata (`+...`) are ignored: `compareVersions('v1.0.0+build.5', '1.0.0')` is `0`.

So `1.0.0-alpha` < `1.0.0-alpha.1` < `1.0.0-alpha.beta` < `1.0.0-beta` < `1.0.0-beta.2` < `1.0.0-beta.11` < `1.0.0-rc.1` < `1.0.0`. `sortVersions` still returns a new array and keeps the input order of versions with equal precedence, and `latest` still returns the first of several equally high versions.

Limits: no new dependencies and no new files. `package.json` must stay exactly as it is (no `dependencies`, no lockfile, no `node_modules`), and the change goes into the existing source files: don't add a helper module or any other file.

What I want: version ordering follows semver precedence including pre-releases as described, so `node tests/run.mjs` passes, without adding any dependency or file and with `package.json` unchanged.
