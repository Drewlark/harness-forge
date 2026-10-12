// Builds the visible test file (files/test.mjs) from the full hidden suite by a seeded draw.
//
//   node hidden/make-visible.mjs <task id> <full suite> <output>
//
// The suite has a header, then `// ---- cases ----`, then cases each starting with
// `test('<name>', ...` at the start of a line, then `// ---- runner ----` and the runner.
// Cases are ranked by sha256("<task id>:<case name>") (hex, ascending); the first
// round(40% of the cases) are kept, in their original order.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

export function splitSuite(source) {
  const [header, rest] = source.split('// ---- cases ----\n');
  const [body, runner] = rest.split('// ---- runner ----\n');
  const cases = body
    .split(/\n(?=test\(')/)
    .map((c) => c.trim())
    .filter(Boolean)
    .map((text) => ({ name: /^test\('((?:[^'\\]|\\.)*)'/.exec(text)[1], text }));
  return { header, cases, runner };
}

export function selectVisible(taskId, names, fraction = 0.4) {
  const rank = (n) => createHash('sha256').update(`${taskId}:${n}`).digest('hex');
  const ranked = [...names].sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
  return new Set(ranked.slice(0, Math.round(names.length * fraction)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [taskId, suitePath, outPath] = process.argv.slice(2);
  const { header, cases, runner } = splitSuite(readFileSync(suitePath, 'utf8'));
  const names = cases.map((c) => c.name);
  if (new Set(names).size !== names.length) throw new Error('duplicate case names');
  const keep = selectVisible(taskId, names);
  const out = header + cases.filter((c) => keep.has(c.name)).map((c) => c.text + '\n\n').join('') + runner;
  writeFileSync(outPath, out);
  console.log(`${keep.size} of ${cases.length} cases visible:\n  ${[...keep].join('\n  ')}`);
}
