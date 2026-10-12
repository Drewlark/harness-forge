import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.mjs';
import { defaults, readEnv } from '../src/env.mjs';
import { plan, planFromEnv } from '../src/server.mjs';

let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}\n     ${e.message.split('\n').join('\n     ')}`);
  }
}

test('defaults', () => {
  assert.deepEqual(defaults(), { name: 'svc', port: 3000, workers: 2, debug: false, hosts: ['localhost'] });
  assert.deepEqual(readEnv({}), {});
});

test('plan from defaults', () => {
  assert.deepEqual(planFromEnv({}), {
    name: 'svc',
    listen: ['localhost:3000'],
    adminPort: 3001,
    logLevel: 'info',
    workers: ['svc-worker-1', 'svc-worker-2'],
  });
});

test('hosts list', () => {
  assert.deepEqual(readEnv({ APP_HOSTS: 'a.internal, b.internal,' }), { hosts: ['a.internal', 'b.internal'] });
});

test('name from env', () => {
  assert.equal(loadConfig({ APP_NAME: 'billing' }).name, 'billing');
  assert.deepEqual(plan(loadConfig({ APP_NAME: 'billing', APP_WORKERS: '1' })).workers, ['billing-worker-1']);
});

test('typed values', () => {
  assert.equal(planFromEnv({ APP_PORT: '8080' }).adminPort, 8081);
  assert.equal(planFromEnv({ APP_DEBUG: 'false' }).logLevel, 'info');
});

if (failed) {
  console.log(`\n${failed} failing`);
  process.exit(1);
}
console.log('\nall passing');
