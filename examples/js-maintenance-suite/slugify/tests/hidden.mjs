import assert from 'node:assert/strict';
const { slugify } = await import(process.env.WORKSPACE + '/slugify.mjs');
const cases = [[["Hello World"],"hello-world"],[["  Crème Brûlée & Café!  "],"creme-brulee-and-cafe"],[["Rock & Roll"],"rock-and-roll"],[["---"],"n-a"],[[""],"n-a"],[["Ünïcödé Tëxt"],"unicode-text"],[["The Quick Brown Fox Jumps Over The Lazy Dog Again"],"the-quick-brown-fox-jumps-over-the-lazy"],[["The Quick Brown Fox Jumps Over The Lazy Dog Again",20],"the-quick-brown-fox"],[["abcdefghij-klmnop",12],"abcdefghij"],[["abcdefghijklmnopqrstuvwxyz",10],"abcdefghij"],[["one two",3],"one"],[["one two three",7],"one-two"],[["one two three",8],"one-two"],[["Ⅻ ﬁle №5"],"xii-file-no5"],[["C++ / C# / F#"],"c-c-f"],[["100% Real?!"],"100-real"],[["a&b&c"],"a-and-b-and-c"],[["日本語"],"n-a"],[["trailing---dash-- ",9],"trailing"]];
for (const [args, want] of cases) assert.equal(slugify(...args), want, JSON.stringify(args));
console.log('hidden ok');
