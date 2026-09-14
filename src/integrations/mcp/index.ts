/**
 * Zero-dependency MCP client: JSON-RPC over stdio and Streamable HTTP, legacy
 * (initialize) and modern (2026-07-28 stateless) protocol eras, tool mapping with an
 * explicit trust model, and plugin/connection helpers. See research/03 §4.1.
 */
export * from './jsonrpc.ts';
export * from './stdio.ts';
export * from './http.ts';
export * from './client.ts';
export * from './tools.ts';
export * from './plugin.ts';
