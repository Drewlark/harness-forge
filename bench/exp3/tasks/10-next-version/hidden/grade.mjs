import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'version.mjs')).href),
  behaviors: {
    core: ({ nextVersion }) => {
      assert.equal(nextVersion('1.2.3', ['fix: a']), '1.2.4');
      assert.equal(nextVersion('1.2.3', ['feat: b']), '1.3.0');
      assert.equal(nextVersion('2.0.9', ['fix(parser): handle tabs']), '2.0.10');
    },
    'highest-bump': ({ nextVersion }) => {
      assert.equal(nextVersion('1.2.3', ['fix: a', 'feat: b']), '1.3.0');
      assert.equal(nextVersion('1.2.3', ['feat: b', 'fix: a', 'fix: c']), '1.3.0');
      assert.equal(nextVersion('1.2.3', ['perf: faster']), '1.2.4');
      assert.equal(nextVersion('3.4.5', ['fix: a', 'feat!: b', 'feat: c']), '4.0.0');
      assert.equal(nextVersion('1.9.9', ['feat: x']), '1.10.0');
    },
    'breaking-bang': ({ nextVersion }) => {
      assert.equal(nextVersion('1.2.3', ['feat!: drop node 18']), '2.0.0');
      assert.equal(nextVersion('1.2.3', ['refactor(api)!: rename']), '2.0.0');
      assert.equal(nextVersion('1.2.3', ['chore!: x']), '2.0.0');
      assert.equal(nextVersion('1.2.3', ['fix(core)!: y']), '2.0.0');
    },
    'breaking-footer': ({ nextVersion }) => {
      assert.equal(nextVersion('1.2.3', ['feat: a\n\nBREAKING CHANGE: config moved']), '2.0.0');
      assert.equal(nextVersion('1.2.3', ['fix: a\n\nBREAKING-CHANGE: b']), '2.0.0');
      assert.equal(nextVersion('1.2.3', ['docs: a\n\nsome text\nBREAKING CHANGE: b']), '2.0.0');
      assert.equal(nextVersion('1.0.0', ['fix: a', 'BREAKING CHANGE: b']), '1.0.1');
      assert.equal(nextVersion('1.0.0', ['fix: a\n\nnote: BREAKING CHANGE: no']), '1.0.1');
    },
    'no-release': ({ nextVersion }) => {
      assert.equal(nextVersion('1.2.3', []), null);
      assert.equal(nextVersion('1.2.3', ['docs: readme', 'chore: deps', 'test: more', 'refactor: tidy']), null);
      assert.equal(nextVersion('1.2.3', ['Feat: x', 'feat add x', 'feat:x', 'feature: x']), null);
      assert.equal(nextVersion('1.2.3', ['docs: a', 'fix: b']), '1.2.4');
    },
    'pre-1.0': ({ nextVersion }) => {
      assert.equal(nextVersion('0.4.2', ['feat!: x']), '0.5.0');
      assert.equal(nextVersion('0.4.2', ['fix: a\n\nBREAKING CHANGE: b']), '0.5.0');
      assert.equal(nextVersion('0.4.2', ['feat: x']), '0.5.0');
      assert.equal(nextVersion('0.4.2', ['fix: x']), '0.4.3');
    },
    prerelease: ({ nextVersion }) => {
      assert.equal(nextVersion('1.3.0-rc.2', ['fix: a']), '1.3.0');
      assert.equal(nextVersion('1.3.0-rc.2', ['feat: b']), '1.3.0');
      assert.equal(nextVersion('1.3.0-rc.2', ['feat!: c']), '2.0.0');
      assert.equal(nextVersion('1.2.4-beta.1', ['feat: b']), '1.3.0');
      assert.equal(nextVersion('1.2.4-beta.1', ['fix: b']), '1.2.4');
      assert.equal(nextVersion('2.0.0-alpha', ['feat!: d']), '2.0.0');
    },
    'version-format': ({ nextVersion }) => {
      assert.equal(nextVersion('v1.2.3', ['fix: x']), 'v1.2.4');
      assert.equal(nextVersion('v1.2.3', ['feat: x']), 'v1.3.0');
      for (const v of ['1.2', '1.2.x', '01.2.3', '', 'V1.2.3', '1.2.3.4', ' 1.2.3']) {
        assert.throws(() => nextVersion(v, ['fix: x']), TypeError, `nextVersion(${JSON.stringify(v)}) should throw TypeError`);
      }
    },
  },
});
