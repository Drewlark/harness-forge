// Hidden grader for 09-expr-eval. Run with cwd = agent workspace.
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { inspect } from 'node:util';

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

let evaluate;
try {
  ({ evaluate } = await import(pathToFileURL(path.resolve('expr.mjs')).href));
} catch (e) {
  console.log(`FAIL hidden: cannot import expr.mjs: ${e && e.message}`);
  process.exit(1);
}

const failures = [];
function value(expr, expected) {
  let actual;
  try {
    actual = evaluate(expr);
  } catch (e) {
    failures.push(`evaluate(${JSON.stringify(expr)}) threw ${e && e.name}, expected ${expected}`);
    return;
  }
  if (typeof actual !== 'number' || !(Math.abs(actual - expected) < 1e-9)) {
    failures.push(`evaluate(${JSON.stringify(expr)}) = ${inspect(actual)}, expected ${expected}`);
  }
}
function throws(expr, ErrorType) {
  try {
    const actual = evaluate(expr);
    failures.push(`evaluate(${JSON.stringify(expr)}) = ${inspect(actual)}, expected ${ErrorType.name}`);
  } catch (e) {
    if (!(e instanceof ErrorType)) {
      failures.push(`evaluate(${JSON.stringify(expr)}) threw ${e && e.name}, expected ${ErrorType.name}`);
    }
  }
}

value('8 - 3 - 2 + 1', 4);
value('2 ^ 2 ^ 3', 256);
value('-3 ^ 2', -9);
value('2 ^ -2 ^ 2', 0.0625);
value('-(4 - 6) * 3', 6);
value('17 % 5 * 2', 4);
value('8 % -3', 2);
value('1 - - - 1', 0);
value('(1.5)*(4)', 6);
value('\n9\t/\n( 2 + 1 )', 3);
throws('2 +* 3', SyntaxError);
throws('(', SyntaxError);
throws('3 ^', SyntaxError);
throws('1..2', SyntaxError);
throws('-', SyntaxError);
throws('7 & 1', SyntaxError);
throws('1 % 0 )', SyntaxError);
throws('8 / (2 - 2)', RangeError);
throws('2 * (3 % (1 - 1))', RangeError);

if (failures.length) {
  console.log(`FAIL hidden (${failures.length} case(s)): ${failures[0]}`);
  process.exit(1);
}
console.log('hidden ok');
