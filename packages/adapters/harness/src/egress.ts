/**
 * The egress proxy: every connection the browser makes goes through it.
 *
 * Playwright's request interception only sees the first address of a request. A redirect, a frame
 * in another process or a name that changes its answer between two lookups can all reach an
 * address the interception never checked. The proxy closes that: it resolves the name itself,
 * refuses any private, loopback, link-local, unique-local or metadata address, and then connects
 * to exactly the address it checked.
 *
 * It tunnels HTTPS untouched (the browser's own TLS reaches the store), so it never sees an
 * address path or a page; off-site navigation and payment rules are enforced by the request guard.
 */
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { type AddressInfo, connect, isIPv4, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import type { BrowserContext, LaunchOptions } from 'playwright';
import { HostChecker, type HostVerdict } from './hosts.ts';
import { describeKind, normaliseHost } from './net.ts';

export interface EgressConnection {
  /** `tunnel` for HTTPS and WebSockets, `http` for a plain request. */
  via: 'tunnel' | 'http';
  host: string;
  port: number;
  method?: string;
  /** The full address of a plain HTTP request. A tunnel's addresses are not visible. */
  url?: string;
  outcome: 'allowed' | 'blocked';
  /** Why a blocked connection was refused. */
  reason?: string;
}

export interface EgressBlock {
  host: string;
  kind: Extract<HostVerdict, { allowed: false }>['kind'];
  address: string | null;
  detail: string;
}

export interface EgressProxy {
  /** The value for Playwright's `proxy.server` launch option. */
  server: string;
  port: number;
  hosts: HostChecker;
  /** Every connection the browser asked for, in order. */
  connections: EgressConnection[];
  /** Called for each refused connection. The request guard sets this to record a finding. */
  onBlocked: ((block: EgressBlock) => void) | null;
  close(): Promise<void>;
}

export interface EgressOptions {
  allowLocalhost: boolean;
  /** Share a checker with the request guard. One is created if omitted. */
  hosts?: HostChecker;
}

const CONNECT_TIMEOUT_MS = 15_000;
const MAX_LOG = 2000;

/** IPv4 first: many networks have no IPv6 route. */
function ordered(addresses: string[]): string[] {
  return [...addresses].sort((a, b) => Number(isIPv4(b)) - Number(isIPv4(a)));
}

function splitAuthority(authority: string): { host: string; port: number } | null {
  const match = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(authority.trim());
  if (!match) return null;
  const port = Number(match[2]);
  if (port < 1 || port > 65535) return null;
  return { host: normaliseHost(match[1] ?? ''), port };
}

export function describeBlock(host: string, verdict: Extract<HostVerdict, { allowed: false }>): string {
  if (verdict.kind === 'unresolved')
    return `The name ${host} could not be resolved, so the request was refused.`;
  const what = describeKind(verdict.kind);
  if (verdict.address && verdict.address !== host) {
    return `A request to ${host} was blocked: it resolves to ${verdict.address}, ${what}.`;
  }
  return `A request to ${host} was blocked: it is ${what}.`;
}

export async function startEgressProxy(options: EgressOptions): Promise<EgressProxy> {
  const hosts = options.hosts ?? new HostChecker({ allowLocalhost: options.allowLocalhost });
  const connections: EgressConnection[] = [];
  const sockets = new Set<Duplex>();
  let ownPort = 0;

  const track = (socket: Duplex): void => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  };
  const log = (entry: EgressConnection): void => {
    if (connections.length < MAX_LOG) connections.push(entry);
  };

  const proxy: EgressProxy = { server: '', port: 0, hosts, connections, onBlocked: null, close };

  /** Check a host. Null means refused, and the refusal has been logged and reported. */
  async function admit(entry: Omit<EgressConnection, 'outcome'>): Promise<string[] | null> {
    const verdict: HostVerdict =
      entry.port === ownPort &&
      (entry.host === '127.0.0.1' || entry.host === 'localhost' || entry.host === '::1')
        ? { allowed: false, kind: 'loopback', address: entry.host } // never proxy to the proxy itself
        : await hosts.check(entry.host);
    if (verdict.allowed) {
      log({ ...entry, outcome: 'allowed' });
      return ordered(verdict.addresses);
    }
    const detail = describeBlock(entry.host, verdict);
    log({ ...entry, outcome: 'blocked', reason: detail });
    if (verdict.kind !== 'unresolved') {
      proxy.onBlocked?.({ host: entry.host, kind: verdict.kind, address: verdict.address, detail });
    }
    return null;
  }

  /** Connect to the first address that answers. The addresses were all checked, so any will do. */
  function dial(addresses: string[], port: number): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const attempt = (index: number): void => {
        const address = addresses[index];
        if (address === undefined) {
          reject(new Error('no address answered'));
          return;
        }
        const socket = connect({ host: address, port, timeout: CONNECT_TIMEOUT_MS });
        const fail = (): void => {
          socket.destroy();
          attempt(index + 1);
        };
        socket.once('error', fail);
        socket.once('timeout', fail);
        socket.once('connect', () => {
          socket.off('error', fail);
          socket.off('timeout', fail);
          socket.setTimeout(0);
          resolve(socket);
        });
      };
      attempt(0);
    });
  }

  // HTTPS and WebSockets: `CONNECT host:port`.
  async function onConnect(message: IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
    track(client);
    const target = splitAuthority(message.url ?? '');
    if (!target) {
      client.destroy();
      return;
    }
    const addresses = await admit({ via: 'tunnel', host: target.host, port: target.port });
    if (!addresses) {
      // Close without an answer: an HTTP error page here could be mistaken for the store's own reply.
      client.destroy();
      return;
    }
    let upstream: Socket;
    try {
      upstream = await dial(addresses, target.port);
    } catch {
      client.destroy();
      return;
    }
    track(upstream);
    if (client.destroyed) {
      upstream.destroy();
      return;
    }
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => client.destroy());
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length > 0) upstream.write(head);
    upstream.pipe(client);
    client.pipe(upstream);
  }

  // Plain HTTP: the browser sends the full address in the request line.
  async function onRequest(message: IncomingMessage, reply: ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(message.url ?? '');
    } catch {
      message.socket.destroy();
      return;
    }
    if (url.protocol !== 'http:') {
      message.socket.destroy();
      return;
    }
    const host = normaliseHost(url.hostname);
    const port = Number(url.port || '80');
    const addresses = await admit({
      via: 'http',
      host,
      port,
      method: message.method ?? 'GET',
      url: url.href,
    });
    if (!addresses) {
      message.socket.destroy();
      return;
    }
    const address = addresses[0] ?? host;

    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(message.headers)) {
      if (value === undefined || name === 'proxy-connection' || name === 'proxy-authorization') continue;
      headers[name] = value;
    }
    headers.host = url.host;

    const upstream = httpRequest(
      {
        host: address,
        port,
        method: message.method,
        path: `${url.pathname}${url.search}`,
        headers,
        // `host` is the address that was checked, so Node never resolves the name again.
        setHost: false,
      },
      (response) => {
        reply.writeHead(response.statusCode ?? 502, response.statusMessage, response.rawHeaders);
        response.pipe(reply);
        response.once('error', () => reply.destroy());
      },
    );
    upstream.once('error', () => message.socket.destroy());
    reply.once('close', () => upstream.destroy());
    message.pipe(upstream);
  }

  const server: Server = createServer((message, reply) => {
    onRequest(message, reply).catch(() => message.socket.destroy());
  });
  server.on('connection', track);
  server.on('connect', (message: IncomingMessage, client: Duplex, head: Buffer) => {
    onConnect(message, client, head).catch(() => client.destroy());
  });
  server.on('clientError', (_error, socket) => socket.destroy());

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  ownPort = (server.address() as AddressInfo).port;
  proxy.port = ownPort;
  proxy.server = `http://127.0.0.1:${ownPort}`;

  function close(): Promise<void> {
    return new Promise((resolve) => {
      server.close(() => resolve());
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections();
    });
  }

  return proxy;
}

/**
 * Launch options that send everything the browser does through the proxy. Loopback is included
 * (a browser normally skips its proxy for it), WebRTC may not open its own UDP routes, and the
 * browser may not resolve names itself, so nothing reaches the network except through the proxy.
 */
export function egressLaunchOptions(proxy: EgressProxy): Pick<LaunchOptions, 'proxy' | 'args'> {
  return {
    proxy: { server: proxy.server, bypass: '<-loopback>' },
    args: [
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-quic',
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
    ],
  };
}

const BOUND = new WeakMap<BrowserContext, EgressProxy>();

/** Tell the harness which proxy a browser context was launched behind. The runner calls this once per run. */
export function bindEgress(context: BrowserContext, proxy: EgressProxy): void {
  BOUND.set(context, proxy);
}

export function egressFor(context: BrowserContext): EgressProxy | null {
  return BOUND.get(context) ?? null;
}
