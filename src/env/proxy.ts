/**
 * EgressProxy — a tiny zero-dependency HTTP/HTTPS forward proxy that enforces a
 * hostname allowlist (`NetworkPolicy` mode `allowlist`).
 *
 * Why: Seatbelt cannot filter by domain name — it can only restrict connections to
 * localhost ports — so domain filtering needs a proxy plus an OS rule that blocks
 * direct egress (srt, Claude Code and Codex all use this pattern; research/03 §1.2,
 * §1.7). Deny-by-default and DNS-rebinding protection are mandatory (Codex
 * network-proxy: allowlisted hostnames that resolve to private IPs stay blocked).
 *
 * Semantics:
 *  - `CONNECT host:port` (HTTPS, any TLS protocol) → tunnel if allowed, else `403`.
 *  - Absolute-URI requests (`GET http://host/path`) → forwarded if allowed, else `403`.
 *  - The hostname is checked first (no DNS for denied hosts), then resolved once; the
 *    proxy connects to the address it checked (no TOCTOU re-resolution). Private,
 *    loopback, link-local and CGNAT addresses are refused unless the matching allow
 *    entry is an IP literal / `localhost`, or `allowPrivateAddresses` is set.
 *  - No TLS termination, so no method filtering or credential injection (future work:
 *    research/03 §7.3 `methods`, `secrets`).
 *  - Listens on 127.0.0.1 with an ephemeral port; `close()` destroys every open socket.
 */
import dns from 'node:dns/promises';
import http from 'node:http';
import net from 'node:net';
import { checkHost, type EgressDecision, type NetworkPolicy } from './policy.ts';

export interface EgressProxyOptions {
  policy: NetworkPolicy;
  host?: string;
  port?: number;
  /** Injectable resolver (tests). Default: dns.lookup(all). */
  resolve?: (host: string) => Promise<string[]>;
  connectTimeoutMs?: number;
  onDecision?: (d: EgressLogEntry) => void;
  /** Max decisions kept in `log`. Default 500. */
  maxLog?: number;
}

export interface EgressLogEntry extends EgressDecision {
  ts: number;
  host: string;
  port: number;
  method: string;
}

const PRIVATE = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  // Same reserved/documentation ranges as the web_fetch SSRF guard (integrations/web.ts).
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['240.0.0.0', 4],
] as const)
  PRIVATE.addSubnet(a, p, 'ipv4');
for (const [a, p] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2001:db8::', 32],
] as const)
  PRIVATE.addSubnet(a, p, 'ipv6');

/** Expand an IPv6 string (at most one `::`, optional trailing dotted IPv4) into 8 groups, or null. */
function expandV6(ip: string): number[] | null {
  let addr = ip.toLowerCase().split('%')[0];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (v4) {
    const n = v4[1].split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
    addr = addr.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const parts = [...head, ...Array(Math.max(0, fill)).fill('0'), ...tail].map((h) => parseInt(h || '0', 16));
  return parts.length === 8 && parts.every((x) => Number.isInteger(x) && x >= 0 && x <= 0xffff) ? parts : null;
}

/**
 * The IPv4 destination an IPv6 address tunnels to, or null: v4-mapped `::ffff:0:0/96` (in
 * either spelling — getaddrinfo returns `::ffff:7f00:1`), NAT64 `64:ff9b::/96` and 6to4
 * `2002::/16`. An attacker-controlled AAAA record for an allowlisted host can otherwise
 * point the sandbox at 127.0.0.1, 10.x or 169.254.169.254 past the v4 blocklist.
 */
function embeddedIPv4(address: string): string | null {
  const p = expandV6(address);
  if (!p) return null;
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  if (p.slice(0, 5).every((x) => x === 0) && p[5] === 0xffff) return v4(p[6], p[7]);
  if (p[0] === 0x64 && p[1] === 0xff9b) return v4(p[6], p[7]);
  if (p[0] === 0x2002) return v4(p[1], p[2]);
  return null;
}

/** True for loopback / RFC1918 / link-local / CGNAT / unspecified / multicast / reserved addresses, incl. IPv6 addresses that embed one. */
export function isPrivateAddress(address: string): boolean {
  const fam = net.isIP(address);
  if (fam === 4) return PRIVATE.check(address, 'ipv4');
  if (fam === 6) {
    const inner = embeddedIPv4(address);
    if (inner && PRIVATE.check(inner, 'ipv4')) return true;
    return PRIVATE.check(address, 'ipv6');
  }
  return false;
}

function stripBrackets(h: string): string {
  return h.replace(/^\[|\]$/g, '');
}

export class EgressProxy {
  readonly log: EgressLogEntry[] = [];
  private policy: NetworkPolicy;
  private opts: EgressProxyOptions;
  private server: http.Server | null = null;
  private sockets = new Set<net.Socket>();
  private _port = 0;

  constructor(opts: EgressProxyOptions) {
    this.opts = opts;
    this.policy = opts.policy;
  }

  get port(): number {
    return this._port;
  }

  get url(): string {
    return `http://127.0.0.1:${this._port}`;
  }

  get running(): boolean {
    return this.server !== null;
  }

  setPolicy(policy: NetworkPolicy): void {
    this.policy = policy;
  }

  async start(): Promise<number> {
    if (this.server) return this._port;
    const server = http.createServer((req, res) => void this.onRequest(req, res));
    server.on('connect', (req, socket, head) => void this.onConnect(req, socket as net.Socket, head));
    server.on('connection', (s: net.Socket) => this.track(s));
    server.on('clientError', (_err, socket) => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.opts.port ?? 0, this.opts.host ?? '127.0.0.1', () => resolve());
    });
    this.server = server;
    this._port = (server.address() as net.AddressInfo).port;
    return this._port;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Decide whether host:port may be reached; resolves DNS and returns the address to dial. */
  async decide(host: string, port: number, method: string): Promise<EgressDecision & { address?: string }> {
    const h = stripBrackets(host);
    const base = checkHost(this.policy, h, port);
    let result: EgressDecision & { address?: string } = base;
    if (base.allowed) {
      const literal = net.isIP(h) !== 0;
      const explicitLocal = literal || h.toLowerCase() === 'localhost';
      const allowPrivate = (this.policy.mode === 'allowlist' && this.policy.allowPrivateAddresses) || this.policy.mode === 'all';
      let addresses: string[];
      try {
        addresses = literal ? [h] : await (this.opts.resolve ?? defaultResolve)(h);
      } catch (e) {
        addresses = [];
        result = { allowed: false, reason: `DNS lookup failed for ${h}: ${(e as Error).message}` };
      }
      if (result.allowed) {
        if (!addresses.length) result = { allowed: false, reason: `no addresses for ${h}` };
        else if (!explicitLocal && !allowPrivate && addresses.some(isPrivateAddress)) {
          result = { allowed: false, reason: `${h} resolves to a private address (${addresses.find(isPrivateAddress)}); blocked by DNS-rebinding protection` };
        } else result = { ...base, address: addresses[0] };
      }
    }
    const entry: EgressLogEntry = { ts: Date.now(), host: h, port, method, allowed: result.allowed, reason: result.reason, matched: result.matched };
    this.log.push(entry);
    if (this.log.length > (this.opts.maxLog ?? 500)) this.log.splice(0, this.log.length - (this.opts.maxLog ?? 500));
    this.opts.onDecision?.(entry);
    return result;
  }

  private track(s: net.Socket): void {
    this.sockets.add(s);
    s.on('close', () => this.sockets.delete(s));
    s.on('error', () => s.destroy());
  }

  private async onConnect(req: http.IncomingMessage, client: net.Socket, head: Buffer): Promise<void> {
    this.track(client);
    const target = req.url ?? '';
    const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(target);
    if (!m) {
      client.end('HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\nmalformed CONNECT target\n');
      return;
    }
    const port = Number(m[2]);
    const d = await this.decide(m[1], port, 'CONNECT');
    if (!d.allowed || !d.address) {
      const body = `Blocked by sandbox network policy: ${d.reason}\n`;
      client.end(`HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nX-Sandbox-Proxy: blocked\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`);
      return;
    }
    const upstream = net.connect({ host: d.address, port });
    this.track(upstream);
    const timer = setTimeout(() => upstream.destroy(new Error('connect timeout')), this.opts.connectTimeoutMs ?? 15_000);
    let connected = false;
    upstream.once('connect', () => {
      connected = true;
      clearTimeout(timer);
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.once('error', (err) => {
      clearTimeout(timer);
      if (!connected && client.writable) client.end(`HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n${err.message}\n`);
      else client.destroy();
    });
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => {
      if (connected) client.destroy();
    });
  }

  private async onRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? '');
      if (url.protocol !== 'http:') throw new Error('only http:// absolute URIs are proxied (use CONNECT for https)');
    } catch (e) {
      res.writeHead(400, { 'content-type': 'text/plain', connection: 'close' }).end(`Bad proxy request: ${(e as Error).message}\n`);
      return;
    }
    const port = url.port ? Number(url.port) : 80;
    const d = await this.decide(url.hostname, port, req.method ?? 'GET');
    if (!d.allowed || !d.address) {
      res.writeHead(403, { 'content-type': 'text/plain', 'x-sandbox-proxy': 'blocked', connection: 'close' }).end(`Blocked by sandbox network policy: ${d.reason}\n`);
      return;
    }
    const headers = { ...req.headers };
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const upstream = http.request(
      { host: d.address, port, method: req.method, path: url.pathname + url.search, headers, setHost: false, timeout: this.opts.connectTimeoutMs ?? 15_000 },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on('socket', (s) => this.track(s));
    upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
    upstream.on('error', (err) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end(`Bad gateway: ${err.message}\n`);
    });
    req.pipe(upstream);
  }
}

async function defaultResolve(host: string): Promise<string[]> {
  const rows = await dns.lookup(host, { all: true, verbatim: true });
  return rows.map((r) => r.address);
}

/** Proxy environment variables for commands (both cases: curl only honors lowercase http_proxy). */
export function proxyEnv(proxyUrl: string): Record<string, string> {
  return {
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    all_proxy: proxyUrl,
    // Everything goes through the proxy; inherited NO_PROXY would send traffic around it (and be blocked).
    NO_PROXY: '',
    no_proxy: '',
    // Node ≥24 fetch/http honor proxy env only with this flag.
    NODE_USE_ENV_PROXY: '1',
  };
}
