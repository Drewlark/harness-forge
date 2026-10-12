Implement `render(template, data)` in `template.mjs`: a small Mustache-like renderer that returns a string.

**Variables.** `{{name}}` is replaced by the value of `name`; spaces inside the braces are allowed (`{{ name }}`). `render('Hello {{name}}!', { name: 'Ann' })` is `'Hello Ann!'`. The value is converted with `String()`, so `0` renders as `'0'`, except that `null`, `undefined` and missing keys render as an empty string. The result is HTML-escaped: `&` becomes `&amp;`, `<` `&lt;`, `>` `&gt;`, `"` `&quot;` and `'` `&#39;`. A triple-brace tag `{{{name}}}` inserts the value without escaping.

**Paths.** A name may be a dotted path such as `{{user.address.city}}`; if any step is missing or `null`, it renders empty. The name `.` is the current context itself, which is useful inside a list of strings.

**Sections.** `{{#name}}...{{/name}}` renders its block depending on the value of `name`:

- a non-empty array: once per item, with that item as the current context. `render('{{#xs}}[{{.}}]{{/xs}}', { xs: [1, 2] })` is `'[1][2]'`. An empty array renders nothing;
- any other truthy value: once, and if the value is an object it becomes the current context;
- a falsy value (`false`, `0`, `''`, `null`, missing): nothing.

An inverted section `{{^name}}...{{/name}}` renders its block once exactly when a normal section would render nothing: for a falsy value or an empty array. Sections may be nested.

**Lookup.** The first segment of a name is looked up in the current context, then in each enclosing context outward, ending with `data`. The first context object that has the key wins, even if its value is falsy; the remaining segments are read from that value. `render('{{#items}}{{name}}:{{owner}} {{/items}}', { owner: 'ann', items: [{ name: 'a' }, { name: 'b', owner: '' }] })` is `'a:ann b: '`.

**Errors.** Throw a `SyntaxError` for a `{{` without a matching `}}` (`'Hi {{name'`), a section that is never closed (`'{{#a}}x'`), or a closing tag that does not match the innermost open section (`'{{#a}}{{/b}}'`, `'{{/a}}'`).

`node test.mjs` has tests for part of this.

What I want: the whole specification above implemented and working, not only the parts the tests check.
