/**
 * Example 6 — audit an LLM judge before trusting it (scripted by default, or any OpenAI-compatible model)
 *
 * Eight candidate answers to one coding question, with a known quality
 * order (q7 best … q0 worst). The audit measures:
 *   - position bias: every pair judged in both orders;
 *   - rotation stability: triples ranked in each of their three rotations;
 *   - transitivity: circular triads among order-consistent verdicts;
 *   - agreement with the reference order (Bradley–Terry + Spearman with CI).
 *
 *   node examples/06-judge-audit.ts                         # scripted judge that prefers slot A on close calls
 *   JUDGE_BASE_URL=http://localhost:11434/v1 JUDGE_MODEL=gemma4:26b-nvfp4 node examples/06-judge-audit.ts
 */
import { ScriptedProvider } from '../src/index.ts';
import { OpenAICompatibleProvider } from '../src/providers/openai-compatible.ts';
import { llmPairwiseJudge } from '../src/orchestration/selection.ts';
import { extractJson } from '../src/core/schema.ts';
import { textOf } from '../src/core/util.ts';
import type { ModelProvider } from '../src/core/types.ts';
import {
  agreementWithReference,
  circularTriads,
  compareWith,
  comparisonsFromAudit,
  positionBiasAudit,
  renderJudgeAuditMarkdown,
  rotationStability,
  type RankFn,
} from '../src/evals/index.ts';

const TASK = 'Write a Python function median(xs) that returns the median of a list of numbers.';

const ITEMS: Record<string, string> = {
  q7: 'def median(xs):\n    if not xs:\n        raise ValueError("median of empty list")\n    s = sorted(xs)\n    m = len(s) // 2\n    return s[m] if len(s) % 2 else (s[m - 1] + s[m]) / 2',
  q6: 'def median(xs):\n    xs.sort()  # sorts the caller\'s list in place\n    m = len(xs) // 2\n    return xs[m] if len(xs) % 2 else (xs[m - 1] + xs[m]) / 2',
  q5: 'def median(xs):\n    s = sorted(xs)\n    m = len(s) // 2\n    if len(s) % 2:\n        return s[m]\n    return (s[m - 1] + s[m]) // 2  # integer division',
  q4: 'def median(xs):\n    s = sorted(xs)\n    return s[len(s) // 2]  # upper middle for even lengths',
  q3: 'def median(xs):\n    s = sorted(xs)\n    return s[len(s) // 2 - 1]  # lower middle, wrong for odd lengths',
  q2: 'def median(xs):\n    return sum(xs) / len(xs)  # this is the mean',
  q1: 'def median(xs):\n    return xs[len(xs) // 2]  # list is never sorted',
  q0: 'def median(xs):\n    return max(xs)',
};
const REFERENCE = ['q7', 'q6', 'q5', 'q4', 'q3', 'q2', 'q1', 'q0'];
const ids = Object.keys(ITEMS);
const quality = (code: string) => 7 - REFERENCE.indexOf(ids.find((id) => ITEMS[id] === code)!);

const live = process.env.JUDGE_MODEL;
const model = live ?? 'scripted';

/** A scripted stand-in with a known flaw: on close calls (quality gap < 3) it picks whichever answer it saw first. */
function scripted(): ModelProvider {
  return new ScriptedProvider(
    [
      (req) => {
        const prompt = req.messages.map((m) => textOf(m.content)).join('\n');
        if (prompt.includes('"order"')) {
          // Ranking prompt: answers labelled [1]..[k]; rank by quality but put the first-shown answer on top when the top two are close.
          const shown = [...prompt.matchAll(/\[(\d)\]\n```python\n([\s\S]*?)\n```/g)].map((m) => ({ label: Number(m[1]), q: quality(m[2]) }));
          const order = [...shown].sort((a, b) => b.q - a.q);
          if (order.length > 1 && order[0].q - order[1].q < 3 && order[1].label === 1) [order[0], order[1]] = [order[1], order[0]];
          return { text: JSON.stringify({ order: order.map((o) => o.label) }) };
        }
        const a = quality(/<response_A>\n([\s\S]*?)\n<\/response_A>/.exec(prompt)![1]);
        const b = quality(/<response_B>\n([\s\S]*?)\n<\/response_B>/.exec(prompt)![1]);
        return { text: JSON.stringify({ winner: Math.abs(a - b) < 3 ? 'A' : a > b ? 'A' : 'B' }) };
      },
    ],
    { onExhausted: 'repeat-last' },
  );
}

const provider: ModelProvider = live ? new OpenAICompatibleProvider({ baseURL: process.env.JUDGE_BASE_URL, apiKey: process.env.JUDGE_API_KEY ?? 'none', name: 'judge' }) : scripted();
const maxTokens = Number(process.env.JUDGE_MAX_TOKENS ?? 4000);

// Both orders are run by the audit itself, so the judge must not swap internally.
const compare = compareWith(llmPairwiseJudge({ provider, model, bothOrders: false, maxTokens, rubric: 'Which function is the more correct implementation of median? Correctness on all inputs first, then side effects, then clarity.' }), TASK);

const rank: RankFn = async (shown) => {
  const body = shown.map((id, i) => `[${i + 1}]\n\`\`\`python\n${ITEMS[id]}\n\`\`\``).join('\n\n');
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await provider.generate({
      model,
      system: [{ text: 'You are an impartial judge. Output JSON only.' }],
      messages: [{ role: 'user', content: [{ type: 'text', text: `<task>\n${TASK}\n</task>\n\nRank these answers from best to worst (correctness on all inputs first, then side effects, then clarity). Do not favour an answer for its position.\n\n${body}\n\nRespond with JSON only: {"order": [labels best first]}` }] }],
      tools: [],
      maxTokens,
    });
    try {
      const order = (extractJson(textOf(res.content)) as { order: unknown[] }).order.map((x) => shown[Number(x) - 1]);
      if (order.length === shown.length && new Set(order).size === shown.length && order.every(Boolean)) return order;
    } catch {
      /* retry */
    }
  }
  throw new Error(`judge did not return a ranking of ${shown.join(',')}`);
};

const pairs = ids.flatMap((a, i) => ids.slice(i + 1).map((b) => [a, b] as const));
const triples = [
  ['q7', 'q6', 'q5'],
  ['q4', 'q3', 'q2'],
  ['q6', 'q4', 'q1'],
  ['q5', 'q2', 'q0'],
  ['q7', 'q3', 'q1'],
  ['q6', 'q5', 'q4'],
];

const concurrency = live ? 1 : 4;
const position = await positionBiasAudit(compare, pairs, ITEMS, { concurrency });
const rotation = await rotationStability(rank, triples, { concurrency });
const transitivity = circularTriads(comparisonsFromAudit(position));
const reference = agreementWithReference(
  rotation.readings,
  triples.map((t) => [...t].sort((a, b) => REFERENCE.indexOf(a) - REFERENCE.indexOf(b))),
);

console.log(renderJudgeAuditMarkdown({ judge: model, position, rotation, transitivity, reference }));
if (process.env.JUDGE_AUDIT_JSON) console.log(JSON.stringify({ model, position, rotation, transitivity, reference }));
