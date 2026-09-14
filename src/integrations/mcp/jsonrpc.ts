/**
 * JSON-RPC 2.0 message types, MCP error codes and the transport contract used by
 * the zero-dependency MCP client.
 *
 * Error codes (MCP 2026-07-28 basic/index): standard JSON-RPC codes plus the
 * MCP-reserved range -32020..-32099 — HeaderMismatch (-32020),
 * MissingRequiredClientCapability (-32021), UnsupportedProtocolVersion (-32022).
 * A "recognized modern error" in a probe response identifies a stateless
 * (2026-07-28+) server; anything else identifies a legacy (initialize-based) one
 * (research/03 §4.1; spec versioning "Backward Compatibility").
 */

export type JsonRpcId = string | number;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: JsonRpcId;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId | null;
  result?: any;
  error?: JsonRpcErrorObject;
}

export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

export const RpcErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  HeaderMismatch: -32020,
  MissingRequiredClientCapability: -32021,
  UnsupportedProtocolVersion: -32022,
} as const;

export const MODERN_ERROR_CODES: ReadonlySet<number> = new Set([RpcErrorCode.HeaderMismatch, RpcErrorCode.MissingRequiredClientCapability, RpcErrorCode.UnsupportedProtocolVersion]);

/** An error response received from the MCP server. */
export class McpError extends Error {
  readonly code: number;
  readonly data?: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'McpError';
    this.code = code;
    this.data = data;
  }
}

/** Transport-level failure (process exit, HTTP status, broken stream). */
export class McpTransportError extends Error {
  readonly status?: number;
  readonly body?: string;
  readonly rpcError?: JsonRpcErrorObject;
  constructor(message: string, extra: { status?: number; body?: string; rpcError?: JsonRpcErrorObject } = {}) {
    super(message);
    this.name = 'McpTransportError';
    this.status = extra.status;
    this.body = extra.body;
    this.rpcError = extra.rpcError;
  }
}

/** Request exceeded its deadline (local error; never confused with a server error code). */
export class McpTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpTimeoutError';
  }
}

export function isResponse(m: JsonRpcMessage): m is JsonRpcResponse {
  return 'id' in m && m.id !== undefined && !('method' in m) && ('result' in m || 'error' in m);
}

export function isRequest(m: JsonRpcMessage): m is JsonRpcRequest {
  return 'method' in m && 'id' in m && m.id !== undefined && m.id !== null;
}

export function isNotification(m: JsonRpcMessage): m is JsonRpcNotification {
  return 'method' in m && !('id' in m && m.id !== undefined);
}

export function isJsonRpcMessage(v: unknown): v is JsonRpcMessage {
  return !!v && typeof v === 'object' && (v as { jsonrpc?: unknown }).jsonrpc === '2.0';
}

export interface TransportSendOptions {
  signal?: AbortSignal;
  /** Extra HTTP headers (ignored by stdio). */
  headers?: Record<string, string>;
}

/**
 * A duplex JSON-RPC channel. `send` resolves when the message is written (stdio)
 * or when the HTTP response for that POST has been fully consumed (streamable HTTP;
 * `requestScoped` = true), with every message received dispatched to `onmessage`.
 */
export interface McpTransport {
  readonly kind: 'stdio' | 'http';
  readonly requestScoped: boolean;
  onmessage?: (message: JsonRpcMessage) => void;
  onclose?: (error?: Error) => void;
  start(): Promise<void>;
  send(message: JsonRpcMessage, opts?: TransportSendOptions): Promise<void>;
  close(): Promise<void>;
  /** Diagnostic tail (e.g. server stderr) for error messages. */
  diagnostics?(): string;
}
