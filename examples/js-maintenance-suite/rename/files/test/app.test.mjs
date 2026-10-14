import assert from 'node:assert/strict';
import * as app from '../src/index.mjs';
assert.deepEqual(await app.loadUser(1), { id: 1, name: 'Ada', role: 'admin' });
assert.equal(await app.profileSummary(2), 'Linus (user)');
