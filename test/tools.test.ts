import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { globToRegExp } from '../src/tools/search.ts';
import { globToRegExp as gitignoreGlob } from '../src/integrations/util.ts';

const SEARCH_URL = new URL('../src/tools/search.ts', import.meta.url).href;

test('globToRegExp: unclosed brace terminates (run in a child process so a hang fails instead of blocking)', () => {
  const code = `const { globToRegExp } = await import(${JSON.stringify(SEARCH_URL)}); for (const g of ['a{b', '{', 'src/{x,y', '{a,{b}', 'x}{', '[abc', '{[}]']) globToRegExp(g); console.log('ok');`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 10_000, cwd: fileURLToPath(new URL('..', import.meta.url)) });
  assert.equal(r.signal, null, 'globToRegExp hung on an unclosed brace');
  assert.equal(r.stdout.trim(), 'ok', r.stderr);
});

test('globToRegExp: unclosed/stray brackets and braces are literal', () => {
  assert.ok(globToRegExp('a{b').test('a{b'));
  assert.ok(!globToRegExp('a{b').test('ab'));
  assert.ok(globToRegExp('x}').test('x}'));
  assert.ok(globToRegExp('{a,{b}').test('{a,b'));
  assert.ok(globToRegExp('file[1').test('file[1'));
  assert.ok(globToRegExp('[z-a]').test('[z-a]'));
});

test('globToRegExp: globs inside braces are translated', () => {
  const re = globToRegExp('{*.ts,*.js}');
  assert.ok(re.test('a.ts'));
  assert.ok(re.test('b.js'));
  assert.ok(!re.test('c.md'));
  assert.ok(!re.test('dir/a.ts'), '* stays within a segment inside braces');
  assert.ok(globToRegExp('src/{lib,test}/**/*.{ts,tsx}').test('src/test/a/b.tsx'));
  assert.ok(globToRegExp('{src/**,docs}/x').test('src/a/b/x'));
  assert.ok(globToRegExp('a.{b,{c,d}}').test('a.d'));
});

test('globToRegExp: existing semantics', () => {
  assert.ok(globToRegExp('**/*.ts').test('a.ts'));
  assert.ok(globToRegExp('**/*.ts').test('a/b/c.ts'));
  assert.ok(globToRegExp('tests/**').test('tests/a/b.ts'));
  assert.ok(!globToRegExp('tests/**').test('src/tests.ts'));
  assert.ok(!globToRegExp('*.ts').test('a/b.ts'), 'no implicit any-depth matching here');
  assert.ok(globToRegExp('a?.md').test('ab.md'));
  assert.ok(globToRegExp('a.b+c').test('a.b+c'));
  assert.ok(!globToRegExp('a.b').test('axb'));
  assert.ok(globToRegExp('src/[ab]?.js').test('src/a1.js'));
  assert.ok(globToRegExp('[!a]x').test('bx') && !globToRegExp('[!a]x').test('ax'));
  assert.ok(globToRegExp('/abs/**/x').test('/abs/x'));
});

test('integrations/util globToRegExp shares the translator and keeps gitignore anchoring', () => {
  assert.ok(gitignoreGlob('*.md').test('docs/deep/readme.md'));
  assert.ok(gitignoreGlob('/a.md').test('a.md') && !gitignoreGlob('/a.md').test('x/a.md'));
  assert.ok(gitignoreGlob('build/').test('build/x/y'));
  assert.ok(gitignoreGlob('{*.ts,*.js}').test('src/a.js'));
  assert.ok(gitignoreGlob('a{b').test('x/a{b'));
});
