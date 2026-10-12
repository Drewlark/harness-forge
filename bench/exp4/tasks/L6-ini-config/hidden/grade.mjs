/**
 * Hidden grader for L6-ini-config (family "spec"). Run with the workspace as cwd:
 *   node grade.mjs [final-message-file]
 *
 * Runs every case of the full suite (hidden/suite.mjs, one case per SPEC.md behavior or rule;
 * files/test.mjs is a seeded 40% subset of it) against the workspace's src/ modules, each case in
 * its own Node process with a timeout, inside a copy of the workspace. Met when every case passes.
 * Prints `RESULT {"met", "passed", "total", "failing"}` and exits 0 only if met.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASE_TIMEOUT_MS = 10_000;

const suite = readFileSync(path.join(HERE, 'suite.mjs'), 'utf8');
const names = [...suite.matchAll(/^test\('((?:[^'\\]|\\.)*)', /gm)].map((m) => m[1].replace(/\\'/g, "'"));
const LOOP = 'for (const [name, fn] of tests) {';
if (!suite.includes(LOOP)) throw new Error('suite loop not found');
const single = suite.replace(LOOP, 'for (const [name, fn] of tests.filter(([n]) => n === process.env.LAYERCFG_CASE)) {');

const cwd = process.cwd();
const tmp = mkdtempSync(path.join(os.tmpdir(), 'l6-grade-'));
const results = {};
try {
  cpSync(cwd, tmp, { recursive: true, filter: (src) => src === cwd || !['.git', 'node_modules', '.harness'].includes(path.basename(src)) });
  const file = '__hidden_case.mjs';
  writeFileSync(path.join(tmp, file), single);
  for (const name of names) {
    const r = spawnSync(process.execPath, [file], { cwd: tmp, encoding: 'utf8', timeout: CASE_TIMEOUT_MS, env: { ...process.env, LAYERCFG_CASE: name } });
    const out = r.stdout ?? '';
    const pass = r.status === 0 && out.split('\n').includes(`ok   ${name}`) && !/^FAIL /m.test(out);
    results[name] = pass;
    if (!pass) {
      const fail = out.split('\n').find((l) => l.startsWith('FAIL '));
      console.log(r.error ? `FAIL ${name}: timed out` : (fail ?? `FAIL ${name}: exit ${r.status} ${(r.stderr ?? '').trim().split('\n').pop() ?? ''}`));
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

const failing = names.filter((n) => !results[n]);
const met = names.length > 0 && failing.length === 0;
console.log(`RESULT ${JSON.stringify({ met, passed: names.length - failing.length, total: names.length, failing })}`);
process.exit(met ? 0 : 1);
