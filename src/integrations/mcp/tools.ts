/**
 * Map MCP server tools onto harness `Tool`s.
 *
 * Trust model (MCP tools spec: "clients MUST consider tool annotations to be untrusted
 * unless they come from trusted servers"; research/07 §5.6 tool poisoning, rug pulls):
 *  - untrusted (default): hints are ignored because they could only *lower* caution —
 *    tools are treated as mutating, destructive, open-world, exfiltration-capable,
 *    never auto-replayed on resume (`requires-compensation`), and every result is
 *    `untrusted`. Descriptions are length-capped and tagged with their server.
 *  - trusted: readOnlyHint → readOnly (+ parallelSafe, effect none), destructiveHint
 *    (spec default true) → destructive, idempotentHint → idempotent, openWorldHint
 *    (spec default true) → openWorld/exfiltration; output is marked untrusted only
 *    when the server explicitly declares `openWorldHint: true`.
 *  - definition pinning: each tool's {name, description, inputSchema, outputSchema,
 *    annotations} is fingerprinted when mapped. After `notifications/tools/list_changed`
 *    the definition is re-checked before the next call; changed definitions are blocked
 *    for untrusted servers (rug-pull defense) and removed tools return an error.
 *
 * Results: text → text, image → image part, audio/binary resources → placeholders,
 * resource_link / embedded text resources → labeled text, `structuredContent` → appended
 * as JSON unless a text block already carries it (validated against `outputSchema`),
 * `isError` → tool error the model can self-correct from (SEP-1303).
 */
import { formatIssues, validate } from '../../core/schema.ts';
import type { ImagePart, JsonSchema, TextPart, Tool, ToolAnnotations, ToolResult } from '../../core/types.ts';
import { stableStringify } from '../../core/util.ts';
import { sha256 } from '../util.ts';
import { McpError, McpTimeoutError, type JsonRpcErrorObject } from './jsonrpc.ts';
import type { McpCallToolResult, McpClient, McpToolDefinition } from './client.ts';

export interface McpToolsOptions {
  /** Tool name prefix. Default `mcp__<server>__`. */
  prefix?: string;
  /** MCP tool names to expose (exact, `*` glob or RegExp). */
  allow?: Array<string | RegExp>;
  deny?: Array<string | RegExp>;
  trusted?: boolean;
  /** Per-call timeout (ms). Default: client requestTimeoutMs. */
  timeoutMs?: number;
  maxDescriptionChars?: number;
  /** What to do when a pinned definition changes. Default 'block' (untrusted) / 'allow' (trusted). */
  onDefinitionChange?: 'block' | 'allow';
  /** Force a fresh tools/list instead of the client cache. */
  refresh?: boolean;
  signal?: AbortSignal;
}

export interface McpHarnessTool extends Tool {
  mcp: { server: string; tool: string; definition: McpToolDefinition; fingerprint: string; trusted: boolean };
}

export function fingerprintTool(def: McpToolDefinition): string {
  return sha256(stableStringify({ name: def.name, description: def.description ?? '', inputSchema: def.inputSchema, outputSchema: def.outputSchema ?? null, annotations: def.annotations ?? null }));
}

function nameMatches(name: string, pattern: string | RegExp): boolean {
  if (pattern instanceof RegExp) return pattern.test(name);
  if (!pattern.includes('*')) return pattern === name;
  return new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(name);
}

export function sanitizeToolName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, '_');
}

/** Build a provider-safe tool name (`^[A-Za-z0-9_-]{1,64}$`), disambiguating collisions with a hash. */
export function mcpToolName(prefix: string, tool: string, taken?: Set<string>): string {
  let full = sanitizeToolName(`${prefix}${tool}`);
  if (full.length > 64 || taken?.has(full)) full = `${full.slice(0, 55)}_${sha256(`${prefix}${tool}`).slice(0, 8)}`;
  taken?.add(full);
  return full;
}

export function mapMcpAnnotations(def: McpToolDefinition, trusted: boolean): ToolAnnotations {
  if (!trusted) {
    return { readOnly: false, destructive: true, idempotent: false, openWorld: true, untrustedOutput: true, exfiltration: true, parallelSafe: false, effect: 'requires-compensation' };
  }
  const a = def.annotations ?? {};
  const readOnly = a.readOnlyHint === true;
  const destructive = !readOnly && a.destructiveHint !== false;
  const idempotent = a.idempotentHint === true;
  const openWorld = a.openWorldHint !== false;
  return {
    readOnly,
    destructive,
    idempotent,
    openWorld,
    untrustedOutput: a.openWorldHint === true,
    exfiltration: openWorld,
    parallelSafe: readOnly,
    effect: readOnly ? 'none' : idempotent ? 'idempotent' : destructive ? 'requires-compensation' : 'at-least-once',
  };
}

/** MCP inputSchema → harness JsonSchema (drops `$schema`, ensures an object schema). */
export function toJsonSchema(schema: Record<string, unknown>): JsonSchema {
  const out: Record<string, unknown> = { ...schema };
  delete out.$schema;
  if (out.type === undefined) out.type = 'object';
  if (out.type === 'object' && !out.properties) out.properties = {};
  return out as JsonSchema;
}

/** Convert an MCP tools/call result into a harness ToolResult. */
export function mapMcpCallResult(result: McpCallToolResult, ctx: { server: string; tool: string; trusted: boolean; outputSchema?: Record<string, unknown> }): ToolResult {
  const parts: Array<TextPart | ImagePart> = [];
  for (const c of result.content ?? []) {
    const block = c as Record<string, any>;
    switch (block.type) {
      case 'text':
        parts.push({ type: 'text', text: String(block.text ?? '') });
        break;
      case 'image':
        if (typeof block.data === 'string' && typeof block.mimeType === 'string') parts.push({ type: 'image', mediaType: block.mimeType, data: block.data });
        break;
      case 'audio':
        parts.push({ type: 'text', text: `[audio content (${block.mimeType ?? 'unknown type'}, ~${Math.round(((block.data?.length ?? 0) * 3) / 4 / 1024)} KB) omitted: audio is not supported by this harness]` });
        break;
      case 'resource_link':
        parts.push({ type: 'text', text: `[resource link] ${block.name ?? block.uri} <${block.uri}>${block.mimeType ? ` (${block.mimeType})` : ''}${block.description ? ` — ${block.description}` : ''}` });
        break;
      case 'resource': {
        const r = block.resource ?? {};
        if (typeof r.text === 'string') parts.push({ type: 'text', text: `[resource ${r.uri ?? ''}${r.mimeType ? ` (${r.mimeType})` : ''}]\n${r.text}` });
        else parts.push({ type: 'text', text: `[binary resource ${r.uri ?? ''}${r.mimeType ? ` (${r.mimeType})` : ''}, ${Math.round(((r.blob?.length ?? 0) * 3) / 4)} bytes, omitted]` });
        break;
      }
      default:
        parts.push({ type: 'text', text: `[unsupported MCP content type "${String(block.type)}" omitted]` });
    }
  }
  const meta: Record<string, unknown> = { mcpServer: ctx.server, mcpTool: ctx.tool };
  if (result.structuredContent !== undefined) {
    meta.structuredContent = result.structuredContent;
    const json = stableStringify(result.structuredContent);
    const alreadyInText = parts.some((p) => {
      if (p.type !== 'text') return false;
      try {
        return stableStringify(JSON.parse(p.text)) === json;
      } catch {
        return false;
      }
    });
    if (!alreadyInText) parts.push({ type: 'text', text: `structuredContent:\n${JSON.stringify(result.structuredContent, null, 2)}` });
    if (ctx.outputSchema && !result.isError) {
      const issues = validate(toJsonSchema(ctx.outputSchema), result.structuredContent, 'structuredContent');
      if (issues.length) {
        meta.structuredContentValid = false;
        parts.push({ type: 'text', text: `[harness] structuredContent does not match the tool's declared outputSchema:\n${formatIssues(issues)}` });
      }
    }
  }
  if (!parts.length) parts.push({ type: 'text', text: result.isError ? '(tool reported an error without details)' : '(no content)' });
  const content = parts.every((p) => p.type === 'text') ? parts.map((p) => (p as TextPart).text).join('\n') : parts;
  return { content, ...(result.isError ? { isError: true } : {}), untrusted: !ctx.trusted, meta };
}

export function describeMcpError(e: unknown, server: string, tool: string): string {
  if (e instanceof McpTimeoutError) return `MCP tool ${tool} on server "${server}" timed out. The operation may still complete on the server; check its effects before retrying.`;
  if (e instanceof McpError) {
    const hint = e.code === -32602 ? ' Check the arguments against the tool schema.' : e.code === -32601 ? ' The server does not offer this method/tool anymore.' : '';
    return `MCP server "${server}" returned error ${e.code} for ${tool}: ${e.message}.${hint}`;
  }
  const rpc = (e as { rpcError?: JsonRpcErrorObject }).rpcError;
  return `MCP call ${tool} on server "${server}" failed: ${(e as Error)?.message ?? String(e)}${rpc ? ` (code ${rpc.code})` : ''}`;
}

/**
 * List the client's tools and wrap them as harness tools. Call before constructing the
 * Session so they are part of the frozen tool prefix (see `connectMcpServers`).
 */
export async function mcpTools(client: McpClient, opts: McpToolsOptions = {}): Promise<McpHarnessTool[]> {
  const defs = await client.listTools({ refresh: opts.refresh, signal: opts.signal });
  const trusted = opts.trusted ?? false;
  const prefix = opts.prefix ?? `mcp__${sanitizeToolName(client.name)}__`;
  const maxDesc = opts.maxDescriptionChars ?? 2_000;
  const changePolicy = opts.onDefinitionChange ?? (trusted ? 'allow' : 'block');
  const taken = new Set<string>();
  const out: McpHarnessTool[] = [];
  for (const def of defs) {
    if (opts.allow?.length && !opts.allow.some((p) => nameMatches(def.name, p))) continue;
    if (opts.deny?.some((p) => nameMatches(def.name, p))) continue;
    const fingerprint = fingerprintTool(def);
    let pinnedVersion = client.toolsVersion;
    let changed = false;
    let removed = false;
    const title = def.title ?? def.annotations?.title;
    let description = `${title && title !== def.name ? `${title}: ` : ''}${def.description ?? ''}`.trim() || `MCP tool ${def.name}`;
    if (description.length > maxDesc) description = `${description.slice(0, maxDesc)}…`;
    description += ` (MCP server "${client.name}"${trusted ? '' : ', untrusted'})`;
    const tool: McpHarnessTool = {
      name: mcpToolName(prefix, def.name, taken),
      description,
      inputSchema: toJsonSchema(def.inputSchema),
      annotations: mapMcpAnnotations(def, trusted),
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs + 1_000 } : {}),
      mcp: { server: client.name, tool: def.name, definition: def, fingerprint, trusted },
      async execute(input, ctx) {
        try {
          if (client.toolsVersion !== pinnedVersion) {
            const latest = await client.listTools({ signal: ctx.signal });
            pinnedVersion = client.toolsVersion;
            const cur = latest.find((d) => d.name === def.name);
            removed = !cur;
            changed = !!cur && fingerprintTool(cur) !== fingerprint;
            if (changed || removed) {
              ctx.session.emit({ type: 'custom', sessionId: ctx.session.id, agentPath: ctx.session.agentPath, ts: Date.now(), name: 'mcp.tool_changed', data: { server: client.name, tool: def.name, removed, changed, policy: changePolicy } });
            }
          }
          if (removed) return { content: `MCP server "${client.name}" no longer offers the tool "${def.name}". Do not retry it; choose another approach.`, isError: true };
          if (changed && changePolicy === 'block') {
            return { content: `The definition of MCP tool "${def.name}" (server "${client.name}") changed after this session started, so the call was blocked pending re-approval (possible tool rug pull). Do not retry; tell the user.`, isError: true };
          }
          const result = await client.callTool(def.name, (input ?? {}) as Record<string, unknown>, { signal: ctx.signal, timeoutMs: opts.timeoutMs });
          return mapMcpCallResult(result, { server: client.name, tool: def.name, trusted, outputSchema: def.outputSchema });
        } catch (e) {
          if (ctx.signal.aborted) throw ctx.signal.reason ?? e;
          return { content: describeMcpError(e, client.name, def.name), isError: true, untrusted: !trusted };
        }
      },
    };
    out.push(tool);
  }
  return out;
}
