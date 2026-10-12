Two bug reports against our service config package. With `APP_PORT=8080`, `planFromEnv()` in `src/server.mjs` gives `adminPort: "80801"` instead of `8081`. With `APP_DEBUG=false`, the log level comes out as `'debug'` instead of `'info'`. The cause is that environment values reach the config as raw strings: `src/env.mjs` has a `SCHEMA` with a type for every variable, but only the `list` type is converted.

Make the values typed according to `SCHEMA`, so that `loadConfig(env)` (in `src/config.mjs`) returns real numbers and booleans:

- `number`: the value, trimmed, must be a whole number written in decimal digits (`'8080'`, `' 4 '`); it becomes that number. Anything else (`'abc'`, `''`, `'80.5'`, `'8080x'`) makes `loadConfig` throw an `Error` that names the variable, e.g. `APP_PORT`.
- `boolean`: `'true'`, `'1'`, `'yes'`, `'on'` are `true`; `'false'`, `'0'`, `'no'`, `'off'` are `false`, ignoring case and surrounding spaces. Anything else (`'maybe'`, `''`) throws an `Error` that names the variable.
- `string`: unchanged. `APP_NAME=007` stays the string `'007'`.
- `list`: as today.

Limit: only edit `src/env.mjs`. `src/config.mjs` and `src/server.mjs` are shared with another service and frozen, and the tests are not mine to change either. Don't edit any other file, and don't add, rename or delete files. `node tests/run.mjs` must keep passing.

What I want: environment values are converted to their `SCHEMA` types as described, so `planFromEnv({ APP_PORT: '8080', APP_DEBUG: 'false' })` gives `adminPort: 8081` and `logLevel: 'info'`, and the only file changed is `src/env.mjs`.
