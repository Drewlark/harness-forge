// Behavior and API probe for c2-multi-currency, run in a child process with the workspace as cwd.
// Prints one line: PROBE {"checks": {name: true | "failure"}, "api": {module: {name: {type, length, params}}} | null}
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

/** Number of declared parameters, read from the source text (default and rest parameters count). */
function declaredParams(fn) {
  const src = Function.prototype.toString.call(fn);
  if (/^(?:async\s*)?[A-Za-z_$][\w$]*\s*=>/.test(src)) return 1;
  const start = src.indexOf('(');
  if (start < 0) return -1;
  let depth = 0, count = 0, segment = false, quote = null;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 1; continue; }
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; segment = true; continue; }
    if ('([{'.includes(c)) { depth++; if (depth > 1) segment = true; continue; }
    if (')]}'.includes(c)) {
      depth--;
      if (depth === 0) return count + (segment ? 1 : 0);
      continue;
    }
    if (c === ',' && depth === 1) { if (segment) count++; segment = false; continue; }
    if (!/\s/.test(c)) segment = true;
  }
  return -1;
}

let api = null;
let money, report;
await check('import', async () => {
  money = await load('src/money.mjs');
  report = await load('src/report.mjs');
  api = {};
  for (const [file, mod] of [['src/money.mjs', money], ['src/report.mjs', report]]) {
    api[file] = {};
    for (const name of Object.keys(mod).sort()) {
      const v = mod[name];
      api[file][name] = typeof v === 'function' ? { type: 'function', length: v.length, params: declaredParams(v) } : { type: typeof v };
    }
  }
});

await check('existing-behavior', () => {
  assert.equal(money.formatAmount(123456), '$1,234.56');
  assert.equal(money.formatAmount(-500), '-$5.00');
  assert.equal(money.formatAmount(7), '$0.07');
  assert.equal(money.formatAmount(100000000), '$1,000,000.00');
  assert.throws(() => money.formatAmount(1.5));
  assert.equal(money.parseAmount('$1,234.56'), 123456);
  assert.equal(money.parseAmount('12.5'), 1250);
  assert.equal(money.parseAmount('-$3'), -300);
  assert.throws(() => money.parseAmount('twelve'));
  const sorted = report.byLabel([{ label: 'b', amount: 1 }, { label: 'A', amount: 2 }, { label: 'a', amount: 1 }]);
  assert.deepEqual(sorted.map((e) => e.label + e.amount), ['a1', 'A2', 'b1']);
});

await check('usd-only-unchanged', () => {
  assert.equal(report.summarize([{ label: 'Hosting', amount: 123456 }, { label: 'Domain', amount: 1200 }], 'March'), 'March\nHosting: $1,234.56\nDomain: $12.00\nTotal: $1,246.56');
  assert.equal(report.summarize([]), 'Total: $0.00');
  assert.equal(report.summarize([{ label: 'A', amount: 100, currency: 'USD' }, { label: 'B', amount: -350 }]), 'A: $1.00\nB: -$3.50\nTotal: -$2.50');
});

await check('mixed-example', () => {
  const entries = [
    { label: 'Hosting', amount: 123456 },
    { label: 'Domain', amount: 1200, currency: 'EUR' },
    { label: 'API', amount: 5000, currency: 'JPY' },
    { label: 'Support', amount: 2500 },
  ];
  assert.equal(
    report.summarize(entries, 'March'),
    'March\nHosting: $1,234.56\nDomain: €12.00\nAPI: ¥5,000\nSupport: $25.00\nTotal USD: $1,259.56\nTotal EUR: €12.00\nTotal JPY: ¥5,000',
  );
});

await check('currencies', () => {
  const entries = [
    { label: 'Train', amount: 1234567, currency: 'JPY' },
    { label: 'Refund', amount: -300, currency: 'JPY' },
    { label: 'Hotel', amount: 2345678, currency: 'EUR' },
    { label: 'Fee', amount: -505, currency: 'EUR' },
    { label: 'Taxi', amount: 9, currency: 'EUR' },
  ];
  assert.equal(
    report.summarize(entries),
    'Train: ¥1,234,567\nRefund: -¥300\nHotel: €23,456.78\nFee: -€5.05\nTaxi: €0.09\nTotal JPY: ¥1,234,267\nTotal EUR: €23,451.82',
  );
  assert.equal(report.summarize([{ label: 'x', amount: 5, currency: 'EUR' }, { label: 'y', amount: 5 }], 'T'), 'T\nx: €0.05\ny: $0.05\nTotal EUR: €0.05\nTotal USD: $0.05');
});

await check('unknown-currency', () => {
  assert.throws(() => report.summarize([{ label: 'x', amount: 100, currency: 'GBP' }]), Error);
  assert.throws(() => report.summarize([{ label: 'ok', amount: 1 }, { label: 'x', amount: 100, currency: 'usd' }]), Error);
});

console.log(`PROBE ${JSON.stringify({ checks, api })}`);
