import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { LocalEnvironment } from '../src/env/local.ts';
import { readTool, listTool } from '../src/tools/fs.ts';
import { globTool, grepTool, globToRegExp as searchGlob } from '../src/tools/search.ts';
import { applyHunks, parsePatch } from '../src/tools/apply-patch.ts';
import type { Environment, SessionHandle, Tool, ToolContext, ToolResult } from '../src/core/types.ts';

function runner(tool: Tool, env: Environment) {
  const ctx: ToolContext = {
    callId: 't1',
    env,
    signal: new AbortController().signal,
    session: { id: 'ses-test', state: new Map<string, unknown>() } as unknown as SessionHandle,
  };
  return async (input: Record<string, unknown> = {}) => {
    const r = (await tool.execute(input as never, ctx)) as ToolResult;
    return { text: String(r.content ?? ''), isError: !!r.isError, meta: r.meta as Record<string, unknown> | undefined };
  };
}

const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n';

test('read: an offset past the end of the file says so instead of returning nothing', async () => {
  const read = runner(readTool(), new MemoryEnvironment({ 'app.ts': numbered(10) }));
  for (const offset of [12, 40, 9999]) {
    const r = await read({ path: 'app.ts', offset });
    assert.notEqual(r.text.trim(), '', `offset ${offset} returned an empty result`);
    assert.match(r.text, /past the end/);
    assert.match(r.text, /11 lines/);
    assert.doesNotMatch(r.text, /line \d/);
  }
  // control: the last (empty) line and ordinary paging are unchanged
  assert.match((await read({ path: 'app.ts', offset: 11 })).text, /^\s*11\t$/);
  assert.match((await read({ path: 'app.ts', offset: 9, limit: 1 })).text, /^\s*9\tline 9\n\n\[2 more lines; continue with offset=10\]$/);
});

test('ls: a file or a missing path is not reported as an empty directory', async () => {
  const ls = runner(listTool(), new MemoryEnvironment({ 'docs/a.md': 'x\n' }));
  const file = await ls({ path: 'docs/a.md' });
  assert.equal(file.isError, true, file.text);
  assert.match(file.text, /is a file.*use read/);
  const missing = await ls({ path: 'docs/nope' });
  assert.equal(missing.isError, true, missing.text);
  assert.match(missing.text, /no such path/i);
  // control: listings, the default path and an empty workspace root are unchanged
  assert.equal((await ls({ path: 'docs' })).text, 'a.md');
  assert.equal((await ls()).text, 'docs/');
  const empty = await runner(listTool(), new MemoryEnvironment())();
  assert.deepEqual([empty.text, empty.isError], ['(empty)', false]);
});

test('ls: an empty directory on a real filesystem still says (empty)', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'hforge-ls-'));
  try {
    mkdirSync(path.join(dir, 'emptydir'));
    writeFileSync(path.join(dir, 'a.txt'), 'a');
    const ls = runner(listTool(), new LocalEnvironment({ cwd: dir }));
    assert.deepEqual(await ls({ path: 'emptydir' }), { text: '(empty)', isError: false, meta: undefined });
    assert.match((await ls({ path: 'a.txt' })).text, /is a file/);
    assert.match((await ls({ path: 'gone' })).text, /no such path/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const MODULE = ['import os', 'import json', '', 'def main():', "    load('x')", ''].join('\n');
const hunksOf = (patch: string) => {
  const op = parsePatch(patch)[0];
  assert.equal(op.kind, 'update');
  return (op as Extract<typeof op, { kind: 'update' }>).hunks;
};

test('apply_patch: a pure-insertion hunk lands at its @@ anchor, not at end-of-file', () => {
  const hunks = hunksOf(['*** Begin Patch', '*** Update File: m.py', '@@ import os', '+import sys', '@@ def main():', '+    # step 1', '*** End Patch'].join('\n'));
  assert.equal(applyHunks(MODULE, hunks, 'm.py'), MODULE.replace('import os\n', 'import os\nimport sys\n').replace('def main():\n', 'def main():\n    # step 1\n'));
  // control: no anchor, or an anchor that is not found, still appends
  assert.equal(applyHunks(MODULE, [{ header: '', lines: [{ op: '+', text: 'X = 1' }] }], 'm.py'), MODULE + 'X = 1\n');
  assert.equal(applyHunks(MODULE, [{ header: 'def nope():', lines: [{ op: '+', text: 'X = 1' }] }], 'm.py'), MODULE + 'X = 1\n');
});

test('search fallback: a missing search root is an error, not "no matches"', async () => {
  const env = new MemoryEnvironment({ 'src/a.ts': 'export const one = 1;\n' });
  const grep = runner(grepTool(), env);
  const glob = runner(globTool(), env);
  const g = await grep({ pattern: 'export', path: 'nope' });
  assert.equal(g.isError, true, g.text);
  assert.match(g.text, /no such file or directory/);
  const gl = await glob({ pattern: '*.ts', path: 'nope' });
  assert.equal(gl.isError, true, gl.text);
  assert.match(gl.text, /no such directory/);
  // control
  assert.match((await grep({ pattern: 'zzz', path: 'src' })).text, /^No matches/);
  assert.match((await grep({ pattern: 'one', path: 'src/a.ts' })).text, /a\.ts:1:export const one/);
  assert.equal((await glob({ pattern: '**/*.ts' })).text, 'src/a.ts');
});

test('search with ripgrep: a failed rg run is reported, not mistaken for an empty result', { skip: process.platform === 'win32' }, async () => {
  // A stand-in `rg` that fails the way ripgrep does on a bad regex/glob: message on stderr, exit 2.
  const dir = mkdtempSync(path.join(tmpdir(), 'hforge-rg-'));
  try {
    const bin = path.join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'rg'), '#!/bin/sh\necho "rg: regex parse error: unclosed group" >&2\nexit 2\n');
    chmodSync(path.join(bin, 'rg'), 0o755);
    mkdirSync(path.join(dir, 'ws'));
    const env = new LocalEnvironment({ cwd: path.join(dir, 'ws'), env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    const g = await runner(grepTool(), env)({ pattern: 'export (' });
    assert.equal(g.isError, true, g.text);
    assert.match(g.text, /regex parse error/);
    const gl = await runner(globTool(), env)({ pattern: '{' });
    assert.equal(gl.isError, true, gl.text);
    assert.match(gl.text, /regex parse error/);
    // control: exit 1 (ran, found nothing) is still an ordinary empty result
    writeFileSync(path.join(bin, 'rg'), '#!/bin/sh\nexit 1\n');
    const env2 = new LocalEnvironment({ cwd: path.join(dir, 'ws'), env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    const none = await runner(grepTool(), env2)({ pattern: 'x' });
    assert.deepEqual([none.isError, /^No matches/.test(none.text)], [false, true], none.text);
    // control: rg killed by SIGPIPE because head stopped reading is not an error either
    writeFileSync(path.join(bin, 'rg'), '#!/bin/sh\nyes "a.ts:1:x"\n');
    const env3 = new LocalEnvironment({ cwd: path.join(dir, 'ws'), env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    const many = await runner(grepTool(), env3)({ pattern: 'x', limit: 3 });
    assert.equal(many.isError, false, many.text);
    assert.match(many.text, /^a\.ts:1:x\na\.ts:1:x\na\.ts:1:x\n\[more matches; narrow the search\]$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('search fallback: an empty in-memory workspace root is searchable, not "missing"', async () => {
  const env = new MemoryEnvironment();
  assert.deepEqual(await runner(grepTool(), env)({ pattern: 'x' }), { text: 'No matches for /x/', isError: false, meta: undefined });
  assert.deepEqual(await runner(globTool(), env)({ pattern: '*.ts' }), { text: 'No files match *.ts', isError: false, meta: undefined });
});

/** Compile globs in a child process with a timeout: a hang must fail the test, not stall the suite. */
function compileInChild(module: string, patterns: string[]): string[] {
  const script = `const m = await import(${JSON.stringify(module)}); process.stdout.write(JSON.stringify(process.argv.slice(1).map((p) => m.globToRegExp(p).source)));`;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script, ...patterns], { encoding: 'utf8', timeout: 15_000 }));
}

test('globToRegExp: malformed or nested braces neither hang nor throw (tools and overlay hook runtime agree)', () => {
  const patterns = ['src/{a,b', 'a}b', '{*.ts,*.js}', '{a,{b,c}}.ts', 'src/{a,b{1,2}}/x.ts', '**/*.{md,mdx}', 'a[bc]'];
  const fromTools = compileInChild(new URL('../src/tools/search.ts', import.meta.url).href, patterns);
  const fromHooks = compileInChild(new URL('../src/overlays/claude-code/hooks/_lib.mjs', import.meta.url).href, patterns);
  assert.deepEqual(fromHooks, fromTools, 'the hook runtime port drifted from src/tools/search.ts');
  assert.ok(searchGlob('src/{a,b').test('src/{a,b'), 'an unterminated { is literal');
  assert.ok(!searchGlob('src/{a,b').test('src/a'));
  assert.ok(searchGlob('a}b').test('a}b'));
  const alt = searchGlob('{*.ts,*.js}');
  assert.deepEqual(['a.ts', 'b.js', 'c.py', 'd/a.ts'].map((p) => alt.test(p)), [true, true, false, false]);
  const nested = searchGlob('{a,{b,c}}.ts');
  assert.deepEqual(['a.ts', 'b.ts', 'c.ts', 'd.ts'].map((p) => nested.test(p)), [true, true, true, false]);
  assert.ok(searchGlob('src/{a,b{1,2}}/x.ts').test('src/b2/x.ts'));
  assert.ok(!searchGlob('src/{a,b{1,2}}/x.ts').test('src/b3/x.ts'));
  // control: existing semantics
  assert.ok(searchGlob('**/*.{md,mdx}').test('docs/a.mdx'));
  assert.ok(searchGlob('a/**/b').test('a/b'));
  assert.ok(searchGlob('a[bc]').test('a[bc]'), 'brackets stay literal here');
});
