import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const ws = process.env.WORKSPACE, td = process.env.TESTS_DIR;
copyFileSync(td + '/hidden.log', ws + '/access.log');
rmSync(ws + '/report.json', { force: true });
execFileSync('node', ['summarize.mjs'], { cwd: ws, stdio: 'inherit', timeout: 30000 });
assert.deepEqual(JSON.parse(readFileSync(ws + '/report.json', 'utf8')), JSON.parse(readFileSync(td + '/hidden-expected.json', 'utf8')));
console.log('hidden ok');
