import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAgent } from '../src/core/session.ts';
import { ScriptedProvider } from '../src/providers/scripted.ts';
import { MemoryEnvironment } from '../src/env/memory.ts';
import { fsTools } from '../src/tools/fs.ts';
import { escalatingContext } from '../src/context/strategies.ts';
import { estimateMessageTokens } from '../src/core/util.ts';
import type { ModelRequest } from '../src/core/types.ts';

/**
 * Soak: a long tool-heavy run on a small window (local-model sized). Every request the
 * provider sees, including summary side calls, must fit: prompt + max output ≤ window.
 */
for (const window of [8_192, 16_384]) {
  test(`escalating context keeps every request inside a ${window}-token window over a long run`, async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 30; i++) files[`src/mod${i}.ts`] = `// module ${i}\n` + `export const value${i} = ${i};\n`.repeat(120);
    const env = new MemoryEnvironment(files);
    const ctx = escalatingContext();
    const sizes: Array<{ prompt: number; max: number; purpose: string }> = [];
    let reads = 0;
    const respond = (req: ModelRequest) => {
      const prompt = estimateMessageTokens(req.messages) + Math.ceil(JSON.stringify(req.system).length / 3.5 + JSON.stringify(req.tools).length / 3.5);
      const last = JSON.stringify(req.messages[req.messages.length - 1]);
      const isSummary = /<summary><\/summary>/.test(last) || /wrapping the summary/.test(last);
      sizes.push({ prompt, max: req.maxTokens ?? Infinity, purpose: isSummary ? 'summary' : 'main' });
      if (isSummary) return { text: '<summary>Read modules so far; continue reading the rest.</summary>' };
      if (/handoff note/.test(last)) return { toolCalls: [{ name: 'write', input: { path: '.harness/HANDOFF.md', content: `read ${reads} modules` } }] };
      if (reads < 30) return { toolCalls: [{ name: 'read', input: { path: `src/mod${reads++}.ts` } }] };
      return { text: 'All modules read.' };
    };
    const provider = new ScriptedProvider(Array.from({ length: 200 }, () => respond), { capabilities: { contextWindow: window, maxOutputTokens: 16_000 } });
    const result = await runAgent({ provider, model: 'local-model', env, tools: fsTools(), context: ctx.strategy, plugins: ctx.plugins, maxTurns: 150 }, 'Read every file in src/ one at a time, then say done.');
    assert.equal(result.status, 'completed', result.reason ?? '');
    assert.ok(result.epochs > 1, 'the run needed at least one epoch transition');
    const over = sizes.filter((s) => s.prompt + s.max > window);
    assert.deepEqual(over, [], `requests exceeding the window: ${JSON.stringify(over.slice(0, 3))}`);
  });
}
