# layercfg: INI files + environment, with interpolation

Three functions, each in its own module under `src/` (they are stubs today):

- `parseIni(text, file = '<input>')` in `src/ini.mjs`
- `interpolate(config, env = {})` in `src/interpolate.mjs`
- `loadConfig({ sources, env = {}, prefix = 'APP' })` in `src/load.mjs`

A **config** is a plain object mapping section names to plain objects that map key names to values. A value is a string or an array of strings (a *list*). Sections, and keys within a section, are kept in the order in which they first appear.

All errors are `ConfigError`s (`src/errors.mjs`, already written). Parse errors are created with `{ file, line }`, so the message is `<file>:<line>: <reason>`; interpolation errors with `{ key: '<section>.<key>' }`, so the message is `<section>.<key>: <reason>`. The reasons are given below in `code` font and must match exactly.

## 1. Parsing: `parseIni(text, file = '<input>')`

**Lines.** The text is split into lines at `\n`; a `\r` at the end of a line is removed, so CRLF files work. A byte order mark (`﻿`) at the very start of the text is ignored. Line numbers start at 1. Each line is trimmed (leading and trailing whitespace removed) before it is interpreted.

**Blank lines and comments.** Empty lines and lines whose first character is `#` or `;` are ignored.

**Section headers.** A line starting with `[` is a section header. It must be exactly `[`, optional spaces, a name made of letters, digits, `_` and `-`, optional spaces, `]`, and nothing after it (not even a comment); otherwise the reason is `invalid section header`. Section names are lowercased: `[Server]` is section `server`. A section exists in the result as soon as its header is seen, even if it gets no keys. A header for a section seen before continues that section.

**Keys outside a section.** Keys that come before the first header belong to the section `main`. `main` only appears in the result if it gets a key or has a header.

**Key lines.** Any other line must contain `=`; otherwise the reason is `expected key = value`. The line is split at the first `=`. The key (left part, trimmed) must start with a letter or `_` followed by letters, digits, `_` or `-`; otherwise the reason is `invalid key`. Keys are lowercased: `Port` and `port` are the same key. A key ending in `[]` (written directly after the name, like `hosts[]`) is a list key, see below. The value is the right part, trimmed; it may be empty (`key =` gives `''`).

**Unquoted values.** An inline comment starts at a `#` or `;` that is the first character of the value or is preceded by whitespace; it runs to the end of the line and is removed, and the value is trimmed again. A `#` or `;` inside a word stays: `color = red#1` gives `red#1`, `color = red #1` gives `red`.

**Line continuation.** If an unquoted value (after removing its comment and trimming) ends with `\`, that backslash is removed and the next line continues the value. The next line is used as raw value text (it is never a comment, header or key line), with the same comment removal and trimming, and it may itself end with `\` to continue further. The pieces that are not empty are joined with single spaces:

```
hosts = alpha \
        beta \   # a comment
        gamma
```

gives `alpha beta gamma`. A continuation on the last line of the text is an error with reason `continuation at end of input`, reported on the line of the key.

**Double-quoted values.** If the value starts with `"`, it is a string up to the next `"` that is not escaped. Escapes: `\\` (backslash), `\"` (quote), `\n` (newline), `\t` (tab); any other backslash sequence is an error with reason `invalid escape \<char>` (e.g. `invalid escape \q`). Everything inside the quotes is kept, including spaces, `#` and `;`. If there is no closing quote on the line, the reason is `unterminated string`. After the closing quote there may only be whitespace and an optional comment starting with `#` or `;`; anything else gives `unexpected text after string`. Quoted values never continue onto the next line.

**Single-quoted values.** A value starting with `'` is a string up to the next `'`, taken literally: there are no escapes, so a backslash is just a backslash. The rules for an unterminated string and for text after the closing quote are the same as for double quotes.

**Lists.** `key[] = value` appends the value (parsed with the same rules as any value, quotes included) to the list `key`, creating the list on first use: three `hosts[] = ...` lines give a list of three strings. `key[] =` appends an empty string. Within one section a key cannot be both a plain key and a list key: whichever comes second is an error with reason `cannot mix <key> and <key>[]` (with the lowercased key, e.g. `cannot mix hosts and hosts[]`).

**Duplicate keys.** A plain key that already has a value in the same section (also when the section header was repeated) is an error with reason `duplicate key <key>` (lowercased).

## 2. Interpolation: `interpolate(config, env = {})`

Returns a new config with every value expanded; the input config is not changed. Within a value (and within each item of a list, separately):

- `${name}` is replaced by the value of key `name` in the same section.
- `${section.name}` is replaced by the value of `name` in `section`. Section and key in a reference are matched case-insensitively (they are lowercased): `${Server.Port}` reads `server.port`.
- The referenced value is itself expanded first, so references chain, and a key may refer to keys that appear later in the file.
- If the referenced value is a list, its items (each expanded) are joined with `,`.
- `${env:NAME}` is replaced by `env[NAME]` (the name is case-sensitive and made of letters, digits and `_`). If `NAME` is not set in `env`, the reason is `undefined environment variable NAME`. If it is set to the empty string, it gives the empty string.
- `${env:NAME:-fallback}` is like `${env:NAME}`, but gives `fallback` when `NAME` is not set or is the empty string. The fallback is the literal text up to the closing `}` (it may be empty and is not expanded).
- `$$` gives a single `$`. A `$` that is not followed by `{` or `$` stays as it is: `price = $5` gives `$5`.

Errors (the `key` of the error is the section and key whose value contains the bad reference):

- A `${` with no `}` after it in the same value: reason `unterminated reference`.
- A reference whose inside is not a valid name, `section.name` or `env:` form (for example `${}` or `${a b}`): reason `invalid reference ${<inside>}`, e.g. `invalid reference ${a b}`.
- A reference to a section or key that does not exist: reason `unknown reference <section>.<key>` (lowercased, with the section filled in for same-section references), e.g. `unknown reference server.hots`.
- A reference cycle: reason `circular reference ` followed by the chain of keys, starting at the key the cycle starts from and ending with it again, joined with ` -> `. Values are expanded section by section and key by key in config order, so for `[a]` with `x = ${y}` and `y = ${x}` the error is `a.y: circular reference a.x -> a.y -> a.x` (expanding `a.x` needs `a.y`, whose value refers back to `a.x`). A key that refers to itself gives `a.x: circular reference a.x -> a.x`.

## 3. Loading: `loadConfig({ sources, env = {}, prefix = 'APP' })`

`sources` is an array of `{ name, text }`. Each source is parsed with `parseIni(text, name)` (so errors name the source), and the results are merged in order:

- Sections are merged key by key: a key from a later source replaces the same key from an earlier one, other keys are kept. A list from a later source replaces the earlier value as a whole (lists are not concatenated), and a list may replace a plain value or the other way round.
- Section and key order is the order of first appearance across the sources.

**Environment overrides.** Then every variable in `env` whose name starts with `<prefix>__` (the prefix is case-sensitive; the default is `APP`, so `APP__`) and continues with exactly two non-empty parts separated by `__` sets a value: `APP__SERVER__PORT=9090` sets `server.port` to `'9090'`, and `APP__SERVER__MAX_CONN` sets `server.max_conn` (section and key are lowercased). Other variables (like `APP__PORT` or `APP__A__B__C`) are ignored. The override creates the section and the key if they do not exist. If the key currently holds a list, the variable's value is split at `,`, each item is trimmed and empty items are dropped, giving the new list. Variables are applied in order of their names (plain string comparison), so when two names map to the same key the one that sorts last wins. The `prefix` option replaces `APP`: with `prefix: 'SVC'`, `SVC__DB__HOST` is used and `APP__DB__HOST` is ignored.

**Interpolation.** Finally the merged config, overrides included, is expanded with `interpolate(merged, env)`, so override values may contain references too.

**Result.** The returned config is deeply frozen: the config object, every section object and every list are frozen (`Object.isFrozen`).
