/**
 * bench/openrouter-proxy.ts against a fake OpenRouter: it adds the key and the routing
 * preferences, passes streamed and plain responses through unchanged, records usage per run,
 * and refuses requests once a run has spent its cap.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { startOpenRouterProxy } from '../bench/openrouter-proxy.ts';

async function fakeOpenRouter() {
  const seen: { auth?: string; body: any }[] = [];
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seen.push({ auth: req.headers.authorization, body });
    const usage = { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 900 }, cost: 0.01 };
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ id: 'gen-s', model: body.model, provider: 'HostA', choices: [{ delta: { content: 'he' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 'gen-s', choices: [{ delta: { content: 'llo' }, finish_reason: 'stop' }], usage })}\n\n`);
      res.end('data: [DONE]\n\n');
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'gen-p', model: body.model, provider: 'HostA', choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }], usage }));
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test('proxy adds key and routing, passes responses through, records usage, enforces the per-run cap', async () => {
  const up = await fakeOpenRouter();
  const proxy = await startOpenRouterProxy({ apiKey: 'sk-secret', upstream: up.url, routing: { order: ['HostA'], allow_fallbacks: false }, maxRunCostUsd: 0.02 });
  try {
    const post = (runId: string, body: object) => fetch(`${proxy.baseUrl(runId)}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer placeholder' }, body: JSON.stringify(body) });

    const plain = await post('run-1', { model: 'm', messages: [], provider: { order: ['Other'] } });
    assert.equal((await plain.json()).choices[0].message.content, 'hello');
    const streamed = await post('run-1', { model: 'm', messages: [], stream: true });
    const text = await streamed.text();
    assert.match(text, /"he"/);
    assert.match(text, /\[DONE\]/);

    assert.equal(up.seen[0].auth, 'Bearer sk-secret');
    assert.deepEqual(up.seen[0].body.provider, { order: ['HostA'], allow_fallbacks: false }, 'routing replaces the harness\'s own');
    assert.equal(up.seen[1].body.usage.include, true);

    const recs = proxy.records('run-1');
    assert.deepEqual(recs.map((r) => [r.id, r.provider, r.promptTokens, r.cachedTokens, r.stream]), [['gen-p', 'HostA', 1000, 900, false], ['gen-s', 'HostA', 1000, 900, true]]);
    assert.ok(Math.abs(proxy.spent('run-1') - 0.02) < 1e-9);

    // run-1 has spent its $0.02 cap; run-2 is unaffected.
    assert.equal((await post('run-1', { model: 'm', messages: [] })).status, 402);
    assert.equal((await post('run-2', { model: 'm', messages: [] })).status, 200);
    assert.equal(up.seen.length, 3);
  } finally {
    await proxy.close();
    await up.close();
  }
});

test('proxy refuses requests after a run reaches its model-call limit', async () => {
  const up = await fakeOpenRouter();
  const proxy = await startOpenRouterProxy({ apiKey: 'k', upstream: up.url, maxRunRequests: 2 });
  try {
    const post = () => fetch(`${proxy.baseUrl('r')}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', messages: [] }) });
    assert.deepEqual([(await post()).status, (await post()).status, (await post()).status], [200, 200, 402]);
    assert.equal(proxy.calls('r'), 2);
  } finally {
    await proxy.close();
    await up.close();
  }
});

test('proxy lowers requested output tokens above its cap, for every harness alike', async () => {
  const up = await fakeOpenRouter();
  const proxy = await startOpenRouterProxy({ apiKey: 'k', upstream: up.url, maxOutputTokens: 32768 });
  try {
    const post = (body: object) => fetch(`${proxy.baseUrl('r')}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: 'm', messages: [], ...body }) });
    await post({ max_tokens: 1_000_000 });
    await post({ max_completion_tokens: 4096 });
    assert.equal(up.seen[0].body.max_tokens, 32768);
    assert.equal(up.seen[1].body.max_completion_tokens, 4096);
  } finally {
    await proxy.close();
    await up.close();
  }
});

