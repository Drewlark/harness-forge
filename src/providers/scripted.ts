/**
 * ScriptedProvider — deterministic fake model for tests, evals of harness
 * logic, and replaying recorded trajectories without spending tokens.
 */
import type { ContentPart, ModelCapabilities, ModelProvider, ModelRequest, ModelResponse, StopReason, Usage } from '../core/types.ts';
import { estimateMessageTokens, newId } from '../core/util.ts';

export type ScriptStep =
  | ModelResponse
  | { text?: string; toolCalls?: Array<{ name: string; input: unknown; id?: string }>; stopReason?: StopReason; usage?: Partial<Usage> }
  | ((req: ModelRequest, callIndex: number) => ModelResponse | Promise<ModelResponse> | ScriptStepLiteral | Promise<ScriptStepLiteral>);

type ScriptStepLiteral = { text?: string; toolCalls?: Array<{ name: string; input: unknown; id?: string }>; stopReason?: StopReason; usage?: Partial<Usage> };

export interface ScriptedProviderOptions {
  /** What to do when the script runs out: repeat the last step, end with text, or throw. */
  onExhausted?: 'repeat-last' | 'end' | 'throw';
  capabilities?: Partial<ModelCapabilities>;
}

function isResponse(x: unknown): x is ModelResponse {
  return !!x && typeof x === 'object' && 'content' in x && 'stopReason' in x;
}

export function literalToResponse(step: ScriptStepLiteral, req: ModelRequest): ModelResponse {
  const content: ContentPart[] = [];
  if (step.text) content.push({ type: 'text', text: step.text });
  for (const c of step.toolCalls ?? []) content.push({ type: 'tool_call', id: c.id ?? newId('call'), name: c.name, input: c.input });
  // Like a real server, count the system prompt and tool schemas as input too.
  const inputTokens = estimateMessageTokens(req.messages) + Math.ceil((JSON.stringify(req.system ?? []).length + JSON.stringify(req.tools ?? []).length) / 3.5);
  return {
    id: newId('msg'),
    model: req.model,
    content,
    stopReason: step.stopReason ?? (step.toolCalls?.length ? 'tool_use' : 'end_turn'),
    usage: { inputTokens, outputTokens: estimateMessageTokens([{ role: 'assistant', content }]) + 5, ...step.usage },
  };
}

export class ScriptedProvider implements ModelProvider {
  readonly name = 'scripted';
  readonly requests: ModelRequest[] = [];
  private i = 0;
  private steps: ScriptStep[];
  private opts: ScriptedProviderOptions;

  constructor(steps: ScriptStep[], opts: ScriptedProviderOptions = {}) {
    this.steps = steps;
    this.opts = opts;
  }

  push(...steps: ScriptStep[]): void {
    this.steps.push(...steps);
  }

  get callCount(): number {
    return this.i;
  }

  async generate(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(structuredClone({ ...req, signal: undefined }));
    let step = this.steps[this.i];
    if (step === undefined) {
      const mode = this.opts.onExhausted ?? 'end';
      if (mode === 'throw') throw new Error(`ScriptedProvider exhausted after ${this.i} calls`);
      if (mode === 'repeat-last' && this.steps.length) step = this.steps[this.steps.length - 1];
      else step = { text: '[script exhausted]' };
    }
    const index = this.i++;
    const resolved = typeof step === 'function' ? await step(req, index) : step;
    return isResponse(resolved) ? resolved : literalToResponse(resolved, req);
  }

  capabilities(): ModelCapabilities {
    return { contextWindow: 200_000, maxOutputTokens: 32_000, parallelToolCalls: true, ...this.opts.capabilities };
  }
}
