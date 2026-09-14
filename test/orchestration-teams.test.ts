import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runAgent } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { LocalEnvironment } from '../src/env/local.ts';
import { TaskBoard, taskBoardTools } from '../src/orchestration/index.ts';
import type { ModelRequest } from '../src/core/types.ts';

async function raceOn(board: TaskBoard, contenders: number) {
  await board.create({ id: 'build', title: 'Build the parser' });
  const results = await Promise.all(Array.from({ length: contenders }, (_, i) => board.claim(`agent-${i}`, 'build')));
  return results;
}

test('task board (memory env, in-process atomicity): concurrent claims → exactly one winner', async () => {
  const board = TaskBoard.forEnvironment(new MemoryEnvironment());
  assert.equal(board.store.atomicity, 'in-process');
  const results = await raceOn(board, 2);
  assert.equal(results.filter((r) => r.ok).length, 1);
  const loser = results.find((r) => !r.ok);
  assert.ok(loser && !loser.ok);
  assert.match(loser.reason, /claimed by agent-/);
  const many = TaskBoard.forEnvironment(new MemoryEnvironment());
  assert.equal((await raceOn(many, 12)).filter((r) => r.ok).length, 1);
});

test('task board (host filesystem, link(2)): concurrent claims across board instances → one winner', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hforge-board-'));
  try {
    const a = TaskBoard.onDisk(dir);
    const b = TaskBoard.onDisk(dir); // separate instances = separate "processes" as far as the store is concerned
    await a.create({ id: 't1', title: 'one' });
    const results = await Promise.all([a.claim('alice', 't1'), b.claim('bob', 't1'), a.claim('carol', 't1'), b.claim('dave', 't1')]);
    assert.equal(results.filter((r) => r.ok).length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('task board (local env via shell ln): concurrent claims → one winner', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hforge-board-env-'));
  try {
    const env = new LocalEnvironment({ cwd: dir });
    const board = TaskBoard.forEnvironment(env);
    assert.equal(board.store.atomicity, 'cross-process');
    const results = await raceOn(board, 4);
    assert.equal(results.filter((r) => r.ok).length, 1);
    const winner = results.find((r) => r.ok);
    assert.ok(winner && winner.ok);
    const done = await board.complete('build', winner.claim.token, { report: 'parser built' });
    assert.equal(done.ok, true);
    assert.equal((await board.get('build'))?.status, 'done');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('task board: TTL expiry takeover is single-winner; stale holders cannot complete; deps block; notes', async () => {
  let now = 1_000_000;
  const env = new MemoryEnvironment();
  const board = TaskBoard.forEnvironment(env, { ttlMs: 60_000, now: () => now });
  await board.create({ id: 'a', title: 'first' });
  await board.create({ id: 'b', title: 'second', deps: ['a'] });

  const blocked = await board.claim('x', 'b');
  assert.equal(blocked.ok, false);
  assert.match(!blocked.ok ? blocked.reason : '', /blocked/);

  const first = await board.claim('slow');
  assert.ok(first.ok);
  assert.equal(first.task.id, 'a', 'auto-claim picks the first open, unblocked task');
  assert.equal((await board.list({ status: 'claimed' })).length, 1);

  now += 61_000; // claim expired
  const takeovers = await Promise.all([board.claim('p', 'a'), board.claim('q', 'a'), board.claim('r', 'a')]);
  const winners = takeovers.filter((t) => t.ok);
  assert.equal(winners.length, 1);
  const w = winners[0];
  assert.ok(w.ok);
  assert.equal(w.tookOverFrom?.agent, 'slow');

  const stale = await board.complete('a', first.claim.token, { report: 'late' });
  assert.equal(stale.ok, false);
  assert.match(!stale.ok ? stale.reason : '', /no longer hold/);

  await board.note('a', w.claim.agent, 'halfway there');
  const gateRejects = await board.complete('a', w.claim.token, { report: 'done?' }, async () => ({ pass: false, feedback: 'tests fail' }));
  assert.equal(gateRejects.ok, false);
  assert.ok(await board.renew('a', w.claim.token), 'claim kept after gate rejection');
  const ok = await board.complete('a', w.claim.token, { report: 'done' });
  assert.equal(ok.ok, true);
  assert.equal((await board.get('b'))?.status, 'open', 'dependency satisfied');
  assert.deepEqual((await board.notes('a')).map((n) => n.text), ['halfway there']);
  const leftovers = (await env.listDir('.harness/board/locks').catch(() => [])).map((e) => e.name);
  assert.deepEqual(leftovers, [], 'lock and takeover markers cleaned up on completion');
});

test('taskBoardTools: two agents share one board through tools', async () => {
  const env = new MemoryEnvironment();
  const board = TaskBoard.forEnvironment(env);
  await board.create({ id: 'fe', title: 'Frontend' });
  await board.create({ id: 'be', title: 'Backend' });
  const lastResult = (req: ModelRequest) => {
    const part = req.messages[req.messages.length - 1].content.find((p) => p.type === 'tool_result');
    return part && part.type === 'tool_result' ? { text: String(part.content), isError: !!part.isError } : { text: '', isError: false };
  };
  const seen: Record<string, string[]> = { alice: [], bob: [] };
  const script = (who: 'alice' | 'bob', id: string) =>
    new ScriptedProvider([
      { toolCalls: [{ name: 'board_claim', input: { task_id: id } }] },
      (req) => (seen[who].push(lastResult(req).text), { toolCalls: [{ name: 'board_claim', input: { task_id: who === 'alice' ? 'be' : 'fe' } }] }),
      (req) => (seen[who].push(lastResult(req).text), { toolCalls: [{ name: 'board_note', input: { task_id: id, text: `${who} owns ${id}` } }] }),
      { toolCalls: [{ name: 'board_complete', input: { task_id: id, report: `${id} shipped` } }] },
      (req) => (seen[who].push(lastResult(req).text), { toolCalls: [{ name: 'board_list', input: {} }] }),
      (req) => (seen[who].push(lastResult(req).text), { text: 'finished' }),
    ]);
  const tools = taskBoardTools(board);
  const [ra, rb] = await Promise.all([
    runAgent({ name: 'alice', provider: script('alice', 'fe'), model: 'm', env, tools }, 'work'),
    runAgent({ name: 'bob', provider: script('bob', 'be'), model: 'm', env, tools }, 'work'),
  ]);
  assert.equal(ra.status, 'completed');
  assert.equal(rb.status, 'completed');
  assert.match(seen.alice[0], /Claimed task fe/);
  assert.match(seen.bob[0], /Claimed task be/);
  // Each agent's attempt to grab the other's task fails (or reports it done), never double-claims.
  assert.ok(seen.alice[1].match(/claimed by bob|already done/), seen.alice[1]);
  assert.match(seen.alice[2], /marked done/);
  assert.match(seen.alice[3], /\[done\] fe/);
  const all = await board.list();
  assert.deepEqual(
    all.map((t) => [t.id, t.status, t.completedBy]).sort(),
    [
      ['be', 'done', 'bob'],
      ['fe', 'done', 'alice'],
    ],
  );
  assert.ok(tools.find((t) => t.name === 'board_list')?.annotations?.readOnly);
  assert.equal(taskBoardTools(board, { allowCreate: true }).some((t) => t.name === 'board_create'), true);
});
