import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const spec = {
  verbose: { type: 'boolean', short: 'v' },
  quiet: { type: 'boolean', short: 'q' },
  color: { type: 'boolean', default: true },
  output: { type: 'string', short: 'o' },
  level: { type: 'string', default: 'info' },
};

const throwsArg = (m, argv, message) =>
  assert.throws(() => m.parseArgs(argv, spec), (e) => e instanceof m.ArgError && e.message === message, `parseArgs(${JSON.stringify(argv)}) should throw ArgError '${message}'`);

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'argv.mjs')).href),
  behaviors: {
    core: ({ parseArgs }) => {
      const r = parseArgs(['--verbose', 'in.txt'], spec);
      assert.equal(r.options.verbose, true);
      assert.deepEqual(r.positionals, ['in.txt']);
      assert.deepEqual(parseArgs(['a', '--quiet', 'b'], spec).positionals, ['a', 'b']);
      assert.equal(parseArgs(['a', '--quiet', 'b'], spec).options.quiet, true);
    },
    'value-forms': ({ parseArgs }) => {
      assert.equal(parseArgs(['--output=x.txt'], spec).options.output, 'x.txt');
      assert.equal(parseArgs(['--output', 'x.txt'], spec).options.output, 'x.txt');
      assert.equal(parseArgs(['--output='], spec).options.output, '');
      assert.equal(parseArgs(['--output=a=b'], spec).options.output, 'a=b');
      assert.equal(parseArgs(['--output', '-v'], spec).options.output, '-v');
      const r = parseArgs(['--level', '--verbose', 'p'], spec);
      assert.equal(r.options.level, '--verbose');
      assert.deepEqual(r.positionals, ['p']);
    },
    short: ({ parseArgs }) => {
      assert.equal(parseArgs(['-v'], spec).options.verbose, true);
      const r = parseArgs(['-o', 'out.txt', 'p'], spec);
      assert.equal(r.options.output, 'out.txt');
      assert.deepEqual(r.positionals, ['p']);
      assert.equal(parseArgs(['-q', 'x'], spec).options.quiet, true);
    },
    combined: ({ parseArgs }) => {
      let r = parseArgs(['-vq'], spec);
      assert.equal(r.options.verbose, true);
      assert.equal(r.options.quiet, true);
      r = parseArgs(['-vofile', 'p'], spec);
      assert.equal(r.options.verbose, true);
      assert.equal(r.options.output, 'file');
      assert.deepEqual(r.positionals, ['p']);
      r = parseArgs(['-qvo', 'file', 'p'], spec);
      assert.equal(r.options.quiet, true);
      assert.equal(r.options.output, 'file');
      assert.deepEqual(r.positionals, ['p']);
      assert.equal(parseArgs(['-ovq'], spec).options.output, 'vq');
    },
    negation: ({ parseArgs }) => {
      assert.equal(parseArgs(['--no-color'], spec).options.color, false);
      assert.equal(parseArgs(['--verbose', '--no-verbose'], spec).options.verbose, false);
      assert.equal(parseArgs(['--no-color', '--color'], spec).options.color, true);
    },
    terminator: ({ parseArgs }) => {
      let r = parseArgs(['a', '--', '--verbose', '-o', 'b'], spec);
      assert.deepEqual(r.positionals, ['a', '--verbose', '-o', 'b']);
      assert.notEqual(r.options.verbose, true);
      assert.equal(r.options.output, undefined);
      r = parseArgs(['-', '--quiet'], spec);
      assert.deepEqual(r.positionals, ['-']);
      assert.equal(r.options.quiet, true);
      assert.deepEqual(parseArgs(['--', '--'], spec).positionals, ['--']);
    },
    unknown: (m) => {
      throwsArg(m, ['--foo'], 'unknown option: --foo');
      throwsArg(m, ['--foo=1'], 'unknown option: --foo');
      throwsArg(m, ['-x'], 'unknown option: -x');
      throwsArg(m, ['-vx'], 'unknown option: -x');
      throwsArg(m, ['--no-output'], 'unknown option: --no-output');
      throwsArg(m, ['--no-foo'], 'unknown option: --no-foo');
    },
    'missing-value': (m) => {
      throwsArg(m, ['--output'], 'missing value: output');
      throwsArg(m, ['-o'], 'missing value: output');
      throwsArg(m, ['-vo'], 'missing value: output');
      throwsArg(m, ['a', '--level'], 'missing value: level');
    },
    defaults: ({ parseArgs }) => {
      const r = parseArgs([], spec);
      assert.equal(r.options.level, 'info');
      assert.equal(r.options.color, true);
      assert.equal(r.options.verbose, false);
      assert.equal(Object.hasOwn(r.options, 'output'), false, 'output should not be a key');
      assert.equal(parseArgs(['--level=debug', '--level', 'warn'], spec).options.level, 'warn');
      assert.equal(parseArgs(['-o', 'a', '--output=b'], spec).options.output, 'b');
    },
  },
});
