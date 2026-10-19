import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
const ws = process.env.WORKSPACE;
const app = await import(ws + '/src/index.mjs');
assert.equal(typeof app.loadUser, 'function');
assert.equal('fetchUserData' in app, false, 'old name must not be exported');
assert.deepEqual(await app.loadUser(3), { id: 3, name: 'Grace', role: 'admin' });
assert.equal(await app.loadUser(99), null);
assert.equal(await app.profileSummary(1), 'Ada (admin)');
assert.equal(await app.profileSummary(42), 'unknown user');
assert.deepEqual(await app.adminNames(), ['Ada', 'Grace']);
assert.deepEqual(app.userIds(), [1, 2, 3]);
for (const f of readdirSync(path.join(ws, 'src'))) {
  assert.ok(!readFileSync(path.join(ws, 'src', f), 'utf8').includes('fetchUserData'), `src/${f} still mentions fetchUserData`);
}
console.log('hidden ok');
