import assert from 'node:assert/strict';
import { join as joinPath } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

const check = (fn, name, cases) => {
  for (const [args, expected] of cases) {
    assert.equal(fn(...args), expected, `${name}(${args.map((a) => JSON.stringify(a)).join(', ')}) should be ${JSON.stringify(expected)}`);
  }
};

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(joinPath(cwd, 'paths.mjs')).href),
  behaviors: {
    core: ({ normalize }) => check(normalize, 'normalize', [
      [['/a/b/../c/./d'], '/a/c/d'],
      [['a/./b'], 'a/b'],
      [['a/b/../c'], 'a/c'],
      [['/x/y/z/../..'], '/x'],
    ]),
    'duplicate-slashes': ({ normalize }) => check(normalize, 'normalize', [
      [['a//b///c'], 'a/b/c'],
      [['//a'], '/a'],
      [['/a//b'], '/a/b'],
      [['a/.//b'], 'a/b'],
    ]),
    'above-root': ({ normalize }) => check(normalize, 'normalize', [
      [['/../a'], '/a'],
      [['/..'], '/'],
      [['/a/../../b'], '/b'],
      [['/../../x/y'], '/x/y'],
    ]),
    'relative-dotdot': ({ normalize }) => check(normalize, 'normalize', [
      [['../a/../../b'], '../../b'],
      [['a/../..'], '..'],
      [['../../x'], '../../x'],
      [['a/b/../../../c'], '../c'],
    ]),
    'trailing-slash': ({ normalize }) => check(normalize, 'normalize', [
      [['/a/b/'], '/a/b/'],
      [['a/b/../'], 'a/'],
      [['/'], '/'],
      [['a/b/.'], 'a/b'],
      [['x//'], 'x/'],
    ]),
    empty: ({ normalize }) => check(normalize, 'normalize', [
      [[''], '.'],
      [['.'], '.'],
      [['./.'], '.'],
      [['a/..'], '.'],
    ]),
    join: ({ join }) => check(join, 'join', [
      [['/a', '/b'], '/a/b'],
      [['a', '', 'b'], 'a/b'],
      [['a', '../..', 'c'], '../c'],
      [[], '.'],
      [['', ''], '.'],
      [['', '/x'], '/x'],
    ]),
    relative: ({ relative }) => {
      check(relative, 'relative', [
        [['/a/b/c', '/a/d'], '../../d'],
        [['/a/b', '/a/bc'], '../bc'],
        [['/a/bc', '/a/b'], '../b'],
        [['/a', '/a/b/c'], 'b/c'],
        [['/a/b/', '/a/b'], '.'],
        [['x/y', 'x/z'], '../z'],
      ]);
      assert.throws(() => relative('/a', 'a'), TypeError);
      assert.throws(() => relative('a', '/a'), TypeError);
    },
  },
});
