import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const check = (globMatch, cases) => {
  for (const [pattern, path, expected] of cases) {
    assert.equal(globMatch(pattern, path), expected, `globMatch(${JSON.stringify(pattern)}, ${JSON.stringify(path)}) should be ${expected}`);
  }
};

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'glob.mjs')).href),
  behaviors: {
    core: ({ globMatch }) => check(globMatch, [
      ['*.js', 'app.js', true],
      ['*.js', 'app.ts', false],
      ['*.js', 'app.json', false],
      ['src/app.js', 'src/app.js', true],
      ['app', 'app.js', false],
      ['a*', 'ba', false],
      ['*.js', '.js', true],
      ['a.b', 'axb', false],
    ]),
    'star-segment': ({ globMatch }) => check(globMatch, [
      ['*.js', 'src/app.js', false],
      ['src/*', 'src/a/b', false],
      ['src/*', 'src/a', true],
      ['*', 'a/b', false],
      ['a*b', 'a/b', false],
      ['a**b', 'a/b', false],
    ]),
    question: ({ globMatch }) => check(globMatch, [
      ['a?c', 'abc', true],
      ['a?c', 'ac', false],
      ['a?c', 'abbc', false],
      ['a?c', 'a/c', false],
      ['??', 'ab', true],
    ]),
    globstar: ({ globMatch }) => check(globMatch, [
      ['a/**/b', 'a/b', true],
      ['a/**/b', 'a/x/b', true],
      ['a/**/b', 'a/x/y/b', true],
      ['**/x.js', 'x.js', true],
      ['**/x.js', 'p/q/x.js', true],
      ['**/x.js', 'px.js', false],
      ['a/**', 'a/x/y', true],
      ['a/**', 'a', false],
      ['**', 'any/path/here', true],
      ['a**b', 'axyb', true],
    ]),
    classes: ({ globMatch }) => check(globMatch, [
      ['file[0-9].txt', 'file7.txt', true],
      ['file[0-9].txt', 'fileA.txt', false],
      ['[abc]', 'b', true],
      ['[abc]', 'd', false],
      ['[abc]', 'ab', false],
      ['[a-cx]', 'x', true],
      ['[a-cx]', 'd', false],
    ]),
    'negated-class': ({ globMatch }) => check(globMatch, [
      ['a[!x]b', 'acb', true],
      ['a[!x]b', 'axb', false],
      ['a[!x]b', 'a/b', false],
      ['[!abc]', 'd', true],
      ['[!abc]', 'b', false],
    ]),
    escape: ({ globMatch }) => check(globMatch, [
      ['\\*.js', '*.js', true],
      ['\\*.js', 'a.js', false],
      ['\\[a]', '[a]', true],
      ['\\[a]', 'a', false],
      ['x\\?', 'x?', true],
      ['x\\?', 'xy', false],
    ]),
    'unclosed-bracket': ({ globMatch }) => check(globMatch, [
      ['[ab', '[ab', true],
      ['[ab', 'a', false],
      ['x[', 'x[', true],
      ['a[!b', 'a[!b', true],
    ]),
  },
});
