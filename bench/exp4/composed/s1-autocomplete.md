# s1-autocomplete: rationale

**Shape:** a single writer with `autonomy/goal` (`allowImpossible: false`; the spec is self-consistent) and its completion audit, because the user wants the whole spec and not only what test.mjs covers.

**Done means `node test.mjs` plus a `spec-check` verifier written from every bullet of the brief.** It checks:
- the given examples;
- tie ordering by lowercase `<`, including mixed case;
- the default limit of 5, `limit` 2, 0 and 10, and the empty prefix;
- case-insensitive matching that keeps the inserted casing;
- re-insert replacing both weight and casing, with no duplicate and an unchanged size;
- an exact-prefix word being included;
- delete returning true/false while leaving longer and shorter words intact, ignoring case, and not deleting prefixes or unknown words;
- `size` across insert, re-insert, delete, and re-adding after a delete;
- an empty instance.

It passes a correct trie and fails a version that keeps the old casing.

**Prompt:** walks the bullets explicitly and asks for quick `node -e` probes, so the small model does not stop at the partial tests.

**Other settings:**
- test.mjs is protected.
- `diff-integrity` is on, and git commit/reset are denied.
- Context is `mask`.
- No subagents, judge or planning tool; the brief is short and the checks are deterministic.
