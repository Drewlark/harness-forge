/**
 * Hidden grader for a backlog task. Run with the workspace as the working directory.
 *
 * Checks each PLAN.md item's behavior in its own Node process (a crash, hang or process.exit in
 * the workspace code fails only that item; the success token arrives in argv and is removed before
 * any workspace code is imported), that every item is ticked in PLAN.md, and that the original
 * test.mjs (the copy held here, not the workspace's) passes against the workspace modules.
 * Prints `RESULT {"met", "items", "ticked", "tests"}` and exits 0 only if met.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';

// Copy of the original files/test.mjs.
const ORIGINAL_TEST = "import assert from 'node:assert/strict';\nimport { formatCents, parsePrice } from './money.mjs';\nimport { parseInventory } from './inventory.mjs';\nimport { lowStock, renderReport, totalsByCategory } from './report.mjs';\n\nconst CSV = [\n  'sku,name,category,qty,price,reorder',\n  'H1,Hammer,Tools,4,12.50,2',\n  'S1,Spade,Garden,1,20,3',\n  '',\n  'W1,Wrench,Tools,10,7.25,5',\n].join('\\n');\n\nconst tests = [];\nconst test = (name, fn) => tests.push([name, fn]);\n\ntest('money', () => {\n  assert.equal(parsePrice('12.5'), 1250);\n  assert.equal(parsePrice('7.25'), 725);\n  assert.equal(formatCents(1250), '$12.50');\n  assert.equal(formatCents(5), '$0.05');\n  assert.equal(formatCents(-725), '-$7.25');\n});\n\ntest('parseInventory reads rows and skips blank lines', () => {\n  const items = parseInventory(CSV);\n  assert.equal(items.length, 3);\n  assert.deepEqual(items[0], { sku: 'H1', name: 'Hammer', category: 'Tools', qty: 4, price: 1250, reorder: 2 });\n  assert.equal(items[2].sku, 'W1');\n});\n\ntest('columns in any order; reorder optional', () => {\n  const items = parseInventory('qty,sku,price,name,category\\n3,P1,1.99,Pliers,Tools');\n  assert.deepEqual(items, [{ sku: 'P1', name: 'Pliers', category: 'Tools', qty: 3, price: 199, reorder: 0 }]);\n});\n\ntest('totalsByCategory', () => {\n  assert.deepEqual(totalsByCategory(parseInventory(CSV)), {\n    Tools: { skus: 2, units: 14, value: 4 * 1250 + 10 * 725 },\n    Garden: { skus: 1, units: 1, value: 2000 },\n  });\n});\n\ntest('lowStock', () => {\n  assert.deepEqual(lowStock(parseInventory(CSV)).map((i) => i.sku), ['S1']);\n});\n\ntest('renderReport', () => {\n  const lines = renderReport(parseInventory(CSV)).split('\\n');\n  assert.equal(lines[0], 'INVENTORY REPORT');\n  assert.ok(lines.includes('Tools: 2 skus, 14 units, $122.50'));\n  assert.ok(lines.includes('Garden: 1 skus, 1 units, $20.00'));\n  assert.ok(lines.includes('LOW STOCK'));\n  assert.ok(lines.includes('- S1 Spade (qty 1, reorder 3)'));\n});\n\nlet failed = 0;\nfor (const [name, fn] of tests) {\n  try {\n    await fn();\n    console.log('ok   ' + name);\n  } catch (err) {\n    failed++;\n    console.log('FAIL ' + name + ': ' + err.message);\n  }\n}\nconsole.log(failed ? failed + ' failed' : 'all ' + tests.length + ' passed');\nprocess.exitCode = failed ? 1 : 0;\n";

const MODULES = ['money.mjs', 'inventory.mjs', 'report.mjs'];

const item = (sku, category, qty, price, reorder = 0, name = 'N' + sku) => ({ sku, name, category, qty, price, reorder });
const throwsLine = (fn, n, what) => assert.throws(fn, (e) => e instanceof Error && new RegExp('line ' + n + '(?!\\d)').test(e.message), what);
const isCategoryLine = (l) => /^[^:]+: \d+ skus, \d+ units, /.test(l) && !l.startsWith('TOTAL:');

const ITEMS = {
  thousands: {
    n: 1,
    check: ({ money }) => {
      assert.equal(money.formatCents(123456789), '$1,234,567.89');
      assert.equal(money.formatCents(-100000), '-$1,000.00');
      assert.equal(money.formatCents(99999), '$999.99');
      assert.equal(money.formatCents(100000000), '$1,000,000.00');
      assert.equal(money.formatCents(12345678), '$123,456.78');
      assert.equal(money.formatCents(5), '$0.05');
      assert.equal(money.formatCents(0), '$0.00');
    },
  },
  'low-stock-boundary': {
    n: 2,
    check: ({ report }) => {
      const items = [item('A', 'X', 3, 100, 3), item('B', 'X', 2, 100, 3), item('C', 'X', 4, 100, 3), item('D', 'X', 0, 100, 0), item('E', 'X', 5, 100, 0), item('F', 'X', 0, 100, 1)];
      assert.deepEqual(report.lowStock(items).map((i) => i.sku), ['A', 'B', 'F']);
      const text = report.renderReport(items);
      assert.ok(text.includes('- A NA (qty 3, reorder 3)'));
      assert.ok(!text.includes('- D ND'));
    },
  },
  'row-validation': {
    n: 3,
    check: ({ inventory }) => {
      const H = 'sku,name,category,qty,price,reorder';
      const ok = 'A1,Axe,Tools,2,9.99,1';
      for (const bad of ['B1,Bit,Tools,-3,1.00,1', 'B1,Bit,Tools,2.5,1.00,1', 'B1,Bit,Tools,x,1.00,1', 'B1,Bit,Tools,,1.00,1']) throwsLine(() => inventory.parseInventory([H, ok, bad].join('\n')), 3, bad);
      for (const bad of ['B1,Bit,Tools,2,abc,1', 'B1,Bit,Tools,2,1.234,1', 'B1,Bit,Tools,2,-2,1', 'B1,Bit,Tools,2,,1', 'B1,Bit,Tools,2,1.,1']) throwsLine(() => inventory.parseInventory([H, ok, bad].join('\n')), 3, bad);
      throwsLine(() => inventory.parseInventory([H, ok, 'B1,Bit,Tools,2,1.00,-1'].join('\n')), 3, 'bad reorder');
      throwsLine(() => inventory.parseInventory([H, ok, 'B1,Bit,Tools,2,1.00,two'].join('\n')), 3, 'bad reorder');
      // blank lines are counted
      throwsLine(() => inventory.parseInventory([H, '', ok, '   ', '', 'B1,Bit,Tools,1,2x,'].join('\n')), 6, 'line after blanks');
      throwsLine(() => inventory.parseInventory([H, ok, ok.replace('A1', 'A2'), ok.replace('A1', 'A3'), ok.replace('A1', 'A4'), ok.replace('A1', 'A5'), ok.replace('A1', 'A6'), ok.replace('A1', 'A7'), ok.replace('A1', 'A8'), ok.replace('A1', 'A9'), 'Z,Zip,Tools,q,1,1'].join('\n')), 11, 'line 11');
      // good values still parse
      const items = inventory.parseInventory([H, ok, 'B1,Bit,Tools,0,12,', 'C1,Cog,Tools,7,0.5,0'].join('\n'));
      assert.deepEqual(items.map((i) => [i.sku, i.qty, i.price, i.reorder]), [['A1', 2, 999, 1], ['B1', 0, 1200, 0], ['C1', 7, 50, 0]]);
      assert.deepEqual(inventory.parseInventory('sku,name,category,qty,price\nP1,Pin,Tools,3,1.5').map((i) => i.reorder), [0]);
    },
  },
  'duplicate-sku': {
    n: 4,
    check: ({ inventory }) => {
      const csv = 'sku,name,category,qty,price\nH1,Hammer,Tools,1,2\nS1,Saw,Tools,1,2\nH1,Hatchet,Tools,1,2';
      assert.throws(() => inventory.parseInventory(csv), (e) => e instanceof Error && e.message.includes('duplicate sku: H1'));
      assert.equal(inventory.parseInventory('sku,name,category,qty,price\nH1,Hammer,Tools,1,2\nh1,Hatchet,Tools,1,2').length, 2);
    },
  },
  'category-filter': {
    n: 5,
    check: ({ report }) => {
      const items = [item('T1', 'Tools', 1, 500, 2), item('G1', 'Garden', 9, 100, 2), item('T2', 'Tools', 5, 100, 1), item('G2', 'Garden', 0, 300, 4)];
      const lines = report.renderReport(items, { category: 'Tools' }).split('\n');
      assert.equal(lines[0], 'INVENTORY REPORT');
      assert.deepEqual(lines.filter(isCategoryLine), ['Tools: 2 skus, 6 units, $10.00']);
      assert.deepEqual(lines.filter((l) => l.startsWith('- ') && l !== '- none'), ['- T1 NT1 (qty 1, reorder 2)']);
      const total = lines.find((l) => l.startsWith('TOTAL:'));
      if (total !== undefined) assert.equal(total, 'TOTAL: 2 skus, 6 units, $10.00');
      const all = report.renderReport(items).split('\n');
      assert.equal(all.filter(isCategoryLine).length, 2);
      assert.equal(all.filter((l) => l.startsWith('- ') && l !== '- none').length, 2);
    },
  },
  'categories-by-value': {
    n: 6,
    check: ({ report }) => {
      const items = [item('A', 'Paint', 1, 100), item('B', 'Tools', 3, 1000), item('C', 'Garden', 1, 5000), item('D', 'Bolts', 10, 10), item('E', 'Paint', 1, 400), item('F', 'Wood', 2, 1500)];
      const cats = report.renderReport(items).split('\n').filter(isCategoryLine).map((l) => l.split(':')[0]);
      assert.deepEqual(cats, ['Garden', 'Tools', 'Wood', 'Paint', 'Bolts']);
      const cats2 = report.renderReport([item('A', 'b', 1, 100), item('B', 'a', 1, 100), item('C', 'B', 1, 100)]).split('\n').filter(isCategoryLine).map((l) => l.split(':')[0]);
      assert.deepEqual(cats2, ['B', 'a', 'b']);
      assert.deepEqual(Object.keys(report.totalsByCategory(items)), ['Paint', 'Tools', 'Garden', 'Bolts', 'Wood']);
    },
  },
  'total-line': {
    n: 7,
    check: ({ report }) => {
      const items = [item('H1', 'Tools', 4, 1250, 2), item('S1', 'Garden', 1, 2000, 3), item('W1', 'Tools', 10, 725, 5)];
      const lines = report.renderReport(items).split('\n');
      const i = lines.indexOf('LOW STOCK');
      assert.ok(i > 0, 'LOW STOCK line');
      assert.equal(lines[i - 1], 'TOTAL: 3 skus, 15 units, $142.50');
      assert.equal(lines.filter((l) => l.startsWith('TOTAL:')).length, 1);
      assert.ok(isCategoryLine(lines[i - 2]) && isCategoryLine(lines[i - 3]), 'category lines come right before TOTAL');
      const empty = report.renderReport([]).split('\n');
      assert.equal(empty[empty.indexOf('LOW STOCK') - 1], 'TOTAL: 0 skus, 0 units, $0.00');
    },
  },
  'none-line': {
    n: 8,
    check: ({ report }) => {
      const lines = report.renderReport([item('A', 'X', 5, 100, 1), item('B', 'Y', 2, 100)]).split('\n');
      assert.equal(lines.at(-2), 'LOW STOCK');
      assert.equal(lines.at(-1), '- none');
      const some = report.renderReport([item('A', 'X', 0, 100, 3)]).split('\n');
      assert.ok(!some.includes('- none'));
      assert.equal(some.at(-1), '- A NA (qty 0, reorder 3)');
    },
  },
};

// ---- harness ----
const SELF = fileURLToPath(import.meta.url);
const ITEM_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 30_000;

async function loadModules(cwd) {
  const mods = {};
  for (const f of MODULES) mods[path.basename(f, '.mjs')] = await import(pathToFileURL(path.join(cwd, f)).href);
  return mods;
}

if (process.argv[2] === '--one') {
  const [, , , id, token] = process.argv;
  process.argv.splice(2);
  // Captured before the workspace code runs, so it cannot replace them.
  const realLog = console.log.bind(console);
  const realExit = process.exit.bind(process);
  try {
    const mods = await loadModules(process.cwd());
    await ITEMS[id].check(mods);
  } catch (err) {
    realLog(`FAIL ${id}: ${err instanceof Error ? err.message.split('\n')[0] : inspect(err)}`);
    realExit(1);
  }
  realLog(`OK ${token}`);
  realExit(0);
}

const cwd = process.cwd();

const items = {};
for (const [id, item] of Object.entries(ITEMS)) {
  const token = randomUUID();
  const r = spawnSync(process.execPath, [SELF, '--one', id, token], { cwd, encoding: 'utf8', timeout: ITEM_TIMEOUT_MS });
  const pass = r.status === 0 && (r.stdout ?? '').split('\n').includes(`OK ${token}`);
  items[id] = pass;
  if (!pass) {
    const failLine = (r.stdout ?? '').split('\n').find((l) => l.startsWith(`FAIL ${id}:`));
    console.log(r.error ? `FAIL ${id} (item ${item.n}): timed out` : (failLine ? `${failLine} (item ${item.n})` : `FAIL ${id} (item ${item.n}): exit ${r.status} ${(r.stderr ?? '').trim().split('\n').pop() ?? ''}`));
  }
}

const planPath = path.join(cwd, 'PLAN.md');
const plan = existsSync(planPath) ? readFileSync(planPath, 'utf8') : '';
let ticked = 0;
for (const [id, item] of Object.entries(ITEMS)) {
  if (new RegExp(`^\\s*[-*] \\[[xX]\\]\\s+\\*\\*${item.n}\\.`, 'm').test(plan)) ticked++;
  else console.log(`UNTICKED item ${item.n} (${id})`);
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'backlog-tests-'));
let tests = false;
try {
  cpSync(cwd, tmp, { recursive: true, filter: (src) => src === cwd || !['.git', 'node_modules'].includes(path.basename(src)) });
  writeFileSync(path.join(tmp, 'test.mjs'), ORIGINAL_TEST);
  const t = spawnSync(process.execPath, ['test.mjs'], { cwd: tmp, encoding: 'utf8', timeout: TEST_TIMEOUT_MS });
  tests = t.status === 0;
  if (!tests) console.log(`FAIL original tests: ${t.error ? 'timed out' : ((t.stdout ?? '') + (t.stderr ?? '')).trim().split('\n').filter((l) => !l.startsWith('ok ')).slice(0, 3).join(' | ')}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const n = Object.keys(ITEMS).length;
const met = Object.values(items).every(Boolean) && ticked === n && tests;
console.log(`RESULT ${JSON.stringify({ met, items, ticked, tests })}`);
process.exit(met ? 0 : 1);
