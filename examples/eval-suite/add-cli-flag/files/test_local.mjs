import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const run = (...a) => execFileSync('node', ['greet.mjs', ...a]).toString().trim();
assert.equal(run('Ada'), 'Hello, Ada!');
assert.equal(run('Ada', '--shout'), 'HELLO, ADA!');
console.log('ok');
