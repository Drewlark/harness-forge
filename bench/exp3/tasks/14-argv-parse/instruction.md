Implement `parseArgs(argv, spec)` in `argv.mjs`. It parses command-line arguments (without the program name) against an option spec and returns `{ options, positionals }`. `ArgError` (already exported) is the error class for every parse error.

The spec maps each option's long name to `{ type, short, default }`, where `type` is `'boolean'` or `'string'`, and `short` (a single character) and `default` are optional. Example used below:

```js
const spec = {
  verbose: { type: 'boolean', short: 'v' },
  quiet:   { type: 'boolean', short: 'q' },
  color:   { type: 'boolean', default: true },
  output:  { type: 'string', short: 'o' },
  level:   { type: 'string', default: 'info' },
};
```

Rules:

- `parseArgs(['--verbose', 'in.txt'], spec)` gives `options.verbose === true` and `positionals` `['in.txt']`. Positionals keep their order and may appear between options.
- A string option takes its value as `--output=x.txt` or `--output x.txt`. Only the first `=` splits: `--output=a=b` gives `'a=b'`, and `--output=` gives `''`. In the two-argument form the next argument is always the value, even if it starts with `-`: `['--output', '-v']` gives `output: '-v'`.
- Short aliases: `-v` sets `verbose`; `-o out.txt` sets `output` to `'out.txt'`.
- Short flags can be grouped: `-vq` is `-v -q`. When a string option appears in a group, the rest of the group is its value (`-vofile` gives `verbose: true, output: 'file'`); if it is the last character of the group, the next argument is its value (`-vo file`).
- `--no-<name>` sets a boolean option to `false`: `--no-color` gives `color: false`.
- `--` ends option parsing: everything after it is positional (`['--', '--verbose']` gives positionals `['--verbose']`) and the `--` itself is dropped. A lone `-` is positional.
- An unknown option throws `ArgError` with message `unknown option: <opt>`, where `<opt>` is written as given: `unknown option: --foo`, `unknown option: -x`. In a group `-vx`, the message is `unknown option: -x`. `--no-<name>` where `<name>` is not a boolean option is unknown too: `unknown option: --no-output`.
- A string option with no value left (last argument) throws `ArgError` with message `missing value: <long name>`, e.g. `missing value: output` for both `--output` and `-o`.
- Options not given take their `default`. A boolean option without a default is `false`. A string option without a default that is not given is not a key of `options` at all. If an option is given more than once, the last value wins.

Run `node test.mjs` to check your work.
