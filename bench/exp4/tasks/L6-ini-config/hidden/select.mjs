// Generates the visible files/test.mjs from hidden/suite.mjs: a seeded ~40% subset of the cases.
//   node hidden/select.mjs            (from the task directory)
// Rule: no cases are pinned; the cases are sorted by
// sha256('L6-ini-config:<case name>') and the first ones are taken until the visible set has
// round(0.4 * total) cases. Visible cases keep their order from the suite.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TASK_ID = 'L6-ini-config';
const PINNED = [];
const FRACTION = 0.4;
const HEADER_COMMENT = [
  '// Tests for layercfg (see SPEC.md). They cover part of the specification.',
  '// Run with: node test.mjs',
];

const HERE = path.dirname(fileURLToPath(import.meta.url));
const suite = readFileSync(path.join(HERE, 'suite.mjs'), 'utf8');
const [head, rest] = suite.split('// ---- cases ----\n');
const [body, run] = rest.split('// ---- run ----\n');

// Each case starts with "test('" at column 0 and ends with "});" at column 0.
const cases = [...body.matchAll(/^test\('((?:[^'\\]|\\.)*)', [\s\S]*?^\}\);\n/gm)].map((m) => ({ name: m[1], text: m[0] }));
const total = cases.length;
const want = Math.round(FRACTION * total);
const sha = (s) => createHash('sha256').update(s).digest('hex');
const drawn = cases
  .filter((c) => !PINNED.includes(c.name))
  .sort((a, b) => (sha(`${TASK_ID}:${a.name}`) < sha(`${TASK_ID}:${b.name}`) ? -1 : 1))
  .slice(0, want - PINNED.length)
  .map((c) => c.name);
const visible = new Set([...PINNED, ...drawn]);

const headLines = head.split('\n');
const firstCode = headLines.findIndex((l) => !l.startsWith('//'));
const out = [...HEADER_COMMENT, ...headLines.slice(firstCode)].join('\n') + cases.filter((c) => visible.has(c.name)).map((c) => c.text).join('\n') + '\n' + run;
writeFileSync(path.join(HERE, '..', 'files', 'test.mjs'), out);
console.log(`${visible.size} of ${total} cases visible:\n  ${[...visible].join('\n  ')}`);
