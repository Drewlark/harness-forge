import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { checkUrl, isPrivateAddress, webFetchTool, webSearchTool } from '../src/integrations/web.ts';
import { htmlToMarkdown, decodeEntities } from '../src/integrations/html-to-markdown.ts';
import { notesTool, sendToUserTool, sleepTool, thinkTool, type UserMessage } from '../src/integrations/misc-tools.ts';
import { runAgent, Session } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import type { AgentEvent, ModelRequest, Tool, ToolResult } from '../src/core/types.ts';

function lastToolResults(req: ModelRequest): Array<{ content: unknown; isError?: boolean }> {
  return req.messages[req.messages.length - 1].content.filter((p) => p.type === 'tool_result') as Array<{ content: unknown; isError?: boolean }>;
}

/** Execute a tool directly with a minimal context backed by a real Session handle. */
async function exec(tool: Tool, input: unknown, env = new MemoryEnvironment(), signal = new AbortController().signal): Promise<ToolResult> {
  const session = new Session({ provider: new ScriptedProvider([]), model: 't', env });
  const out = await tool.execute(input, { callId: 'c1', env, signal, session });
  return typeof out === 'string' ? { content: out } : out;
}

const ARTICLE = `<!doctype html><html><head><title>Test &amp; Page</title><style>body{color:red}</style><script>alert('x')</script></head>
<body>
<nav><a href="/home">Home</a> | <a href="/about">About</a></nav>
<header>Site header</header>
<main>
  <h1>Main   Title</h1>
  <p>Hello <strong>world</strong> &mdash; see <a href="/docs/intro">the intro</a> and <a href="javascript:void(0)">nothing</a>.</p>
  <ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul>
  <ol start="3"><li>three</li><li>four</li></ol>
  <pre><code class="language-js">function f() {
    return 1 &lt; 2;
}</code></pre>
  <p>Inline <code>x = 1</code> and <em>emphasis</em>.</p>
  <blockquote>Quoted text</blockquote>
  <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>
  <img src="/img.png" alt="diagram">
  <div aria-hidden="true">hidden junk</div>
</main>
<footer>Copyright junk</footer>
</body></html>`;

let server: http.Server;
let base = '';
before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://x');
    switch (url.pathname) {
      case '/article':
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(ARTICLE);
        return;
      case '/gzip':
        res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' }).end(zlib.gzipSync('compressed hello'));
        return;
      case '/long':
        res.writeHead(200, { 'content-type': 'text/plain' }).end('x'.repeat(250) + 'END');
        return;
      case '/redirect-same':
        res.writeHead(302, { location: '/article' }).end();
        return;
      case '/redirect-cross':
        res.writeHead(301, { location: 'http://example.com/elsewhere' }).end();
        return;
      case '/redirect-metadata':
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' }).end();
        return;
      case '/binary':
        res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(Buffer.from([0, 1, 2]));
        return;
      case '/missing':
        res.writeHead(404, { 'content-type': 'text/html' }).end('<h1>Not here</h1>');
        return;
      case '/latin1':
        res.writeHead(200, { 'content-type': 'text/plain; charset=iso-8859-1' }).end(Buffer.from([0x63, 0x61, 0x66, 0xe9]));
        return;
      case '/ua':
        res.writeHead(200, { 'content-type': 'text/plain' }).end(`ua=${req.headers['user-agent']}`);
        return;
      case '/huge':
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('y'.repeat(50_000));
        return;
      default:
        res.writeHead(500).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

test('htmlToMarkdown: main content, headings, links, lists, code, tables, entities; chrome removed', () => {
  const { title, markdown } = htmlToMarkdown(ARTICLE, 'https://site.test/blog/post');
  assert.equal(title, 'Test & Page');
  assert.match(markdown, /^# Main Title/m);
  assert.match(markdown, /Hello \*\*world\*\* — see \[the intro\]\(https:\/\/site\.test\/docs\/intro\) and nothing\./);
  assert.match(markdown, /^- one$/m);
  assert.match(markdown, /^ {2}- nested$/m);
  assert.match(markdown, /^3\. three$/m);
  assert.match(markdown, /^4\. four$/m);
  assert.match(markdown, /```js\nfunction f\(\) \{\n {4}return 1 < 2;\n\}\n```/);
  assert.match(markdown, /Inline `x = 1` and _emphasis_\./);
  assert.match(markdown, /> Quoted text/);
  assert.match(markdown, /\| A \| B \|\n\| --- \| --- \|\n\| 1 \| 2 \|/);
  assert.match(markdown, /!\[diagram\]\(https:\/\/site\.test\/img\.png\)/);
  for (const junk of ['alert', 'color:red', 'Home', 'Site header', 'Copyright junk', 'hidden junk']) assert.doesNotMatch(markdown, new RegExp(junk));
  assert.equal(decodeEntities('&lt;&#65;&#x42;&nbsp;&unknown;'), '<AB &unknown;');
});

const md = (html: string) => htmlToMarkdown(html).markdown;

test('htmlToMarkdown: only hidden / aria-hidden="true" / display:none hide content, not class names', () => {
  assert.equal(
    md('<body><div class="overflow-hidden"><p>Main</p></div><div hidden>x1</div><span aria-hidden="true">x2</span><div style="color:red; display: none">x3</div><div data-note="hidden">kept</div></body>'),
    'Main\n\nkept',
  );
});

test('htmlToMarkdown: blank lines inside <pre> are preserved', () => {
  const code = 'import os\n\n\ndef f():\n    pass';
  assert.equal(md(`<body><pre><code>${code}</code></pre></body>`), '```\n' + code + '\n```');
});

test('htmlToMarkdown: <li><p>…</p></li> keeps text on the bullet line', () => {
  assert.equal(md('<body><ul><li><p>First</p></li><li><p>Second</p></li></ul></body>'), '- First\n- Second');
  assert.equal(md('<body><p>Intro</p><ul>\n <li>\n  <p>a</p>\n  <p>b</p>\n </li>\n <li>c<ul><li>n</li></ul></li></ul><p>after</p></body>'), 'Intro\n\n- a\n\nb\n- c\n  - n\n\nafter');
});

test('htmlToMarkdown: tables get the GFM header separator row', () => {
  assert.equal(md('<body><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table></body>'), '| A | B |\n| --- | --- |\n| 1 | 2 |');
});

test('htmlToMarkdown: <!DOCTYPE> / <?xml?> do not leak when <body> is omitted', () => {
  assert.equal(md('<!DOCTYPE html><?xml version="1.0"?><html><p>Hi</p></html>'), 'Hi');
});

test('SSRF policy: private, loopback, link-local, metadata, IPv6-mapped; domain allow/deny', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00:ec2::254', '::ffff:127.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::a9fe:a9fe']) {
    assert.equal(isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) assert.equal(isPrivateAddress(ip), false, ip);
  assert.match(checkUrl(new URL('http://169.254.169.254/latest'), {})!, /private|metadata/);
  assert.match(checkUrl(new URL('http://localhost:3000/'), {})!, /local/);
  assert.match(checkUrl(new URL('http://metadata.google.internal/'), {})!, /metadata/);
  assert.match(checkUrl(new URL('file:///etc/passwd'), {})!, /only http/);
  assert.match(checkUrl(new URL('https://user:pw@example.com/'), {})!, /credentials/);
  assert.equal(checkUrl(new URL('https://docs.example.com/x'), { allowDomains: ['example.com'] }), null);
  assert.match(checkUrl(new URL('https://evil.test/x'), { allowDomains: ['example.com'] })!, /not in the allowed/);
  assert.match(checkUrl(new URL('https://ads.example.com/x'), { denyDomains: ['ads.example.com'] })!, /blocked/);
  assert.equal(checkUrl(new URL('http://127.0.0.1:9/'), { allowDomains: ['127.0.0.1'] }), null, 'explicitly allowed private host');
});

test('webFetchTool: converts HTML, follows same-host redirects, reports cross-host, blocks private by default', async () => {
  const blocked = webFetchTool();
  const r0 = await exec(blocked, { url: `${base}/article` });
  assert.equal(r0.isError, true);
  assert.match(String(r0.content), /Blocked: address 127\.0\.0\.1 is private/);
  const rLocalhost = await exec(blocked, { url: 'http://localhost:1/' });
  assert.match(String(rLocalhost.content), /Blocked/);

  const tool = webFetchTool({ allowDomains: ['127.0.0.1', 'example.com'], maxChars: 100, userAgent: 'test-agent/1' });
  assert.equal(tool.annotations?.untrustedOutput, true);
  assert.equal(tool.annotations?.openWorld, true);
  const r1 = await exec(tool, { url: `${base}/redirect-same` });
  assert.equal(r1.untrusted, true);
  assert.match(String(r1.content), /^URL: http:\/\/127\.0\.0\.1:\d+\/article\nTitle: Test & Page/);
  assert.match(String(r1.content), /Content truncated: showing characters 0–100 of \d+\. Call web_fetch with offset=100/);
  const env = new MemoryEnvironment();
  const r2 = await exec(tool, { url: `${base}/redirect-same`, offset: 100 }, env);
  assert.match(String(r2.content), /\[continuing at character 100/);
  assert.ok([...env.files.keys()].some((k) => k.includes('.harness/web/')), 'full text spilled to the environment');

  const r3 = await exec(tool, { url: `${base}/redirect-cross` });
  assert.equal(r3.isError, undefined);
  assert.match(String(r3.content), /redirected \(HTTP 301\) to a different host: http:\/\/example\.com\/elsewhere/);
  const r4 = await exec(tool, { url: `${base}/redirect-metadata` });
  assert.match(String(r4.content), /redirected[\s\S]*169\.254\.169\.254/, 'cross-host redirect is never followed');
  const followMeta = await exec(webFetchTool({ allowDomains: ['127.0.0.1'] }), { url: 'http://169.254.169.254/latest/meta-data/' });
  assert.match(String(followMeta.content), /Blocked/);

  const r5 = await exec(tool, { url: `${base}/gzip` });
  assert.match(String(r5.content), /compressed hello/);
  const r6 = await exec(tool, { url: `${base}/binary` });
  assert.match(String(r6.content), /Unsupported content type/);
  const r7 = await exec(tool, { url: `${base}/missing` });
  assert.equal(r7.isError, true);
  assert.match(String(r7.content), /HTTP 404[\s\S]*Not here/);
  const r8 = await exec(tool, { url: `${base}/latin1` });
  assert.match(String(r8.content), /café/);
  const r9 = await exec(tool, { url: `${base}/ua` });
  assert.match(String(r9.content), /ua=test-agent\/1/);
  const r10 = await exec(tool, { url: 'not a url' });
  assert.match(String(r10.content), /not a valid absolute URL/);
  const capped = await exec(webFetchTool({ allowPrivateNetwork: true, maxBytes: 1_000, maxChars: 5_000 }), { url: `${base}/huge` });
  assert.match(String(capped.content), /response exceeded 1000 bytes/);
  const deny = await exec(webFetchTool({ allowPrivateNetwork: true, denyDomains: ['127.0.0.1'] }), { url: `${base}/article` });
  assert.match(String(deny.content), /blocked by policy/);
});

test('webSearchTool: pluggable backend, domain filtering, backend errors', async () => {
  const calls: string[] = [];
  const tool = webSearchTool({
    denyDomains: ['spam.test'],
    backend: async (q, o) => {
      calls.push(`${q}:${o.maxResults}:${o.allowDomains?.join(',') ?? ''}`);
      if (q === 'boom') throw new Error('backend down');
      return [
        { title: 'Good  result', url: 'https://docs.example.com/a', snippet: 'useful\ntext' },
        { title: 'Spam', url: 'https://spam.test/x' },
        { title: 'Other', url: 'https://other.org/y', published: '2026-09-01' },
      ];
    },
  });
  const r = await exec(tool, { query: 'harness', max_results: 5 });
  assert.equal(r.untrusted, true);
  assert.match(String(r.content), /1\. Good result\n {3}https:\/\/docs\.example\.com\/a\n {3}useful text\n2\. Other\n {3}https:\/\/other\.org\/y \(2026-09-01\)/);
  assert.doesNotMatch(String(r.content), /spam/);
  const filtered = await exec(tool, { query: 'harness', allowed_domains: ['example.com'] });
  assert.doesNotMatch(String(filtered.content), /other\.org/);
  const err = await exec(tool, { query: 'boom' });
  assert.equal(err.isError, true);
  assert.deepEqual(calls, ['harness:5:', 'harness:8:example.com', 'boom:8:']);
});

test('misc tools: think, send_to_user, sleep (bounded, abortable), notes (append-only)', async () => {
  const delivered: UserMessage[] = [];
  const env = new MemoryEnvironment({ 'report.md': '# Report' });
  const events: AgentEvent[] = [];
  let now = Date.UTC(2026, 8, 14, 9, 30);
  const provider = new ScriptedProvider([
    { toolCalls: [{ name: 'think', input: { thought: 'plan the work' } }, { name: 'send_to_user', input: { message: 'Halfway done', attachments: ['report.md'] } }, { name: 'send_to_user', input: { message: 'x', attachments: ['nope.md'] } }] },
    (req) => {
      const [think, sent, missing] = lastToolResults(req);
      assert.equal(think.content, 'ok');
      assert.match(String(sent.content), /Delivered to user with 1 attachment/);
      assert.equal(missing.isError, true);
      return { toolCalls: [{ name: 'notes', input: { command: 'read' } }, { name: 'notes', input: { command: 'append', heading: 'Progress', text: 'Parsed inputs.' } }] };
    },
    (req) => {
      const [empty, appended] = lastToolResults(req);
      assert.match(String(empty.content), /empty/);
      assert.match(String(appended.content), /Appended note to NOTES\.md \(2026-09-14T09:30:00\.000Z\)/);
      now += 60_000;
      return { toolCalls: [{ name: 'notes', input: { command: 'append', text: 'Second entry' } }, { name: 'sleep', input: { ms: 5_000, reason: 'poll' } }] };
    },
    (req) => {
      const [, slept] = lastToolResults(req);
      assert.match(String(slept.content), /clamped from 5000 ms to the 30 ms maximum/);
      return { toolCalls: [{ name: 'notes', input: { command: 'read' } }] };
    },
    (req) => {
      const [read] = lastToolResults(req);
      assert.match(String(read.content), /^# Notes\n\n## 2026-09-14T09:30:00\.000Z — Progress\n\nParsed inputs\.\n\n## 2026-09-14T09:31:00\.000Z\n\nSecond entry\n$/);
      return { text: 'done' };
    },
  ]);
  const tools = [thinkTool(), sendToUserTool((m) => void delivered.push(m)), sleepTool({ maxMs: 30 }), notesTool({ now: () => new Date(now) })];
  const r = await runAgent({ provider, model: 't', env, tools, sinks: [(e) => events.push(e)] }, 'go');
  assert.equal(r.status, 'completed', r.reason ?? '');
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].message, 'Halfway done');
  assert.ok(events.some((e) => e.type === 'custom' && e.name === 'send_to_user'));
  assert.equal(tools[0].annotations?.readOnly, true);
  assert.equal(tools[2].annotations?.repeatable, true);

  const ac = new AbortController();
  const pending = exec(sleepTool({ maxMs: 10_000 }), { ms: 10_000 }, env, ac.signal);
  setTimeout(() => ac.abort(new Error('stop sleeping')), 20);
  await assert.rejects(pending, /stop sleeping/);
});
