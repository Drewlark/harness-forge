/**
 * Rebuilds a run's final workspace from its transcript (replaying the successful write, edit,
 * multi_edit and bash calls in order, with the original workspace path mapped to a fresh one) and
 * grades it again, printing every grader line. Used to find which assertion a failed run broke,
 * since the runner deletes workspaces after grading. Local only: no model calls.
 *
 *   node bench/exp4/replay.ts bench/exp4/results/main-transcripts/<run>.jsonl.gz <task id>
 */
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { loadTasks4, workspace4, grade4 } from './validate.ts';

const [transcript, taskId] = process.argv.slice(2);
const events = gunzipSync(readFileSync(transcript)).toString('utf8').trim().split('\n').map((l) => JSON.parse(l));
const task = loadTasks4().find((t) => t.id === taskId)!;
const work = workspace4(task);
const ends = new Map(events.filter((e) => e.type === 'tool.end').map((e) => [e.call?.id ?? e.callId ?? e.id, e]));
let orig = '';
for (const e of events) {
  const m = JSON.stringify(e).match(/\/tmp\/hf-exp4-[A-Za-z0-9]{6}/);
  if (m) { orig = m[0]; break; }
}
const fix = (s: string) => (orig ? s.split(orig).join(work) : s);
const abs = (p: string) => (path.isAbsolute(fix(p)) ? fix(p) : path.join(work, p));
let applied = 0, failed = 0;
for (const e of events) {
  if (e.type !== 'tool.start') continue;
  const { name, input, id } = e.call;
  const end = ends.get(id);
  const isErr = !end || end.denied || (end.result?.isError || end.isError || end.ok === false);
  if (isErr && name !== 'bash') continue;
  try {
    if (name === 'write') { mkdirSync(path.dirname(abs(input.path)), { recursive: true }); writeFileSync(abs(input.path), input.content); }
    else if (name === 'edit' || name === 'multi_edit') {
      const f = abs(input.path); let t = readFileSync(f, 'utf8');
      for (const ed of name === 'edit' ? [input] : input.edits) t = ed.replace_all ? t.split(ed.old_string).join(ed.new_string) : t.replace(ed.old_string, () => ed.new_string);
      writeFileSync(f, t);
    } else if (name === 'bash') { try { execSync(fix(input.command), { cwd: work, stdio: 'ignore', timeout: 60_000, shell: '/bin/bash' }); } catch {} }
    else continue;
    applied++;
  } catch (err) { failed++; console.error('replay failed', name, (err as Error).message.slice(0, 100)); }
}
const final = [...events].reverse().find((e) => e.type === 'message' && e.message?.role === 'assistant');
const finalText = (final?.message?.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n');
console.log(`orig=${orig} applied=${applied} failed=${failed} work=${work}`);
const g = grade4(task, work, finalText);
console.log(g.lines.join('\n'));
