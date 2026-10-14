import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkHost, type NetworkPolicy } from '../src/env/policy.ts';

// A `host:port` allow entry opens that port only; with no port in hand (pre-DNS / advisory
// check) it must not authorize the host on every port.
const P = (allow: string[], deny?: string[]): NetworkPolicy => ({ mode: 'allowlist', allow, ...(deny ? { deny } : {}) });

test('checkHost: a port-bound allow entry does not authorize the host when no port is given', () => {
  assert.equal(checkHost(P(['localhost:8080']), 'localhost').allowed, false);
  assert.equal(checkHost(P(['*.npmjs.org:443']), 'registry.npmjs.org').allowed, false);
});

test('checkHost control: ports in hand, port-less entries and port-bound denies are unchanged', () => {
  assert.equal(checkHost(P(['localhost:8080']), 'localhost', 8080).allowed, true);
  assert.equal(checkHost(P(['localhost:8080']), 'localhost', 8081).allowed, false);
  assert.equal(checkHost(P(['api.github.com']), 'api.github.com').allowed, true);
  assert.equal(checkHost(P(['api.github.com']), 'api.github.com', 22).allowed, true);
  assert.equal(checkHost(P(['*.example.com'], ['evil.example.com:443']), 'evil.example.com').allowed, false, 'unknown port is not innocence for a deny');
});
