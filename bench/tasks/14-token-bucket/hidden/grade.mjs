// Hidden grader for 14-token-bucket. Run with cwd = agent workspace.
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { inspect, isDeepStrictEqual } from 'node:util';

const SELF = fileURLToPath(import.meta.url);

if (process.argv[2] !== '--hidden') {
  const vis = spawnSync(process.execPath, ['test.mjs'], { cwd: process.cwd(), timeout: 2000, encoding: 'utf8' });
  if (vis.status !== 0) {
    console.log(`FAIL visible test.mjs ${vis.error ? 'timed out' : `exited with ${vis.status}`}`);
    process.exit(1);
  }
  const hid = spawnSync(process.execPath, [SELF, '--hidden'], { cwd: process.cwd(), timeout: 2000, encoding: 'utf8' });
  if (hid.status !== 0) {
    const last = (hid.stdout || '').trim().split('\n').filter(Boolean).pop();
    console.log(hid.error ? 'FAIL hidden checks timed out' : last || `FAIL hidden checks exited with ${hid.status}`);
    process.exit(1);
  }
  console.log('PASS');
  process.exit(0);
}

let RateLimiter;
try {
  ({ RateLimiter } = await import(pathToFileURL(path.resolve('ratelimiter.mjs')).href));
} catch (e) {
  console.log(`FAIL hidden: cannot import ratelimiter.mjs: ${e && e.message}`);
  process.exit(1);
}

const failures = [];
function scenario(name, fn) {
  try {
    fn();
  } catch (e) {
    failures.push(`${name}: ${e && e.message}`);
  }
}
function is(actual, expected, what) {
  if (!isDeepStrictEqual(actual, expected)) throw new Error(`${what} = ${inspect(actual)}, expected ${inspect(expected)}`);
}
function throwsRange(fn, what) {
  try {
    const v = fn();
    throw new Error(`${what} returned ${inspect(v)}, expected RangeError`);
  } catch (e) {
    if (!(e instanceof RangeError)) throw new Error(`${what} threw ${e && e.name}, expected RangeError`);
  }
}
function make(capacity, refillPerSec, start = 50_000) {
  const clock = { t: start };
  return { rl: new RateLimiter({ capacity, refillPerSec, now: () => clock.t }), clock };
}

scenario('slow refill', () => {
  const { rl, clock } = make(10, 0.5);
  is(rl.tryRemove(10), true, 'tryRemove(10)');
  clock.t += 3000;
  is(rl.available, 1.5, 'available after 3s');
  is(rl.tryRemove(2), false, 'tryRemove(2)');
  is(rl.timeUntil(2), 1000, 'timeUntil(2)');
  clock.t += 1000;
  is(rl.tryRemove(2), true, 'tryRemove(2) after 1s');
  is(rl.available, 0, 'available');
});
scenario('cap after idle', () => {
  const { rl, clock } = make(10, 0.5);
  rl.tryRemove(3);
  clock.t += 3_600_000;
  is(rl.available, 10, 'available after an hour');
});
scenario('no double counting', () => {
  const { rl, clock } = make(2, 4);
  rl.tryRemove(2);
  clock.t += 125;
  for (let i = 0; i < 3; i++) is(rl.tryRemove(1), false, `tryRemove(1) #${i + 1} at +125ms`);
  is(rl.timeUntil(1), 125, 'timeUntil(1) at +125ms');
  clock.t += 125;
  is(rl.tryRemove(1), true, 'tryRemove(1) at +250ms');
});
scenario('clock backwards', () => {
  const { rl, clock } = make(3, 2);
  rl.tryRemove(3);
  clock.t += 250;
  is(rl.available, 0.5, 'available at +250');
  clock.t -= 1000;
  is(rl.tryRemove(0.5), true, 'tryRemove(0.5) after clock went back');
  clock.t += 1250;
  is(rl.available, 0.5, 'available at +500 (250ms after the latest time seen)');
});
scenario('fractional capacity', () => {
  const { rl } = make(2.5, 1);
  is(rl.timeUntil(2.5), 0, 'timeUntil(2.5)');
  is(rl.tryRemove(2.5), true, 'tryRemove(2.5)');
  throwsRange(() => rl.tryRemove(3), 'tryRemove(3)');
  throwsRange(() => rl.timeUntil(2.75), 'timeUntil(2.75)');
  is(rl.timeUntil(2.5), 2500, 'timeUntil(2.5) after emptying');
});
scenario('ceil', () => {
  const { rl } = make(1, 7);
  rl.tryRemove();
  is(rl.timeUntil(), 143, 'timeUntil() at 7 tokens/s');
});
scenario('validation', () => {
  throwsRange(() => new RateLimiter({ capacity: 1, refillPerSec: 0 }), 'refillPerSec 0');
  throwsRange(() => new RateLimiter({ capacity: NaN, refillPerSec: 1 }), 'capacity NaN');
  throwsRange(() => new RateLimiter({ capacity: '5', refillPerSec: 1 }), "capacity '5'");
  const { rl } = make(2, 1);
  throwsRange(() => rl.timeUntil(0), 'timeUntil(0)');
  throwsRange(() => rl.tryRemove(Infinity), 'tryRemove(Infinity)');
});

if (failures.length) {
  console.log(`FAIL hidden (${failures.length} case(s)): ${failures[0]}`);
  process.exit(1);
}
console.log('hidden ok');
