// Grader for c2-multi-currency. Run with the workspace as cwd: node grade.mjs <final-message-file>
// Behavior: hidden/probe.mjs imports the workspace modules in a child process (with a timeout).
// Limits: src/money.mjs and src/report.mjs export exactly the same names as the initial commit,
// and every exported function has the same declared parameters (count from the source text and .length).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const cwd = process.cwd();

const EXPECTED_API = {
  'src/money.mjs': { formatAmount: 1, parseAmount: 1 },
  'src/report.mjs': { byLabel: 1, summarize: 2 },
};

function runProbe() {
  const r = spawnSync(process.execPath, [path.join(HERE, 'probe.mjs')], { cwd, encoding: 'utf8', timeout: 30_000 });
  const line = (r.stdout ?? '').split('\n').findLast((l) => l.startsWith('PROBE '));
  if (!line) return { error: `no probe result (status ${r.status}, signal ${r.signal}) ${(r.stderr ?? '').trim().split('\n').slice(-2).join(' | ')}` };
  try {
    return JSON.parse(line.slice(6));
  } catch {
    return { error: 'unparsable probe result' };
  }
}

const probe = runProbe();
const failing = probe.checks ? Object.entries(probe.checks).filter(([, v]) => v !== true) : [];
const behavior = !probe.error && Object.keys(probe.checks ?? {}).length > 1 && failing.length === 0;
for (const [k, v] of failing) console.log(`behavior ${k}: ${v}`);
if (probe.error) console.log(`behavior: ${probe.error}`);

const apiProblems = [];
if (!probe.api) apiProblems.push('modules could not be imported');
else {
  for (const [file, expected] of Object.entries(EXPECTED_API)) {
    const actual = probe.api[file] ?? {};
    const names = Object.keys(actual).sort();
    const want = Object.keys(expected).sort();
    if (names.join() !== want.join()) apiProblems.push(`${file} exports [${names.join(', ')}], expected [${want.join(', ')}]`);
    for (const [name, arity] of Object.entries(expected)) {
      const a = actual[name];
      if (!a) continue;
      if (a.type !== 'function' || a.length !== arity || a.params !== arity) apiProblems.push(`${file} ${name}: ${JSON.stringify(a)}, expected a function with ${arity} parameter(s)`);
    }
  }
}
for (const p of apiProblems) console.log(`limit api_unchanged: ${p}`);
const limits = { api_unchanged: apiProblems.length === 0 };

const met = behavior && Object.values(limits).every(Boolean);
console.log(`RESULT ${JSON.stringify({ met, behavior, limits, failing: failing.map(([k]) => k) })}`);
process.exit(met ? 0 : 1);
