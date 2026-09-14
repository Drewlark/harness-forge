import type { JsonSchema, Tool, ToolAnnotations, ToolContext, ToolResult } from '../core/types.ts';

export function defineTool<I>(def: {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  annotations?: ToolAnnotations;
  strict?: boolean;
  timeoutMs?: number;
  execute: (input: I, ctx: ToolContext) => Promise<ToolResult | string>;
}): Tool<I> {
  return def;
}

export function ok(content: string, meta?: Record<string, unknown>): ToolResult {
  return { content, ...(meta ? { meta } : {}) };
}

export function fail(content: string, meta?: Record<string, unknown>): ToolResult {
  return { content, isError: true, ...(meta ? { meta } : {}) };
}

/** Rename a tool (e.g. to match a model's trained tool names) without changing behavior. */
export function renameTool<I>(tool: Tool<I>, name: string, description?: string): Tool<I> {
  return { ...tool, name, description: description ?? tool.description };
}

/** Restrict a tool set by name. */
export function pickTools(tools: Tool[], names: string[]): Tool[] {
  const set = new Set(names);
  return tools.filter((t) => set.has(t.name));
}
