import assert from 'node:assert/strict';
import { render } from './template.mjs';

assert.equal(render('Hello {{name}}!', { name: 'Ann' }), 'Hello Ann!');
assert.equal(render('{{ a }}-{{b}}', { a: 'x', b: 2 }), 'x-2');

assert.equal(render('{{x}}', { x: '<b>"Tom" & \'Jerry\'</b>' }), '&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;');

assert.equal(render('{{#flag}}yes{{/flag}}', { flag: true }), 'yes');
assert.equal(render('[{{#f}}yes{{/f}}]', { f: 0 }), '[]');
assert.equal(render('{{#user}}Hi {{name}}{{/user}}', { user: { name: 'Bo' } }), 'Hi Bo');

assert.equal(render('{{^xs}}none{{/xs}}', { xs: [] }), 'none');
assert.equal(render('[{{^f}}none{{/f}}]', { f: 'x' }), '[]');

assert.equal(render('{{#a}}{{#b}}{{x}}{{/b}}{{/a}}', { x: 1, a: { x: 2, b: { y: 3 } } }), '2');

console.log('ok');
