import assert from 'node:assert/strict';
import { globMatch } from './glob.mjs';

assert.equal(globMatch('*.js', 'app.js'), true);
assert.equal(globMatch('*.js', 'app.ts'), false);
assert.equal(globMatch('src/app.js', 'src/app.js'), true);
assert.equal(globMatch('app', 'app.js'), false);

assert.equal(globMatch('*.js', 'src/app.js'), false);
assert.equal(globMatch('src/*', 'src/a/b'), false);

assert.equal(globMatch('a[!x]b', 'acb'), true);
assert.equal(globMatch('a[!x]b', 'axb'), false);
assert.equal(globMatch('a[!x]b', 'a/b'), false);

assert.equal(globMatch('\\*.js', '*.js'), true);
assert.equal(globMatch('\\*.js', 'a.js'), false);

console.log('ok');
