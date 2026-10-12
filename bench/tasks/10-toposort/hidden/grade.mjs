// Hidden grader for 10-toposort. Run with cwd = agent workspace.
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

let order;
try {
  ({ order } = await import(pathToFileURL(path.resolve('toposort.mjs')).href));
} catch (e) {
  console.log(`FAIL hidden: cannot import toposort.mjs: ${e && e.message}`);
  process.exit(1);
}

const fmt = (v) => inspect(v, { depth: 5, breakLength: Infinity });
const failures = [];
function sorts(deps, expected) {
  try {
    const actual = order(deps);
    if (!isDeepStrictEqual(actual, expected)) failures.push(`order(${fmt(deps)}) = ${fmt(actual)}, expected ${fmt(expected)}`);
  } catch (e) {
    failures.push(`order(${fmt(deps)}) threw ${e && e.message}, expected ${fmt(expected)}`);
  }
}
function cycle(deps, message) {
  try {
    const actual = order(deps);
    failures.push(`order(${fmt(deps)}) = ${fmt(actual)}, expected Error ${fmt(message)}`);
  } catch (e) {
    if (!(e instanceof Error) || e.message !== message) {
      failures.push(`order(${fmt(deps)}) threw ${fmt(e && e.message)}, expected ${fmt(message)}`);
    }
  }
}

sorts({ x: ['b', 'a'], y: ['a'] }, ['a', 'b', 'x', 'y']);
sorts({ z: [], a: ['z'], m: [] }, ['m', 'z', 'a']);
sorts({ item10: [], item2: [], item1: [] }, ['item1', 'item10', 'item2']);
sorts({ q: ['p', 'p', 'r'], r: ['p'] }, ['p', 'r', 'q']);
sorts({ Zeta: ['alpha'], alpha: [], Beta: [] }, ['Beta', 'alpha', 'Zeta']);
cycle({ a: ['w'], w: ['v'], v: ['u'], u: ['w'] }, 'cycle: u -> w -> v -> u');
cycle({ k: ['n', 'm'], m: ['k'], n: ['k'] }, 'cycle: k -> m -> k');
cycle({ b: ['b'], a: [] }, 'cycle: b -> b');
cycle({ a: ['c'], c: ['d'], d: ['c'], b: [] }, 'cycle: c -> d -> c');
cycle({ s: ['t', 'r'], r: ['q'], q: ['s'], t: ['s'] }, 'cycle: q -> s -> r -> q');
try {
  order({ a: ['b'], b: null });
  failures.push('order({a:["b"], b:null}) did not throw TypeError');
} catch (e) {
  if (!(e instanceof TypeError)) failures.push(`order({a:["b"], b:null}) threw ${e && e.name}, expected TypeError`);
}

if (failures.length) {
  console.log(`FAIL hidden (${failures.length} case(s)): ${failures[0]}`);
  process.exit(1);
}
console.log('hidden ok');
