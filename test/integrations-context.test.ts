import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseFrontmatter, parseYamlSubset, stringifyFrontmatter, asStringList } from '../src/integrations/frontmatter.ts';
import { globToRegExp, jailPath, matchGlob } from '../src/integrations/util.ts';
import { loadSkills, renderSkillListing, skillsPlugin } from '../src/integrations/skills.ts';
import { expandImports, findProjectRoot, instructionsPlugin, loadInstructions, stripHtmlComments } from '../src/integrations/instructions.ts';
import { anthropicMemoryToolHandler, memoryPlugin, memoryStore, renderMemorySection } from '../src/integrations/memory.ts';
import { runAgent, Session } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { LocalEnvironment } from '../src/env/local.ts';
import { fsTools } from '../src/tools/fs.ts';
import type { ContextStrategy, ModelRequest } from '../src/core/types.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-ctx-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function write(rel: string, content: string): string {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

function lastToolResults(req: ModelRequest): Array<{ content: unknown; isError?: boolean }> {
  return req.messages[req.messages.length - 1].content.filter((p) => p.type === 'tool_result') as Array<{ content: unknown; isError?: boolean }>;
}

function allText(req: ModelRequest): string {
  return JSON.stringify(req.messages);
}

// ---------------------------------------------------------------------------
// Frontmatter + globs + jail
// ---------------------------------------------------------------------------

test('frontmatter: scalars, quotes, lists, block scalars, folded plain scalars, maps, comments', () => {
  const text = [
    '---',
    'name: pdf-tools   # comment',
    "description: 'It''s for PDFs: extract text'",
    'long: this description',
    '  wraps onto the next line',
    'allowed-tools: Bash(git log:*) Read',
    'paths:',
    '  - "src/**/*.ts"',
    '  - docs/*.md',
    'flow: [a, "b c", 3]',
    'body: |',
    '  line one',
    '    indented',
    'folded: >-',
    '  one',
    '  two',
    'metadata:',
    '  author: me',
    '  version: 1.2',
    'enabled: true',
    'count: 42',
    'nothing: ~',
    '---',
    '# Body',
    'text',
  ].join('\n');
  const fm = parseFrontmatter(text);
  assert.equal(fm.hasFrontmatter, true);
  assert.deepEqual(fm.errors, []);
  assert.equal(fm.data.name, 'pdf-tools');
  assert.equal(fm.data.description, "It's for PDFs: extract text");
  assert.equal(fm.data.long, 'this description wraps onto the next line');
  assert.deepEqual(asStringList(fm.data['allowed-tools'], true), ['Bash(git log:*)', 'Read']);
  assert.deepEqual(fm.data.paths, ['src/**/*.ts', 'docs/*.md']);
  assert.deepEqual(fm.data.flow, ['a', 'b c', 3]);
  assert.equal(fm.data.body, 'line one\n  indented\n');
  assert.equal(fm.data.folded, 'one two');
  assert.deepEqual(fm.data.metadata, { author: 'me', version: 1.2 });
  assert.equal(fm.data.enabled, true);
  assert.equal(fm.data.count, 42);
  assert.equal(fm.data.nothing, null);
  assert.equal(fm.body, '# Body\ntext');
  const round = parseFrontmatter(stringifyFrontmatter({ name: 'x: y', list: ['a', '#b'], n: 'true', meta: { k: 'v' } }, 'hello\n'));
  assert.deepEqual(round.data, { name: 'x: y', list: ['a', '#b'], n: 'true', meta: { k: 'v' } });
  assert.equal(parseFrontmatter('no frontmatter').hasFrontmatter, false);
});

test('globs and path jail', () => {
  assert.ok(matchGlob('src/**/*.ts', 'src/a/b/c.ts'));
  assert.ok(matchGlob('src/**/*.ts', 'src/c.ts'));
  assert.ok(!matchGlob('src/**/*.ts', 'lib/c.ts'));
  assert.ok(matchGlob('*.md', 'docs/deep/readme.md'));
  assert.ok(matchGlob('**/*.{test,spec}.ts', 'a/b.spec.ts'));
  assert.ok(matchGlob('src/[ab]?.js', 'src/a1.js'));
  assert.ok(!globToRegExp('docs/*.md').test('docs/a/b.md'));
  const jail = path.join(root, 'jail');
  fs.mkdirSync(jail, { recursive: true });
  assert.equal(jailPath(jail, 'a/b.md'), path.join(jail, 'a/b.md'));
  assert.throws(() => jailPath(jail, '../x'), /outside/);
  assert.throws(() => jailPath(jail, '%2e%2e%2fx'), /outside/);
  fs.symlinkSync(os.tmpdir(), path.join(jail, 'link'));
  assert.throws(() => jailPath(jail, 'link/evil.md'), /symlink/);
});

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

test('skills: discovery, validation warnings, budgeted listing, progressive disclosure via tool', async () => {
  write('skills/pdf-tools/SKILL.md', '---\nname: pdf-tools\ndescription: Extract text and tables from PDF files. Use when the user mentions PDFs.\nallowed-tools: Bash(python:*) Read\nwhen_to_use: Any PDF task\n---\n# PDF tools\n\nRun scripts/extract.py first.\n');
  write('skills/pdf-tools/scripts/extract.py', 'print("hi")\n');
  write('skills/pdf-tools/references/api.md', '# API\nDetails.\n');
  write('skills/group/nested-skill/SKILL.md', '---\ndescription: A nested skill\n---\nNested body\n');
  write('skills/Bad_Name/SKILL.md', '---\nname: Bad_Name\ndescription: bad name\n---\nbody\n');
  write('skills/no-desc/SKILL.md', '---\nname: no-desc\n---\nbody\n');
  write('skills/hidden/SKILL.md', '---\ndescription: user only\ndisable-model-invocation: true\n---\nsecret\n');
  write('skills2/pdf-tools/SKILL.md', '---\nname: pdf-tools\ndescription: duplicate\n---\ndup\n');

  const { skills, warnings } = loadSkills([path.join(root, 'skills'), path.join(root, 'skills2')]);
  assert.deepEqual(skills.map((s) => s.name).sort(), ['Bad_Name', 'hidden', 'nested-skill', 'pdf-tools']);
  assert.ok(warnings.some((w) => /missing required "description"/.test(w)));
  assert.ok(warnings.some((w) => /lowercase/.test(w)));
  assert.ok(warnings.some((w) => /duplicate skill name "pdf-tools"/.test(w)));
  const pdf = skills.find((s) => s.name === 'pdf-tools')!;
  assert.deepEqual(pdf.allowedTools, ['Bash(python:*)', 'Read']);

  const listing = renderSkillListing(skills);
  assert.match(listing, /- pdf-tools: Extract text[\s\S]*When to use: Any PDF task/);
  assert.doesNotMatch(listing, /hidden/);
  const tiny = renderSkillListing(skills, { budgetChars: 420 });
  assert.ok(tiny.length <= 520, `listing within budget (got ${tiny.length})`);
  assert.match(tiny, /more skill\(s\) not listed|…/);

  const plugin = skillsPlugin({ dirs: path.join(root, 'skills') });
  assert.equal(plugin.tools!.length, 1);
  const provider = new ScriptedProvider([
    (req) => {
      assert.match(req.system.map((b) => b.text).join('\n'), /# Skills[\s\S]*pdf-tools/);
      assert.doesNotMatch(allText(req), /Run scripts\/extract.py/, 'body not loaded upfront');
      return { toolCalls: [{ name: 'skill', input: { name: 'pdf-tools' } }, { name: 'skill', input: { name: 'pdf-tools', file: 'references/api.md' } }, { name: 'skill', input: { name: 'pdf-tools', file: '../group/nested-skill/SKILL.md' } }, { name: 'skill', input: { name: 'hidden' } }] };
    },
    (req) => {
      const [body, file, escape, hidden] = lastToolResults(req);
      assert.match(String(body.content), /<skill name="pdf-tools"[\s\S]*Run scripts\/extract.py[\s\S]*Bundled files[\s\S]*references\/api.md[\s\S]*scripts\/extract.py[\s\S]*Bash\(python:\*\)/);
      assert.match(String(file.content), /# API/);
      assert.equal(escape.isError, true);
      assert.equal(hidden.isError, true);
      return { text: 'ok' };
    },
  ]);
  const session = new Session({ provider, model: 't', env: new MemoryEnvironment(), plugins: [plugin] });
  const r = await session.run('extract the pdf');
  assert.equal(r.status, 'completed');
  assert.deepEqual([...(session.state.get('skills.loaded') as Set<string>)], ['pdf-tools']);
});

// ---------------------------------------------------------------------------
// Instructions
// ---------------------------------------------------------------------------

test('instructions: root-marker walk, root-first order, comments stripped, imports (depth, jail, cycles), budget', () => {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  write('AGENTS.md', 'OUTSIDE THE REPO — must not load\n');
  write('repo/AGENTS.md', '# Root rules\n<!-- maintainer note: secret -->\nUse pnpm.\n@docs/style.md\nSee @docs/extra.md for more.\n```\n<!-- kept in code -->\n@docs/not-imported.md\n```\n');
  write('repo/CLAUDE.md', 'claude file (not loaded in first mode)\n');
  write('repo/docs/style.md', 'Style: 2 spaces.\n@deeper1.md\n');
  write('repo/docs/extra.md', 'Extra doc. @AGENTS.md cycle back\n');
  write('repo/docs/not-imported.md', 'SHOULD NOT APPEAR\n');
  write('repo/docs/deeper1.md', 'd1\n@deeper2.md\n');
  write('repo/docs/deeper2.md', 'd2\n@deeper3.md\n');
  write('repo/docs/deeper3.md', 'd3\n@deeper4.md\n');
  write('repo/docs/deeper4.md', 'd4 too deep\n');
  write('repo/docs/escape.md', '@../../AGENTS.md\n');
  write('repo/packages/app/AGENTS.md', 'App-specific: run app tests.\n@../../docs/escape.md\n');
  write('repo/packages/app/src/index.ts', 'export {}\n');

  assert.equal(findProjectRoot(path.join(repo, 'packages/app')), repo);
  const loaded = loadInstructions({ cwd: path.join(repo, 'packages/app'), rulesDir: false });
  assert.deepEqual(loaded.files.map((f) => f.relPath), ['AGENTS.md', 'packages/app/AGENTS.md']);
  const t = loaded.text;
  assert.ok(t.indexOf('Use pnpm') < t.indexOf('App-specific'), 'root first, nearest last');
  assert.doesNotMatch(t, /maintainer note/);
  assert.match(t, /<!-- kept in code -->/);
  assert.doesNotMatch(t, /SHOULD NOT APPEAR/);
  assert.doesNotMatch(t, /OUTSIDE THE REPO/);
  assert.match(t, /Style: 2 spaces\.\nd1\nd2\nd3/);
  assert.doesNotMatch(t, /too deep/);
  assert.ok(loaded.warnings.some((w) => /max import depth/.test(w)));
  assert.match(t, /\(Imported from @docs\/extra\.md:\)\nExtra doc/);
  assert.doesNotMatch(t, /claude file/);

  const all = loadInstructions({ cwd: repo, perDirectory: 'all', rulesDir: false });
  assert.match(all.text, /claude file/);

  const budget = loadInstructions({ cwd: path.join(repo, 'packages/app'), maxBytes: 250, rulesDir: false });
  assert.equal(budget.truncated, true);
  assert.ok(Buffer.byteLength(budget.text) < 700);
  assert.match(budget.text, /truncated|not loaded/);

  const untrusted = loadInstructions({ cwd: repo, untrusted: true, rulesDir: false });
  assert.match(untrusted.text, /may have been written by third parties/);
  assert.equal(stripHtmlComments('a<!-- x\ny -->b'), 'ab');
  const ctx = { root: repo, maxDepth: 4, included: new Set<string>(), warnings: [] as string[], imports: [] as string[] };
  assert.equal(expandImports('email me at a@b.com or @nobody', path.join(repo, 'AGENTS.md'), ctx), 'email me at a@b.com or @nobody');
});

test('instructionsPlugin: system section, path-scoped rules and nested files appended once per epoch, refresh at epoch', async () => {
  const repo = path.join(root, 'repo2');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  write('repo2/AGENTS.md', 'Root v1\n');
  write('repo2/.harness/rules/always.md', '# Always\nNever commit secrets.\n');
  write('repo2/.harness/rules/tests.md', '---\npaths:\n  - "**/*.test.ts"\n---\nTests use node:test.\n');
  write('repo2/.harness/rules/sql.md', '---\npaths: "db/**"\n---\nSQL rule.\n');
  write('repo2/src/a.test.ts', 'test\n');
  write('repo2/src/b.test.ts', 'test\n');
  write('repo2/src/AGENTS.md', 'Nested src instructions.\n');
  write('repo2/README.md', 'readme\n');

  const plugin = instructionsPlugin({ cwd: repo });
  const env = new LocalEnvironment({ cwd: repo });
  let resetDone = false;
  const context: ContextStrategy = {
    name: 'reset-once',
    async maybeTransition(state) {
      if (resetDone || state.messages.length < 9) return null;
      resetDone = true;
      return { reason: 'test', seed: [{ role: 'user', content: [{ type: 'text', text: 'continue' }] }] };
    },
  };
  const provider = new ScriptedProvider([
    (req) => {
      const sys = req.system.map((b) => b.text).join('\n');
      assert.match(sys, /Root v1/);
      assert.match(sys, /Never commit secrets/);
      assert.doesNotMatch(sys, /Tests use node:test/);
      return { toolCalls: [{ name: 'read', input: { path: 'README.md' } }] };
    },
    (req) => {
      assert.doesNotMatch(allText(req), /Tests use node:test|Nested src/);
      return { toolCalls: [{ name: 'read', input: { path: 'src/a.test.ts' } }] };
    },
    (req) => {
      const last = JSON.stringify(req.messages[req.messages.length - 1]);
      assert.match(last, /Tests use node:test/);
      assert.match(last, /Nested src instructions/);
      assert.doesNotMatch(last, /SQL rule/);
      fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'Root v2\n');
      return { toolCalls: [{ name: 'read', input: { path: 'src/b.test.ts' } }] };
    },
    (req) => {
      const last = JSON.stringify(req.messages[req.messages.length - 1]);
      assert.doesNotMatch(last, /Tests use node:test/, 'rule fires once per epoch');
      assert.match(req.system.map((b) => b.text).join('\n'), /Root v1/, 'prefix frozen within the epoch');
      return { toolCalls: [{ name: 'read', input: { path: 'src/b.test.ts' } }] };
    },
    (req) => {
      assert.ok(resetDone);
      assert.match(req.system.map((b) => b.text).join('\n'), /Root v2/, 'refreshed at the new epoch');
      return { toolCalls: [{ name: 'read', input: { path: 'src/b.test.ts' } }] };
    },
    (req) => {
      assert.match(JSON.stringify(req.messages[req.messages.length - 1]), /Tests use node:test/, 'rule re-fires in the new epoch');
      return { text: 'done' };
    },
  ]);
  const r = await runAgent({ provider, model: 't', env, tools: fsTools(), plugins: [plugin], context }, 'go');
  assert.equal(r.status, 'completed', r.reason ?? '');
});

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

test('memoryStore: write/update/delete maintain the index; search; jail; staleness stamps', async () => {
  const dir = path.join(root, 'mem1');
  let t = 0;
  const store = memoryStore(dir, { now: () => new Date(Date.UTC(2026, 8, 14, 12, 0, t++)) });
  const { entry, created } = await store.write({ name: 'Testing preferences', type: 'feedback', description: 'User wants integration tests, not mocks', content: 'Prefer real DB in tests.\nWhy: mocks hid a migration bug.' });
  assert.equal(created, true);
  assert.equal(entry.file, 'testing-preferences.md');
  assert.equal(entry.modified, '2026-09-14T12:00:00.000Z');
  await store.write({ name: 'Deploy dashboard', type: 'reference', description: 'Grafana board for deploys', content: 'https://grafana.example/d/deploys' });
  await assert.rejects(store.write({ name: 'testing preferences', type: 'feedback', description: 'dup', content: 'x' }, { mode: 'create' }), /already exists/);
  let idx = await store.readIndex();
  assert.match(idx, /^# Memory Index/);
  assert.match(idx, /- \[Testing preferences\]\(testing-preferences\.md\) — User wants integration tests, not mocks/);
  assert.match(idx, /deploy-dashboard\.md/);

  const upd = await store.update('Testing preferences', { oldString: 'real DB', newString: 'a real Postgres', description: 'Integration tests hit real Postgres' });
  assert.match(upd.content, /a real Postgres/);
  assert.notEqual(upd.modified, entry.modified);
  idx = await store.readIndex();
  assert.equal(idx.match(/testing-preferences\.md/g)!.length, 1, 'updated in place, not duplicated');
  assert.match(idx, /Integration tests hit real Postgres/);
  await assert.rejects(store.update('Testing preferences', { oldString: 'nope', newString: 'x' }), /not found/);

  const hits = await store.search('postgres tests');
  assert.equal(hits[0].name, 'Testing preferences');
  assert.equal((await store.search('grafana', { types: ['feedback'] })).length, 0);
  assert.throws(() => store.resolve('../escape.md'), /outside/);
  assert.equal(await store.read('../../etc/passwd.md').catch((e: Error) => e.message).then((v) => (typeof v === 'string' ? 'threw' : v)), 'threw');

  assert.equal(await store.delete('Deploy dashboard'), true);
  assert.doesNotMatch(await store.readIndex(), /deploy-dashboard/);
  assert.equal((await store.list()).length, 1);
  const mode = fs.statSync(path.join(dir, 'testing-preferences.md')).mode & 0o777;
  assert.equal(mode, 0o600);
});

test('memoryPlugin: index in system section (budgeted), tool writes append results not prefix edits, over-budget reminder', async () => {
  const dir = path.join(root, 'mem2');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'MEMORY.md'), `# Memory Index\n${Array.from({ length: 5 }, (_, i) => `- [m${i}](m${i}.md) — memory ${i}`).join('\n')}\n`);
  const plugin = memoryPlugin({ dir, scope: 'project', indexBudgetLines: 6 });
  const section = renderMemorySection(plugin.store, { scope: 'project', indexBudgetLines: 3 });
  assert.match(section, /first 3 are shown/);
  const provider = new ScriptedProvider([
    (req) => {
      const sys = req.system.map((b) => b.text).join('\n');
      assert.match(sys, /# Memory \(scope: project\)[\s\S]*<memory-index>[\s\S]*m4\.md/);
      return { toolCalls: [{ name: 'memory', input: { command: 'create', name: 'Release freeze', type: 'project', description: 'Merge freeze starts 2026-09-18', content: 'Mobile release branch cut.' } }] };
    },
    (req) => {
      const [res] = lastToolResults(req);
      assert.match(String(res.content), /Created memory release-freeze\.md/);
      assert.doesNotMatch(req.system.map((b) => b.text).join('\n'), /release-freeze/, 'prefix unchanged within the epoch');
      assert.match(JSON.stringify(req.messages[req.messages.length - 1]), /above the 6-line/);
      return { toolCalls: [{ name: 'memory', input: { command: 'view', name: 'Release freeze' } }, { name: 'memory', input: { command: 'view', path: '../../etc/hosts' } }, { name: 'memory', input: { command: 'search', query: 'freeze' } }, { name: 'memory', input: { command: 'create', name: 'x' } }] };
    },
    (req) => {
      const [view, escape, search, bad] = lastToolResults(req);
      assert.match(String(view.content), /type: project[\s\S]*1\tMobile release branch cut\./);
      assert.equal(escape.isError, true);
      assert.match(String(search.content), /Release freeze/);
      assert.equal(bad.isError, true);
      return { text: 'done' };
    },
  ]);
  const r = await runAgent({ provider, model: 't', env: new MemoryEnvironment(), plugins: [plugin] }, 'remember the freeze');
  assert.equal(r.status, 'completed', r.reason ?? '');
  assert.match(fs.readFileSync(path.join(dir, 'release-freeze.md'), 'utf8'), /^---\nname: Release freeze\ndescription: Merge freeze starts 2026-09-18\ntype: project\nmodified: /);
});

test('anthropicMemoryToolHandler: memory_20250818 commands, path validation, index sync', async () => {
  const dir = path.join(root, 'mem3');
  const h = anthropicMemoryToolHandler(dir);
  assert.equal(await h.execute({ command: 'create', path: '/memories/notes.md', file_text: '# Notes\nfirst line\nsecond line' }), 'File created successfully at: /memories/notes.md');
  await assert.rejects(h.execute({ command: 'create', path: '/memories/notes.md', file_text: 'x' }), /already exists/);
  assert.match(await h.execute({ command: 'view', path: '/memories' }), /^Here're the files and directories up to 2 levels deep in \/memories[\s\S]*\/memories\/notes\.md/);
  assert.equal(await h.execute({ command: 'view', path: '/memories/notes.md', view_range: [2, 3] }), "Here's the content of /memories/notes.md with line numbers:\n     2\tfirst line\n     3\tsecond line");
  assert.match(await h.execute({ command: 'str_replace', path: '/memories/notes.md', old_str: 'second', new_str: '2nd' }), /The memory file has been edited[\s\S]*3\t2nd line/);
  await assert.rejects(h.execute({ command: 'str_replace', path: '/memories/notes.md', old_str: 'line', new_str: 'x' }), /Multiple occurrences of old_str `line` in lines: 2, 3/);
  assert.equal(await h.execute({ command: 'insert', path: '/memories/notes.md', insert_line: 1, insert_text: 'inserted\n' }), 'The file /memories/notes.md has been edited.');
  assert.match(fs.readFileSync(path.join(dir, 'notes.md'), 'utf8'), /^# Notes\ninserted\nfirst line/);
  await assert.rejects(h.execute({ command: 'insert', path: '/memories/notes.md', insert_line: 99, insert_text: 'x' }), /Invalid `insert_line`/);
  await assert.rejects(h.execute({ command: 'view', path: '/memories/../secret' }), /escape/);
  await assert.rejects(h.execute({ command: 'view', path: '/etc/passwd' }), /must start with \/memories/);
  await assert.rejects(h.execute({ command: 'view', path: '/memoriesX/a' }), /must start with \/memories/);
  assert.match(fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8'), /\[notes\]\(notes\.md\) — inserted/);
  assert.equal(await h.execute({ command: 'rename', old_path: '/memories/notes.md', new_path: '/memories/journal.md' }), 'Successfully renamed /memories/notes.md to /memories/journal.md');
  const idx = fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8');
  assert.doesNotMatch(idx, /notes\.md/);
  assert.match(idx, /journal\.md/);
  await assert.rejects(h.execute({ command: 'delete', path: '/memories' }), /Cannot delete the \/memories directory itself/);
  assert.equal(await h.execute({ command: 'delete', path: '/memories/journal.md' }), 'Successfully deleted /memories/journal.md');
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'MEMORY.md'), 'utf8'), /journal/);

  const tool = h.tool();
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'memory', input: { command: 'create', path: '/memories/a.md', file_text: 'hello' } }, { name: 'memory', input: { command: 'create', path: '/memories/b.md' } }] },
    (req) => {
      const [a, b] = lastToolResults(req);
      assert.equal(a.content, 'File created successfully at: /memories/a.md');
      assert.match(String(b.content), /requires: file_text/);
      return { text: 'ok' };
    },
  ]);
  assert.equal((await runAgent({ provider, model: 't', env: new MemoryEnvironment(), tools: [tool] }, 'go')).status, 'completed');
});

test('frontmatter: comments after quoted scalars are stripped', () => {
  const r = parseFrontmatter('---\nname: "pdf-tools"   # skill id\ndescription: \'Fill PDFs\' # short\nhash: "a # b" # c\n---\nbody');
  assert.deepEqual(r.data, { name: 'pdf-tools', description: 'Fill PDFs', hash: 'a # b' });
});

test('skills: symlinked skill directories and SKILL.md files are discovered; symlink cycles terminate', () => {
  const base = path.join(root, 'sk-links');
  write('sk-links/real/linked-dir/SKILL.md', '---\nname: linked-dir\ndescription: does x\n---\nbody');
  write('sk-links/skills/linked-file/real.md', '---\nname: linked-file\ndescription: does y\n---\nbody');
  fs.symlinkSync(path.join(base, 'real', 'linked-dir'), path.join(base, 'skills', 'linked-dir'));
  fs.symlinkSync(path.join(base, 'skills', 'linked-file', 'real.md'), path.join(base, 'skills', 'linked-file', 'SKILL.md'));
  fs.symlinkSync(path.join(base, 'skills'), path.join(base, 'skills', 'loop'));
  const { skills, warnings } = loadSkills(path.join(base, 'skills'), { maxDepth: 6 });
  assert.deepEqual(skills.map((s) => s.name).sort(), ['linked-dir', 'linked-file']);
  assert.deepEqual(warnings, []);
});

test('memoryPlugin readOnly is enforced with commandSet anthropic', async () => {
  const dir = path.join(root, 'mem-ro');
  write('mem-ro/a.md', 'keep');
  const plugin = memoryPlugin({ dir, readOnly: true, commandSet: 'anthropic' });
  const tool = plugin.tools![0];
  assert.equal(tool.annotations?.readOnly, true);
  assert.deepEqual((tool.inputSchema as any).properties.command.enum, ['view']);
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'memory', input: { command: 'view', path: '/memories/a.md' } }, { name: 'memory', input: { command: 'create', path: '/memories/b.md', file_text: 'x' } }, { name: 'memory', input: { command: 'delete', path: '/memories/a.md' } }] },
    (req) => {
      const [view, create, del] = lastToolResults(req);
      assert.match(String(view.content), /1\tkeep/);
      assert.equal(create.isError, true);
      assert.equal(del.isError, true);
      return { text: 'done' };
    },
  ]);
  assert.equal((await runAgent({ provider, model: 't', env: new MemoryEnvironment(), plugins: [plugin] }, 'go')).status, 'completed');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.md']);
  assert.equal(fs.readFileSync(path.join(dir, 'a.md'), 'utf8'), 'keep');
});

test('anthropicMemoryToolHandler: str_replace/insert write exactly the edited text (frontmatter untouched)', async () => {
  const dir = path.join(root, 'mem-exact');
  const h = anthropicMemoryToolHandler(dir);
  const fm = '---\nname: a\n# keep this comment\ntags: [x, y]\n---\n';
  await h.execute({ command: 'create', path: '/memories/a.md', file_text: `${fm}L1 foo\nL2\n` });
  await h.execute({ command: 'str_replace', path: '/memories/a.md', old_str: 'foo', new_str: 'bar' });
  assert.equal(fs.readFileSync(path.join(dir, 'a.md'), 'utf8'), `${fm}L1 bar\nL2\n`);
  // Line 6 is "L1 bar" as the model last viewed it; inserting after it must land right below.
  await h.execute({ command: 'insert', path: '/memories/a.md', insert_line: 6, insert_text: 'X' });
  assert.equal(fs.readFileSync(path.join(dir, 'a.md'), 'utf8'), `${fm}L1 bar\nX\nL2\n`);
});
test('integrations globToRegExp: malformed classes and braces compile instead of throwing', () => {
  assert.ok(globToRegExp('[b-/]x').test('/x'), 'a descending range is literal members');
  assert.ok(globToRegExp('[b-/]x').test('-x'));
  assert.ok(!globToRegExp('[b-/]x').test('cx'));
  assert.ok(globToRegExp('[abc').test('[abc'), 'an unterminated [ is literal');
  assert.ok(globToRegExp('{a,b').test('{a,b'), 'an unterminated { is literal');
  assert.ok(globToRegExp('[]]').test(']'), 'a leading ] is a member');
  assert.ok(!globToRegExp('[!]a]').test('a'));
  assert.ok(globToRegExp('[!]a]').test('x'));
  // control
  assert.ok(globToRegExp('a{b,c}').test('ac'));
  assert.ok(globToRegExp('[!ab]x').test('cx'));
  assert.ok(!globToRegExp('[a-z].md').test('1.md'));
});

test('globToRegExp (integrations and tools): never throws on arbitrary patterns', async () => {
  const { globToRegExp: searchGlob } = await import('../src/tools/search.ts');
  const alphabet = '*?[]{},.ab/-\\^!';
  let seed = 0x2f6e2b1;
  const pick = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let k = 0; k < 3000; k++) {
    let p = '';
    for (let j = 1 + pick(10); j > 0; j--) p += alphabet[pick(alphabet.length)];
    assert.doesNotThrow(() => globToRegExp(p).test('a/b'), `integrations: ${p}`);
    assert.doesNotThrow(() => searchGlob(p).test('a/b'), `tools: ${p}`);
  }
});

test('frontmatter block scalars: YAML folding around more-indented lines, indentation indicators, empty blocks', () => {
  const doc = (lines: string[]) => parseYamlSubset(lines) as Record<string, unknown>;
  assert.deepEqual(doc(['a: >', '  one', '   two', '  three', 'b: after']), { a: 'one\n two\nthree\n', b: 'after' });
  assert.equal(doc(['a: >', '  l1', '  l2', '   l3', '   l4', '  l5']).a, 'l1 l2\n l3\n l4\nl5\n');
  assert.equal(doc(['a: >', '  one', '   two', '', '  three']).a, 'one\n two\n\nthree\n');
  assert.equal(doc(['a: >', '  one', '', '   two', '  three']).a, 'one\n\n two\nthree\n');
  assert.equal(doc(['a: >', '', '  x', '  y']).a, '\nx y\n', 'a leading blank line is kept');
  assert.equal(doc(['a: >2', '    indented', '    more', 'b: 2']).a, '  indented\n  more\n');
  assert.equal(doc(['a: >4-', '    indented', '    more']).a, 'indented more');
  assert.equal(doc(['a: |-4', '    indented', '     more']).a, 'indented\n more');
  assert.equal(doc(['a: |', 'b: 2']).a, '');
  assert.equal(doc(['a: >', '', 'b: 2']).a, '');
  // control
  assert.equal(doc(['a: >', '  x', '', '', '  y']).a, 'x\n\ny\n');
  assert.equal(doc(['a: |', '  x', '', '', '  y']).a, 'x\n\n\ny\n');
  assert.equal(doc(['a: >+', '  x', '   y', '', '']).a, 'x\n y\n\n\n');
});

test('stringifyFrontmatter: nested lists and maps survive a round trip', () => {
  const data = {
    name: 'topic',
    tags: ['a', 'b: c'],
    meta: { author: 'x', sources: ['a.md', 'b.md'], nested: { deep: ['1', 2, true] } },
    rows: [{ id: 1, label: 'one' }, { id: 2, label: 'two' }],
    list: [],
    map: {},
  };
  assert.deepEqual(parseFrontmatter(stringifyFrontmatter(data, 'BODY')).data, data);
  // control: flat metadata is emitted exactly as before
  assert.equal(stringifyFrontmatter({ name: 'n', tags: ['a'], meta: { k: 'v' } }, 'body\n'), '---\nname: n\ntags:\n  - a\nmeta:\n  k: v\n---\nbody\n');
});
