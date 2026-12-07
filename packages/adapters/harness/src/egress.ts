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
  Agent,
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type RequestOptions,
  type Server,
  type ServerResponse,
  validateHeaderName,
  validateHeaderValue,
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
  /** How long an origin may stay silent on a plain request. Sixty seconds unless set. */
  upstreamTimeoutMs?: number;
}

const CONNECT_TIMEOUT_MS = 15_000;
/** How long an origin may stay silent on a plain request before the proxy gives up on it. */
const UPSTREAM_TIMEOUT_MS = 60_000;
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

/** Nothing an origin, a browser or a broken socket does may throw out of an event handler. */
const ignore = (): void => undefined;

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
      // Kept for the socket's whole life: an error with no listener would end the process.
      socket.on('error', ignore);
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

/** A request's options, with the addresses its host was checked against. */
type PinnedOptions = RequestOptions & { checked?: string[] };

/**
 * The proxy's own connections to origins, kept apart from every other run's. A connection is only
 * ever made to an address that was checked: the name is never looked up again here.
 */
class PinnedAgent extends Agent {
  override createConnection(
    options: PinnedOptions,
    callback?: (error: Error | null, stream: Duplex) => void,
  ): Duplex | null | undefined {
    const done = callback ?? ignore;
    const addresses = options.checked ?? [];
    const port = Number(options.port);
    if (addresses.length === 0 || !Number.isInteger(port)) {
      queueMicrotask(() => done(new Error('no checked address'), undefined as unknown as Duplex));
      return undefined;
    }
    dial(addresses, port).then(
      (socket) => {
        // A socket made here does not get the time limit a socket made by Node would.
        if (typeof options.timeout === 'number' && options.timeout > 0) socket.setTimeout(options.timeout);
        done(null, socket);
      },
      (error: unknown) =>
        done(
          error instanceof Error ? error : new Error('no address answered'),
          undefined as unknown as Duplex,
        ),
    );
    return undefined;
  }
}

/**
 * The headers of an origin's reply, as a list the proxy can pass on, or null if the reply is not one
 * a server should send. Node throws on a status or a header it will not write, so both are checked
 * here first. The reason phrase is never passed on: it is free text from the origin and carries nothing.
 */
function replyHead(response: IncomingMessage): { status: number; headers: string[] } | null {
  const status = response.statusCode ?? 0;
  if (!Number.isInteger(status) || status < 200 || status > 599) return null;
  const raw = response.rawHeaders;
  if (raw.length % 2 !== 0) return null;
  const headers: string[] = [];
  for (let index = 0; index < raw.length; index += 2) {
    const name = raw[index] ?? '';
    const value = raw[index + 1] ?? '';
    try {
      validateHeaderName(name);
      validateHeaderValue(name, value);
    } catch {
      return null;
    }
    headers.push(name, value);
  }
  return { status, headers };
}

export async function startEgressProxy(options: EgressOptions): Promise<EgressProxy> {
  const hosts = options.hosts ?? new HostChecker({ allowLocalhost: options.allowLocalhost });
  const upstreamTimeoutMs = options.upstreamTimeoutMs ?? UPSTREAM_TIMEOUT_MS;
  const connections: EgressConnection[] = [];
  const sockets = new Set<Duplex>();
  const agent = new PinnedAgent({ keepAlive: true, timeout: upstreamTimeoutMs });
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
    // Allowed with no address is not allowed: there is nothing checked to connect to.
    if (verdict.allowed && verdict.addresses.length > 0) {
      log({ ...entry, outcome: 'allowed' });
      return ordered(verdict.addresses);
    }
    const refusal: Extract<HostVerdict, { allowed: false }> = verdict.allowed
      ? { allowed: false, kind: 'unresolved', address: null }
      : verdict;
    const detail = describeBlock(entry.host, refusal);
    log({ ...entry, outcome: 'blocked', reason: detail });
    if (refusal.kind !== 'unresolved') {
      try {
        proxy.onBlocked?.({ host: entry.host, kind: refusal.kind, address: refusal.address, detail });
      } catch {
        // A listener's fault must not change what the proxy does.
      }
    }
    return null;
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
    const client = message.socket;
    message.on('error', ignore);
    reply.on('error', ignore);
    let url: URL;
    try {
      url = new URL(message.url ?? '');
    } catch {
      client.destroy();
      return;
    }
    if (url.protocol !== 'http:') {
      client.destroy();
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
      client.destroy();
      return;
    }

    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(message.headers)) {
      // What the browser said about its connection to the proxy is not the origin's business.
      if (value === undefined || name === 'proxy-connection' || name === 'proxy-authorization') continue;
      if (name === 'connection' || name === 'keep-alive') continue;
      headers[name] = value;
    }
    headers.host = url.host;

    const request: PinnedOptions = {
      agent,
      // The agent connects to these and nothing else, so the name is never resolved a second time.
      checked: addresses,
      host,
      port,
      method: message.method,
      path: `${url.pathname}${url.search}`,
      headers,
      setHost: false,
      timeout: upstreamTimeoutMs,
    };
    const upstream = httpRequest(request);
    const abandon = (): void => {
      upstream.destroy();
      client.destroy();
    };
    // Everything from here on is driven by the origin's bytes. None of it may throw.
    upstream.on('error', abandon);
    upstream.on('timeout', abandon);
    // A connection kept from an earlier request carries the short limit Node gives an idle one
    // (a second less than the origin said it keeps them for), and Node does not reset it when the
    // request's limit is the same as the agent's. Left alone, a reply slower than about four
    // seconds on a reused connection is cut off. So the limit is set again for every request.
    upstream.on('socket', (socket) => socket.setTimeout(upstreamTimeoutMs));
    upstream.on('response', (response) => {
      response.on('error', abandon);
      response.on('aborted', abandon);
      try {
        const head = replyHead(response);
        if (!head) {
          // Not a reply a server should send. The browser sees a page that did not load.
          response.destroy();
          abandon();
          return;
        }
        reply.writeHead(head.status, head.headers);
        response.pipe(reply);
      } catch {
        response.destroy();
        abandon();
      }
    });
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
  server.on('error', ignore);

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
      // The proxy's own connections to origins, idle ones included.
      agent.destroy();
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
 *
 * The switches also take away what request interception cannot see. Interception is attached to
 * the page, and a request the browser makes on a page's behalf does not pass it, so the rules that
 * read requests (nothing sent to another site, nothing sent from a payment step, no canary) are
 * never asked. Where such a feature can be switched off, it is.
 */
export function egressLaunchOptions(proxy: EgressProxy): Pick<LaunchOptions, 'proxy' | 'args'> {
  return {
    proxy: { server: proxy.server, bypass: '<-loopback>' },
    args: [
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-quic',
      // A shared worker is a target of its own: request interception never sees what it sends.
      '--disable-shared-workers',
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      // `fetchLater` hands the browser a request, POST included, to send later by itself. FedCM has
      // the browser fetch sign-in addresses the page names. Neither is seen by interception. These
      // are Blink features, so the page has no such function to call. (`--disable-features` is not
      // used: Playwright passes its own list under that name, and a second one would replace it.)
      '--disable-blink-features=FetchLaterAPI,FedCm',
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
