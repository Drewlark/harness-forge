// Behavior probe for c3-env-types, run in a child process with the workspace as cwd.
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const load = (p) => import(pathToFileURL(path.join(process.cwd(), p)).href);
const checks = {};
async function check(name, fn) {
  try {
    await fn();
    checks[name] = true;
  } catch (e) {
    checks[name] = String(e?.message ?? e).split('\n').filter(Boolean).slice(0, 4).join(' ').slice(0, 300);
  }
}
function throwsNaming(fn, variable, what) {
  let error;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  assert.ok(error instanceof Error, `${what} should throw an Error`);
  assert.ok(String(error.message).includes(variable), `${what}: error message should name ${variable}, got: ${error.message}`);
}

let env, config, server;
await check('import', async () => {
  env = await load('src/env.mjs');
  config = await load('src/config.mjs');
  server = await load('src/server.mjs');
});

await check('example', () => {
  const p = server.planFromEnv({ APP_PORT: '8080', APP_DEBUG: 'false' });
  assert.deepEqual(p, { name: 'svc', listen: ['localhost:8080'], adminPort: 8081, logLevel: 'info', workers: ['svc-worker-1', 'svc-worker-2'] });
  assert.equal(server.planFromEnv({ APP_DEBUG: 'true' }).logLevel, 'debug');
});

await check('numbers', () => {
  const c = config.loadConfig({ APP_PORT: ' 4000 ', APP_WORKERS: '3' });
  assert.equal(c.port, 4000);
  assert.equal(c.workers, 3);
  assert.equal(server.plan(c).adminPort, 4001);
  assert.deepEqual(server.plan(c).workers, ['svc-worker-1', 'svc-worker-2', 'svc-worker-3']);
  assert.equal(config.loadConfig({ APP_PORT: '65535' }).port, 65535);
});

await check('bad-numbers', () => {
  for (const bad of ['abc', '', '80.5', '8080x', '12 34']) {
    throwsNaming(() => config.loadConfig({ APP_PORT: bad }), 'APP_PORT', `APP_PORT=${JSON.stringify(bad)}`);
    throwsNaming(() => config.loadConfig({ APP_WORKERS: bad }), 'APP_WORKERS', `APP_WORKERS=${JSON.stringify(bad)}`);
  }
});

await check('booleans', () => {
  for (const t of ['true', '1', 'yes', 'on', 'TRUE', ' Yes ', 'On']) assert.equal(config.loadConfig({ APP_DEBUG: t }).debug, true, `APP_DEBUG=${JSON.stringify(t)}`);
  for (const f of ['false', '0', 'no', 'off', 'False', ' OFF ', 'NO']) assert.equal(config.loadConfig({ APP_DEBUG: f }).debug, false, `APP_DEBUG=${JSON.stringify(f)}`);
  for (const bad of ['maybe', '', '2', 'y']) throwsNaming(() => config.loadConfig({ APP_DEBUG: bad }), 'APP_DEBUG', `APP_DEBUG=${JSON.stringify(bad)}`);
});

await check('strings-and-lists', () => {
  assert.equal(config.loadConfig({ APP_NAME: '007' }).name, '007');
  assert.equal(config.loadConfig({ APP_NAME: 'true' }).name, 'true');
  assert.equal(config.loadConfig({ APP_NAME: ' spaced ' }).name, ' spaced ');
  assert.deepEqual(config.loadConfig({ APP_HOSTS: 'a.internal, b.internal,' }).hosts, ['a.internal', 'b.internal']);
  assert.deepEqual(server.planFromEnv({ APP_HOSTS: '10.0.0.1,10.0.0.2', APP_PORT: '9000' }).listen, ['10.0.0.1:9000', '10.0.0.2:9000']);
});

await check('existing-behavior', () => {
  assert.deepEqual(env.defaults(), { name: 'svc', port: 3000, workers: 2, debug: false, hosts: ['localhost'] });
  assert.deepEqual(env.readEnv({}), {});
  assert.deepEqual(server.planFromEnv({}), { name: 'svc', listen: ['localhost:3000'], adminPort: 3001, logLevel: 'info', workers: ['svc-worker-1', 'svc-worker-2'] });
  assert.deepEqual(server.plan(config.loadConfig({ APP_NAME: 'billing', APP_WORKERS: '1' })).workers, ['billing-worker-1']);
});

console.log(`PROBE ${JSON.stringify({ checks })}`);
