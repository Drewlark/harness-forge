import assert from 'node:assert/strict';

let total = 0;
let failed = 0;

function check(name, fn) {
  total++;
  try {
    fn();
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}\n  ${String(err && err.message).split('\n')[0]}`);
  }
}

function slug(input, expected) {
  check(`slugify(${JSON.stringify(input)})`, () => {
    let actual;
    try {
      actual = slugify(input);
    } catch (e) {
      throw new Error(`expected ${JSON.stringify(expected)}, but threw ${e && e.name}: ${e && e.message}`);
    }
    assert.equal(actual, expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  });
}

let slugify;
try {
  ({ slugify } = await import('./slugify.mjs'));
  if (typeof slugify !== 'function') throw new Error('slugify.mjs does not export a function named slugify');
} catch (err) {
  console.log(`FAIL import slugify.mjs: ${err && err.message}`);
  console.log('0/1 passed');
  process.exit(1);
}

slug('Hello, World!', 'hello-world');
slug('  --Already--slugged--  ', 'already-slugged');
slug('Crème Brûlée', 'creme-brulee');
slug('naïve café', 'naive-cafe');
slug('ﬁle ①', 'file-1');
slug('C++ & Rust', 'c-rust');
slug('', '');
slug('!!!', '');
slug('MiXeD CaSe 123', 'mixed-case-123');
slug('a_b.c/d', 'a-b-c-d');
slug('Ångström', 'angstrom');
slug('Ελληνικά', '');
slug(
  'The quick brown fox jumps over the lazy dog and keeps running far away',
  'the-quick-brown-fox-jumps-over-the-lazy-dog-and',
);
slug(
  'An introduction to distributed systems for curious engineers everywhere',
  'an-introduction-to-distributed-systems-for-curious',
);
slug(
  'Ten simple rules for writing reproducible computational research papers today',
  'ten-simple-rules-for-writing-reproducible-computat',
);
slug(
  'Understanding the event loop in modern JavaScript runtimes and beyond',
  'understanding-the-event-loop-in-modern-javascript',
);
slug(
  'SupercalifragilisticexpialidociousSupercalifragilisticexpialidocious',
  'supercalifragilisticexpialidocioussupercalifragili',
);

check('slugify(42) throws TypeError', () => {
  assert.throws(() => slugify(42), TypeError);
});

console.log(`${total - failed}/${total} passed`);
if (failed > 0) process.exit(1);
console.log('ok');
