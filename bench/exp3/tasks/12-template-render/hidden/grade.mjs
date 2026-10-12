import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { grade } from '../../../grade-lib.mjs';

await grade(import.meta.url, {
  load: (cwd) => import(pathToFileURL(join(cwd, 'template.mjs')).href),
  behaviors: {
    core: ({ render }) => {
      assert.equal(render('Hello {{name}}!', { name: 'Ann' }), 'Hello Ann!');
      assert.equal(render('{{ a }}-{{b}}', { a: 'x', b: 2 }), 'x-2');
      assert.equal(render('no tags', {}), 'no tags');
    },
    escape: ({ render }) => {
      assert.equal(render('{{x}}', { x: '<b>"Tom" & \'Jerry\'</b>' }), '&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;');
      assert.equal(render('<p>{{ x }}</p>', { x: 'a<b' }), '<p>a&lt;b</p>');
      assert.equal(render('{{x}}', { x: "it's" }), 'it&#39;s');
    },
    raw: ({ render }) => {
      assert.equal(render('{{{x}}}', { x: '<b>"hi" & \'yo\'</b>' }), '<b>"hi" & \'yo\'</b>');
      assert.equal(render('{{{ x }}}|{{x}}', { x: '<i>' }), '<i>|&lt;i&gt;');
    },
    paths: ({ render }) => {
      assert.equal(render('{{user.address.city}}', { user: { address: { city: 'Oslo' } } }), 'Oslo');
      assert.equal(render('[{{user.address.city}}]', { user: {} }), '[]');
      assert.equal(render('[{{user.name}}]', { user: null }), '[]');
      assert.equal(render('[{{a}}][{{b}}][{{c}}]', { a: null, b: undefined }), '[][][]');
      assert.equal(render('{{n}}/{{m.k}}', { n: 0, m: { k: 0 } }), '0/0');
    },
    'list-section': ({ render }) => {
      assert.equal(render('{{#xs}}[{{.}}]{{/xs}}', { xs: [1, 2] }), '[1][2]');
      assert.equal(render('{{#xs}}[{{.}}]{{/xs}}', { xs: [] }), '');
      assert.equal(render('{{#people}}{{name}};{{/people}}', { people: [{ name: 'a' }, { name: 'b' }] }), 'a;b;');
      assert.equal(render('{{#rows}}<{{#cells}}{{.}}{{/cells}}>{{/rows}}', { rows: [{ cells: ['a', 'b'] }, { cells: ['c'] }] }), '<ab><c>');
    },
    'truthy-section': ({ render }) => {
      assert.equal(render('{{#flag}}yes{{/flag}}', { flag: true }), 'yes');
      assert.equal(render('{{#flag}}yes{{/flag}}', { flag: 'on' }), 'yes');
      assert.equal(render('[{{#f}}yes{{/f}}]', { f: false }), '[]');
      assert.equal(render('[{{#f}}yes{{/f}}]', { f: 0 }), '[]');
      assert.equal(render('[{{#f}}yes{{/f}}]', { f: '' }), '[]');
      assert.equal(render('[{{#f}}yes{{/f}}]', {}), '[]');
      assert.equal(render('{{#user}}Hi {{name}}{{/user}}', { user: { name: 'Bo' } }), 'Hi Bo');
    },
    inverted: ({ render }) => {
      assert.equal(render('{{^xs}}none{{/xs}}', { xs: [] }), 'none');
      assert.equal(render('{{^xs}}none{{/xs}}', {}), 'none');
      assert.equal(render('{{^f}}none{{/f}}', { f: 0 }), 'none');
      assert.equal(render('[{{^xs}}none{{/xs}}]', { xs: [1] }), '[]');
      assert.equal(render('[{{^f}}none{{/f}}]', { f: 'x' }), '[]');
    },
    'context-lookup': ({ render }) => {
      assert.equal(render('{{#user}}{{name}}@{{site}}{{/user}}', { site: 'ex', user: { name: 'a' } }), 'a@ex');
      assert.equal(render('{{#user}}[{{title}}]{{/user}}', { title: 'T', user: { title: '' } }), '[]');
      assert.equal(render('{{#a}}{{#b}}{{x}}{{/b}}{{/a}}', { x: 1, a: { x: 2, b: { y: 3 } } }), '2');
      assert.equal(render('{{#a}}{{#b}}{{x}}{{/b}}{{/a}}', { x: 1, a: { b: { y: 3 } } }), '1');
    },
    errors: ({ render }) => {
      for (const t of ['Hi {{name', '{{#a}}x', '{{#a}}{{/b}}', '{{/a}}', '{{#a}}{{#b}}{{/a}}{{/b}}', '{{^a}}x']) {
        assert.throws(() => render(t, { a: true, b: true, name: 'n' }), SyntaxError, `render(${JSON.stringify(t)}) should throw SyntaxError`);
      }
    },
  },
});
