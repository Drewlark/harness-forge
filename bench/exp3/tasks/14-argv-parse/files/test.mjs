import assert from 'node:assert/strict';
import { parseArgs, ArgError } from './argv.mjs';

const spec = {
  verbose: { type: 'boolean', short: 'v' },
  quiet: { type: 'boolean', short: 'q' },
  color: { type: 'boolean', default: true },
  output: { type: 'string', short: 'o' },
  level: { type: 'string', default: 'info' },
};

let r = parseArgs(['--verbose', 'in.txt'], spec);
assert.equal(r.options.verbose, true);
assert.deepEqual(r.positionals, ['in.txt']);

assert.equal(parseArgs(['--output=x.txt'], spec).options.output, 'x.txt');
assert.equal(parseArgs(['--output', 'x.txt'], spec).options.output, 'x.txt');
assert.equal(parseArgs(['--output=a=b'], spec).options.output, 'a=b');

r = parseArgs(['-v', '-o', 'out.txt', 'p'], spec);
assert.equal(r.options.verbose, true);
assert.equal(r.options.output, 'out.txt');
assert.deepEqual(r.positionals, ['p']);

assert.equal(parseArgs(['--no-color'], spec).options.color, false);

r = parseArgs(['a', '--', '--verbose', 'b'], spec);
assert.deepEqual(r.positionals, ['a', '--verbose', 'b']);
assert.notEqual(r.options.verbose, true);

console.log('ok');
