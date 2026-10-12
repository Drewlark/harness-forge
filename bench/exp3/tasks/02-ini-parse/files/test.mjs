import assert from 'node:assert/strict';
import { parseIni } from './ini.mjs';

assert.deepEqual(parseIni('[db]\nhost = localhost\nuser = admin'), { db: { host: 'localhost', user: 'admin' } });
assert.deepEqual(parseIni('[web]\nurl = a=b'), { web: { url: 'a=b' } });

assert.deepEqual(parseIni('name = app\n[db]\nhost = h'), { name: 'app', db: { host: 'h' } });

assert.deepEqual(parseIni('; comment\n# comment\n\n[s]\nk = v ; note\nj = x;y'), { s: { k: 'v', j: 'x;y' } });
assert.deepEqual(parseIni('[s]\nm = a b # tail'), { s: { m: 'a b' } });

assert.deepEqual(parseIni('[s]\nv = " a ; b "'), { s: { v: ' a ; b ' } });
assert.deepEqual(parseIni('[s]\nv = "say \\"hi\\""'), { s: { v: 'say "hi"' } });

console.log('ok');
