/**
 * Example 1 — the core loop with no API key: a scripted model, an in-memory
 * environment, file tools, a stop gate and the stuck detector.
 *
 *   node examples/01-scripted-session.ts
 */
import { runAgent, ScriptedProvider, MemoryEnvironment, fsTools, stopGate, customVerifier, stuckDetector } from '../src/index.ts';

const env = new MemoryEnvironment({ 'greeting.txt': 'helo world\n' });

const provider = new ScriptedProvider([
  { text: 'Let me look.', toolCalls: [{ name: 'read', input: { path: 'greeting.txt' } }] },
  { text: 'I think it is fine now.' }, // premature stop → the stop gate refuses
  { toolCalls: [{ name: 'edit', input: { path: 'greeting.txt', old_string: 'helo', new_string: 'hello' } }] },
  { text: 'Fixed the typo: "hello world".' },
]);

const spelledRight = customVerifier('spelling', async ({ env }) => {
  const text = await env.readFile('greeting.txt');
  return { pass: text.startsWith('hello'), feedback: text.startsWith('hello') ? 'ok' : `greeting.txt still reads: ${text.trim()}` };
});

const result = await runAgent(
  {
    provider,
    model: 'scripted',
    env,
    tools: fsTools(),
    plugins: [stopGate({ verifiers: [spelledRight] }), stuckDetector()],
    sinks: [(e) => e.type === 'tool.end' && console.log(`  ${e.call.name} → ${String(e.result.content).split('\n')[0]}`)],
  },
  'Fix the typo in greeting.txt',
);

console.log(result.status, '-', result.finalText);
console.log('file:', await env.readFile('greeting.txt'));
