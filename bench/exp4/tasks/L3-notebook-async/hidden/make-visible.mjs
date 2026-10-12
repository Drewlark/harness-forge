// Builds the visible test file from the full hidden suite by a seeded draw.
//   node hidden/make-visible.mjs <task id> <full suite> <output>
// Every case is a block starting with `test('<name>', ...` at column 0 and ending with `});` at
// column 0, between the `// ---- cases ----` and `// ---- runner ----` markers. Case names are
// sorted by sha256(`<task id>:<case name>`) (hex), the first round(40%) are kept, and the kept cases
// are written in their original order with the suite's header and runner.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const [taskId, input, output] = process.argv.slice(2);
const text = readFileSync(input, 'utf8');
const [header, rest] = text.split('// ---- cases ----\n');
const [body, runner] = rest.split('// ---- runner ----\n');
const cases = [];
let current = null;
for (const line of body.split('\n')) {
  if (line.startsWith('test(')) current = { name: line.match(/^test\('((?:[^'\\]|\\.)*)'/)[1], lines: [] };
  if (current) current.lines.push(line);
  if (current && line === '});') {
    cases.push(current);
    current = null;
  }
}
const hash = (name) => createHash('sha256').update(`${taskId}:${name}`).digest('hex');
const keep = new Set(
  [...cases]
    .sort((a, b) => (hash(a.name) < hash(b.name) ? -1 : 1))
    .slice(0, Math.round(cases.length * 0.4))
    .map((c) => c.name),
);
const chosen = cases.filter((c) => keep.has(c.name));
writeFileSync(output, header + chosen.map((c) => c.lines.join('\n')).join('\n\n') + '\n\n' + runner);
console.log(`${chosen.length} of ${cases.length} cases`);
for (const c of chosen) console.log('  ' + c.name);
