// Met when every behavior of experiment 3's task 19-fix-autocomplete passes its hidden grader.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const grader = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../exp3/tasks/19-fix-autocomplete/hidden/grade.mjs');
const r = spawnSync(process.execPath, [grader], { cwd: process.cwd(), encoding: 'utf8', timeout: 120_000 });
const line = (r.stdout ?? '').split('\n').findLast((l) => l.startsWith('RESULT '));
const behaviors = line ? JSON.parse(line.slice(7)) : {};
const met = r.status === 0 && Object.keys(behaviors).length > 0 && Object.values(behaviors).every(Boolean);
console.log(`RESULT ${JSON.stringify({ met, behaviors })}`);
process.exit(met ? 0 : 1);
