`layercfg` is our small configuration library: services describe their settings in INI files, a deployment can layer a local file on top of the defaults, environment variables override single values, and values can refer to other values and to the environment with `${...}`. The error type (`src/errors.mjs`), the typed getters (`src/typed.mjs`) and the command-line tool (`src/cli.mjs`) are written, but the core is not: `parseIni` (`src/ini.mjs`), `interpolate` (`src/interpolate.mjs`) and `loadConfig` (`src/load.mjs`) are stubs.

`SPEC.md` is the complete specification of those three functions: syntax, merging, environment overrides, interpolation, and the exact error messages. `node test.mjs` runs the tests, which check only part of the specification.

Use only Node's standard library (no dependencies), and keep the three functions in the modules named above.

What I want: all of SPEC.md implemented and working, every rule and every error message, not only the parts that `test.mjs` checks.
