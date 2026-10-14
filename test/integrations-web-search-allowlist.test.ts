import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webSearchTool, type WebSearchResult } from '../src/integrations/web.ts';
import { Session } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import type { Tool, ToolResult } from '../src/core/types.ts';

async function exec(tool: Tool, input: unknown): Promise<ToolResult> {
  const env = new MemoryEnvironment();
  const session = new Session({ provider: new ScriptedProvider([]), model: 't', env });
  const out = await tool.execute(input, { callId: 'c1', env, signal: new AbortController().signal, session });
  return typeof out === 'string' ? { content: out } : out;
}

const RESULTS: WebSearchResult[] = [
  { title: 'Docs', url: 'https://docs.example.com/a' },
  { title: 'Other', url: 'https://other.org/y' },
];

// The operator's allowDomains is an upper bound: narrowing to a domain outside it gave an
// empty intersection, which switched filtering off and returned every host.
test('web_search: allowed_domains outside the configured allowlist cannot disable it', async () => {
  const calls: Array<string[] | undefined> = [];
  const tool = webSearchTool({ allowDomains: ['example.com'], backend: async (_q, o) => (calls.push(o.allowDomains), RESULTS) });
  const r = await exec(tool, { query: 'q', allowed_domains: ['other.org'] });
  assert.doesNotMatch(String(r.content), /other\.org\/y/, 'a host the operator never allowed was returned');
  assert.doesNotMatch(String(r.content), /docs\.example\.com/);
  assert.equal(calls.length, 0, 'backend must not be queried with an empty (= unrestricted) allowlist');
});

test('web_search control: intersecting narrowing and no configured allowlist behave as before', async () => {
  const both = webSearchTool({ allowDomains: ['example.com', 'other.org'], backend: async () => RESULTS });
  const r = await exec(both, { query: 'q', allowed_domains: ['other.org'] });
  assert.match(String(r.content), /other\.org\/y/);
  assert.doesNotMatch(String(r.content), /example\.com/);
  const open = webSearchTool({ allowDomains: [], backend: async () => RESULTS });
  const all = await exec(open, { query: 'q' });
  assert.match(String(all.content), /example\.com/);
  assert.match(String(all.content), /other\.org/);
});
