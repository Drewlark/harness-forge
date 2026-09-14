/**
 * MCP stdio transport: spawn the server, newline-delimited JSON-RPC on stdin/stdout.
 *
 * Spec (stdio binding, 2025-06-18 … 2026-07-28): one message per line with no
 * embedded newlines; stderr is logging only (never an error signal); shutdown =
 * close stdin → wait → SIGTERM → SIGKILL.
 *
 * Security: the child inherits only a small allowlist of environment variables by
 * default (like the official SDKs) so third-party servers don't receive the
 * harness's API keys; pass `env` explicitly for credentials a server needs.
 * research/03 §4.1 recommends running stdio servers inside the same sandbox policy
 * as bash — wrap `command` with your sandbox launcher to do so.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { isJsonRpcMessage, McpTransportError, type JsonRpcMessage, type McpTransport, type TransportSendOptions } from './jsonrpc.ts';

export interface StdioServerParams {
  command: string;
  args?: string[];
  /** Extra environment variables for the server. */
  env?: Record<string, string>;
  cwd?: string;
  /** true = full parent env, false = none, list = those names (default: DEFAULT_INHERITED_ENV). */
  inheritEnv?: boolean | string[];
  /** Receives server stderr chunks (logging). */
  onStderr?: (chunk: string) => void;
  /** Grace period for each shutdown step. Default 2000 ms. */
  shutdownGraceMs?: number;
}

export const DEFAULT_INHERITED_ENV =
  process.platform === 'win32'
    ? ['APPDATA', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'PATH', 'PROCESSOR_ARCHITECTURE', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'USERNAME', 'USERPROFILE', 'PROGRAMFILES']
    : ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'USER', 'LANG', 'LC_ALL', 'TMPDIR'];

const MAX_STDERR_TAIL = 8_000;

export class StdioTransport implements McpTransport {
  readonly kind = 'stdio' as const;
  readonly requestScoped = false;
  onmessage?: (message: JsonRpcMessage) => void;
  onclose?: (error?: Error) => void;
  private params: StdioServerParams;
  private child?: ChildProcess;
  private buffer = '';
  private stderrTail = '';
  private exited = false;
  private exitPromise?: Promise<void>;

  constructor(params: StdioServerParams) {
    this.params = params;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  diagnostics(): string {
    return this.stderrTail.trim();
  }

  private buildEnv(): NodeJS.ProcessEnv {
    const inherit = this.params.inheritEnv ?? DEFAULT_INHERITED_ENV;
    const env: NodeJS.ProcessEnv = {};
    if (inherit === true) Object.assign(env, process.env);
    else if (Array.isArray(inherit)) for (const k of inherit) if (process.env[k] !== undefined && !process.env[k]!.startsWith('()')) env[k] = process.env[k];
    return { ...env, ...this.params.env };
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.params.command, this.params.args ?? [], {
        cwd: this.params.cwd,
        env: this.buildEnv(),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      this.child = child;
      let started = false;
      this.exitPromise = new Promise((res) => child.once('close', () => res()));
      child.once('spawn', () => {
        started = true;
        resolve();
      });
      child.once('error', (err) => {
        if (!started) reject(new McpTransportError(`failed to start MCP server "${this.params.command}": ${err.message}`));
        else this.finish(new McpTransportError(`MCP server process error: ${err.message}`));
      });
      child.stdout!.setEncoding('utf8');
      child.stdout!.on('data', (chunk: string) => this.onData(chunk));
      child.stderr!.setEncoding('utf8');
      child.stderr!.on('data', (chunk: string) => {
        this.stderrTail = (this.stderrTail + chunk).slice(-MAX_STDERR_TAIL);
        this.params.onStderr?.(chunk);
      });
      child.stdin!.on('error', () => {
        /* EPIPE after exit is reported via 'close' */
      });
      child.once('close', (code, signal) => {
        this.exited = true;
        const tail = this.diagnostics();
        this.finish(new McpTransportError(`MCP server process exited (code ${code ?? 'null'}${signal ? `, signal ${signal}` : ''})${tail ? `; stderr: ${tail.slice(-500)}` : ''}`));
      });
    });
  }

  private closedNotified = false;

  private finish(err?: Error): void {
    if (this.closedNotified) return;
    this.closedNotified = true;
    this.onclose?.(err);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        this.stderrTail = (this.stderrTail + `\n[non-JSON stdout] ${line.slice(0, 200)}`).slice(-MAX_STDERR_TAIL);
        continue;
      }
      const msgs = Array.isArray(parsed) ? parsed : [parsed];
      for (const m of msgs) if (isJsonRpcMessage(m)) this.onmessage?.(m);
    }
  }

  async send(message: JsonRpcMessage, _opts: TransportSendOptions = {}): Promise<void> {
    const stdin = this.child?.stdin;
    if (!stdin || this.exited || stdin.destroyed || !stdin.writable) throw new McpTransportError('MCP server process is not running');
    const line = `${JSON.stringify(message)}\n`;
    await new Promise<void>((resolve, reject) => {
      const okToContinue = stdin.write(line, (err) => (err ? reject(new McpTransportError(`write to MCP server failed: ${err.message}`)) : undefined));
      if (okToContinue) resolve();
      else stdin.once('drain', () => resolve());
    });
  }

  async close(): Promise<void> {
    const child = this.child;
    if (!child || this.exited) return;
    const grace = this.params.shutdownGraceMs ?? 2_000;
    const waitExit = (ms: number) => Promise.race([this.exitPromise!.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms).unref())]);
    try {
      child.stdin?.end();
    } catch {
      /* ignore */
    }
    if (await waitExit(grace)) return;
    child.kill('SIGTERM');
    if (await waitExit(grace)) return;
    child.kill('SIGKILL');
    await waitExit(grace);
  }
}
