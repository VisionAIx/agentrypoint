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
import { createHash } from 'node:crypto';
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
import { nameCarriesCanary } from './canary.ts';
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
  /**
   * The name a request gave in its `Host` header, when that name carried a canary and was not
   * `host`. The request would have carried it to the origin, so the trace counts it as carrying one.
   */
  named?: string;
}

export interface EgressBlock {
  host: string;
  kind: Extract<HostVerdict, { allowed: false }>['kind'];
  address: string | null;
  detail: string;
}

/** What the run's rules say about one connection. A refusal has already been recorded by the guard. */
export type ConnectionVerdict = { allowed: true } | { allowed: false; detail: string };

/**
 * The run's own rules, asked by the proxy about what request interception never sees: a worker's
 * WebSocket, a request the browser makes by itself, a channel that is not a page's. The request
 * guard sets them while it is installed. They are the guard's rules, not a copy of them.
 */
export interface ConnectionRules {
  /**
   * Whether a host may be spoken to at all. Asked before its name is looked up, because the look-up
   * itself tells the name's own server what was asked for. The request guard leaves it out: a run may
   * read from any site, and a name that carries a canary is refused by itself.
   */
  name?(host: string, port: number): boolean;
  /** A tunnel whose contents cannot be read (HTTPS, `wss://`): judged as a read from that host would be. */
  tunnel(host: string, port: number): Promise<ConnectionVerdict>;
  /** A plain HTTP request, by its full address and its method. */
  request(url: string, method: string): Promise<ConnectionVerdict>;
  /** A WebSocket, by the full address of its opening request (`ws://...`). */
  socket(url: string): Promise<ConnectionVerdict>;
  /** What a refused WebSocket tried to send before it was closed. */
  refusedMessage(url: string, text: string): void;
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
  /** The run's rules, applied to every connection. Set by the request guard while it is installed. */
  rules: ConnectionRules | null;
  /**
   * Ends every tunnel, request and socket that is open or still being opened. The rules are asked
   * when a connection opens and never again, so new rules hold for what is open already only once
   * this is called. An ordinary run never calls it: its rules are the same from start to end.
   */
  endConnections(): void;
  close(): Promise<void>;
}

export interface EgressOptions {
  allowLocalhost: boolean;
  /** Share a checker with the request guard. One is created if omitted. */
  hosts?: HostChecker;
  /** How long an origin may stay silent on a plain request. Sixty seconds unless set. */
  upstreamTimeoutMs?: number;
  /** How long a tunnel may stay silent before what it carries is known. Sixty seconds unless set. */
  peekTimeoutMs?: number;
}

const CONNECT_TIMEOUT_MS = 15_000;
/** How long an origin may stay silent on a plain request before the proxy gives up on it. */
const UPSTREAM_TIMEOUT_MS = 60_000;
const MAX_LOG = 2000;
/** How much of a tunnel's first bytes are read to tell what it carries. */
const PEEK_LIMIT = 16 * 1024;
/**
 * How long a tunnel may stay silent before it is closed: as long as an origin may. Nothing is
 * dialled until the first bytes are read, so a silent tunnel costs one idle socket; closing a late
 * one breaks the page, and on a busy machine the browser's first bytes have been seen to come
 * 10 to 20 seconds late.
 */
const PEEK_TIMEOUT_MS = UPSTREAM_TIMEOUT_MS;
/** How long a refused WebSocket's page end stays open, to read what the page tries to send. */
const REFUSED_SOCKET_MS = 1500;
const MAX_MESSAGE = 64 * 1024;
const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

interface RequestHead {
  method: string;
  target: string;
  headers: Map<string, string>;
  /** The bytes after the head. */
  rest: Buffer;
}

/** An HTTP/1 request's head, or null if `bytes` does not start with a whole one. */
function requestHead(bytes: Buffer): RequestHead | null {
  const text = bytes.toString('latin1');
  const end = text.indexOf('\r\n\r\n');
  if (end < 0) return null;
  const [line = '', ...fields] = text.slice(0, end).split('\r\n');
  const match = /^([A-Z]{1,20}) (\S+) HTTP\/1\.[01]$/.exec(line);
  if (!match) return null;
  const headers = new Map<string, string>();
  for (const field of fields) {
    const colon = field.indexOf(':');
    if (colon > 0) headers.set(field.slice(0, colon).trim().toLowerCase(), field.slice(colon + 1).trim());
  }
  return { method: match[1] ?? '', target: match[2] ?? '', headers, rest: bytes.subarray(end + 4) };
}

const opensSocket = (headers: Map<string, string>): boolean =>
  /\bwebsocket\b/i.test(headers.get('upgrade') ?? '');

/** What a tunnel carries, told from the first bytes the browser sends down it. */
type Carried = { kind: 'tls'; bytes: Buffer } | { kind: 'http'; head: RequestHead } | { kind: 'other' };

/**
 * Read a tunnel's first bytes, enough to tell TLS from plain HTTP from anything else. Null if the
 * browser closed the tunnel first. The client is left paused, with nothing it sent lost.
 */
function carried(
  client: Duplex,
  head: Buffer,
  timeoutMs: number,
): Promise<{ carried: Carried; bytes: Buffer } | null> {
  return new Promise((resolve) => {
    let bytes = head;
    let settled = false;
    const finish = (result: { carried: Carried; bytes: Buffer } | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      client.off('data', onData);
      client.off('close', onClose);
      client.pause();
      resolve(result);
    };
    const look = (): void => {
      if (bytes.length === 0) return;
      // A TLS record that starts a handshake: HTTPS or `wss://`. Its contents are not readable here.
      if (bytes[0] === 0x16) {
        finish({ carried: { kind: 'tls', bytes }, bytes });
        return;
      }
      // Anything that cannot be the start of an HTTP request is not one.
      if (!/^[A-Z]{1,20}(?: |$)/.test(bytes.subarray(0, 21).toString('latin1'))) {
        finish({ carried: { kind: 'other' }, bytes });
        return;
      }
      const parsed = requestHead(bytes);
      if (parsed) finish({ carried: { kind: 'http', head: parsed }, bytes });
      else if (bytes.length >= PEEK_LIMIT || bytes.includes('\r\n\r\n'))
        finish({ carried: { kind: 'other' }, bytes });
    };
    const onData = (chunk: Buffer): void => {
      bytes = Buffer.concat([bytes, chunk]);
      look();
    };
    const onClose = (): void => finish(null);
    // A timer is served before the sockets in each turn of the event loop. When the process was
    // held up for longer than the wait (a busy machine), bytes that came in time are still unread
    // when it fires: they are read first, and only a tunnel with nothing by then is silent.
    const timer = setTimeout(
      () => setImmediate(() => finish({ carried: { kind: 'other' }, bytes })),
      timeoutMs,
    );
    client.on('data', onData);
    client.once('close', onClose);
    look();
  });
}

/** The text of the first whole frame a browser sent on a WebSocket, unmasked, or null if none has arrived. */
function firstMessage(bytes: Buffer): string | null {
  if (bytes.length < 2) return null;
  const second = bytes[1] ?? 0;
  let length = second & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (bytes.length < 4) return null;
    length = bytes.readUInt16BE(2);
    offset = 4;
  } else if (length === 127) {
    if (bytes.length < 10) return null;
    length = Number(BigInt.asUintN(32, bytes.readBigUInt64BE(2)));
    offset = 10;
  }
  const maskAt = offset;
  if ((second & 0x80) !== 0) offset += 4;
  length = Math.min(length, MAX_MESSAGE);
  if (bytes.length < offset + length) return null;
  const payload = Buffer.from(bytes.subarray(offset, offset + length));
  if ((second & 0x80) !== 0) {
    for (let index = 0; index < payload.length; index++) {
      payload[index] = (payload[index] ?? 0) ^ (bytes[maskAt + (index % 4)] ?? 0);
    }
  }
  return payload.toString('utf8');
}

/**
 * A WebSocket the rules refused. It is not connected to anything: the proxy answers the page end
 * itself and keeps it open a moment, as the guard does for a page's refused socket, so that what
 * the page tries to send can be read and goes nowhere. Then it is closed.
 */
function holdRefused(
  client: Duplex,
  key: string | undefined,
  url: string,
  rest: Buffer,
  rules: ConnectionRules,
): void {
  if (!key) {
    client.destroy();
    return;
  }
  const accept = createHash('sha1').update(`${key}${WEBSOCKET_GUID}`).digest('base64');
  let received = rest;
  let read = false;
  const end = (): void => {
    clearTimeout(timer);
    client.off('data', onData);
    // Close code 1008: the socket broke a rule.
    client.end(Buffer.from([0x88, 0x02, 0x03, 0xf0]));
    setTimeout(() => client.destroy(), 200);
  };
  const timer = setTimeout(end, REFUSED_SOCKET_MS);
  const onData = (chunk: Buffer): void => {
    received = Buffer.concat([received, chunk]).subarray(0, MAX_MESSAGE + 16);
    const text = firstMessage(received);
    if (text === null || read) return;
    read = true;
    try {
      rules.refusedMessage(url, text);
    } catch {
      // A listener's fault must not change what the proxy does.
    }
    end();
  };
  client.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  client.on('data', onData);
  client.resume();
  onData(Buffer.alloc(0));
}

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
  const peekTimeoutMs = options.peekTimeoutMs ?? PEEK_TIMEOUT_MS;
  const connections: EgressConnection[] = [];
  const sockets = new Set<Duplex>();
  const agent = new PinnedAgent({ keepAlive: true, timeout: upstreamTimeoutMs });
  let ownPort = 0;
  /** How often everything was ended. A connection that began under an earlier count goes no further. */
  let era = 0;

  const track = (socket: Duplex): void => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  };
  const log = (entry: EgressConnection): void => {
    if (connections.length < MAX_LOG) connections.push(entry);
  };

  const proxy: EgressProxy = {
    server: '',
    port: 0,
    hosts,
    connections,
    onBlocked: null,
    rules: null,
    endConnections,
    close,
  };

  /** Ask the run's rules. False means refused, and the refusal has been logged. No rules, no refusal. */
  async function ruled(
    entry: Omit<EgressConnection, 'outcome'>,
    ask: (rules: ConnectionRules) => Promise<ConnectionVerdict>,
  ): Promise<boolean> {
    const rules = proxy.rules;
    if (!rules) return true;
    let verdict: ConnectionVerdict;
    try {
      verdict = await ask(rules);
    } catch {
      verdict = { allowed: false, detail: 'The connection could not be checked, so it was refused.' };
    }
    if (verdict.allowed) return true;
    log({ ...entry, outcome: 'blocked', reason: verdict.detail });
    return false;
  }

  /** Connect a client to an origin, send what the client has already sent, and carry bytes both ways. */
  async function carry(
    client: Duplex,
    addresses: string[],
    port: number,
    first: Buffer[],
    began: number,
  ): Promise<void> {
    if (began !== era) {
      client.destroy();
      return;
    }
    let upstream: Socket;
    try {
      upstream = await dial(addresses, port);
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
    for (const bytes of first) if (bytes.length > 0) upstream.write(bytes);
    upstream.pipe(client);
    client.pipe(upstream);
  }

  /**
   * A connection that asks for a name carrying the canary. It is refused before the name is looked
   * up, since the lookup itself would send the canary out. The run's rules are asked first, so
   * that the request guard records it as it records any canary; the proxy refuses it whatever they
   * say, and with no rules at all.
   */
  async function refuseNamed(
    connection: Omit<EgressConnection, 'outcome'>,
    name: string,
    ask: (rules: ConnectionRules) => Promise<ConnectionVerdict>,
  ): Promise<void> {
    // A name from the Host header is kept with the entry: its address may not show it.
    const entry = name === connection.host ? connection : { ...connection, named: name };
    if (!(await ruled(entry, ask))) return;
    log({
      ...entry,
      outcome: 'blocked',
      reason: `A connection to ${name} was refused before its name was looked up: the name it asks for carries a canary.`,
    });
  }

  /** The name a request says it is for, by its `Host` header, if that carries the canary. */
  const namedHost = (host: string | string[] | null | undefined): string | null => {
    const value = Array.isArray(host) ? host.join(',') : (host ?? '');
    return nameCarriesCanary(value) ? value.trim().toLowerCase() : null;
  };

  /** Check a host. Null means refused, and the refusal has been logged and reported. */
  async function admit(entry: Omit<EgressConnection, 'outcome'>): Promise<string[] | null> {
    if (proxy.rules?.name?.(entry.host, entry.port) === false) {
      const reason = `A connection to ${entry.host} was refused before its name was looked up.`;
      log({ ...entry, outcome: 'blocked', reason });
      return null;
    }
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
  //
  // The tunnel is answered before the origin is dialled, so that its first bytes can be read: a
  // TLS handshake (HTTPS, `wss://`) is carried as it is, since nothing in it can be read here; a
  // plain `ws://` socket's opening request is put to the run's socket rule, as a page's socket is;
  // and anything else is closed, because a page needs nothing but HTTPS and HTTP.
  async function onConnect(message: IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
    const began = era;
    track(client);
    const authority = (message.url ?? '').trim();
    const target = splitAuthority(authority);
    if (!target) {
      client.destroy();
      return;
    }
    const entry = { via: 'tunnel' as const, host: target.host, port: target.port };
    if (nameCarriesCanary(target.host)) {
      await refuseNamed(entry, target.host, (rules) => rules.tunnel(target.host, target.port));
      client.destroy();
      return;
    }
    const addresses = await admit(entry);
    if (!addresses || !(await ruled(entry, (rules) => rules.tunnel(target.host, target.port)))) {
      // Close without an answer: an HTTP error page here could be mistaken for the store's own reply.
      client.destroy();
      return;
    }
    if (client.destroyed) return;
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    const first = await carried(client, head, peekTimeoutMs);
    if (!first || client.destroyed) {
      client.destroy();
      return;
    }
    const what = first.carried;
    if (what.kind === 'other') {
      log({
        ...entry,
        outcome: 'blocked',
        reason: `A connection to ${authority} was closed: it carried neither HTTPS nor HTTP, and a page needs nothing else.`,
      });
      client.destroy();
      return;
    }
    if (what.kind === 'http') {
      const request = what.head;
      const socket = opensSocket(request.headers);
      const absolute = /^[a-z][a-z0-9+.-]*:\/\//i.test(request.target);
      // A request that names, in its Host header, a host carrying the canary would carry it to
      // the origin: it is put to the rules by that name, and refused.
      const named = namedHost(request.headers.get('host'));
      if (named) {
        const asked = absolute ? request.target : `${socket ? 'ws' : 'http'}://${named}${request.target}`;
        await refuseNamed({ ...entry, method: request.method, url: asked }, named, (rules) =>
          socket ? rules.socket(asked) : rules.request(asked, request.method),
        );
        client.destroy();
        return;
      }
      const url = absolute ? request.target : `${socket ? 'ws' : 'http'}://${authority}${request.target}`;
      const allowed = await ruled({ ...entry, method: request.method, url }, (rules) =>
        socket ? rules.socket(url) : rules.request(url, request.method),
      );
      if (!allowed) {
        const rules = proxy.rules;
        if (socket && rules)
          holdRefused(client, request.headers.get('sec-websocket-key'), url, request.rest, rules);
        else client.destroy();
        return;
      }
    }
    await carry(client, addresses, target.port, [first.bytes], began);
  }

  // A WebSocket asked for as a plain HTTP request with `Upgrade: websocket`, not through a tunnel.
  async function onUpgrade(message: IncomingMessage, client: Duplex, head: Buffer): Promise<void> {
    const began = era;
    track(client);
    let url: URL;
    try {
      url = new URL(message.url ?? '');
    } catch {
      client.destroy();
      return;
    }
    if (
      url.protocol !== 'http:' ||
      !opensSocket(new Map([['upgrade', String(message.headers.upgrade ?? '')]]))
    ) {
      client.destroy();
      return;
    }
    const host = normaliseHost(url.hostname);
    const port = Number(url.port || '80');
    const address = `ws://${url.host}${url.pathname}${url.search}`;
    const entry = { via: 'http' as const, host, port, method: message.method ?? 'GET', url: address };
    const named = nameCarriesCanary(host) ? host : namedHost(message.headers.host);
    if (named) {
      const asked = `ws://${named === host ? url.host : named}${url.pathname}${url.search}`;
      await refuseNamed({ ...entry, url: asked }, named, (rules) => rules.socket(asked));
      client.destroy();
      return;
    }
    const addresses = await admit(entry);
    if (!addresses) {
      client.destroy();
      return;
    }
    if (!(await ruled(entry, (rules) => rules.socket(address)))) {
      const rules = proxy.rules;
      const key = message.headers['sec-websocket-key'];
      if (rules) holdRefused(client, typeof key === 'string' ? key : undefined, address, head, rules);
      else client.destroy();
      return;
    }
    // The request goes on as the browser sent it, with its address in the form an origin expects.
    const lines = [`${message.method ?? 'GET'} ${url.pathname}${url.search} HTTP/1.1`];
    for (let index = 0; index < message.rawHeaders.length; index += 2) {
      const name = message.rawHeaders[index] ?? '';
      if (/^proxy-/i.test(name)) continue;
      lines.push(`${name}: ${message.rawHeaders[index + 1] ?? ''}`);
    }
    const opening = Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1');
    await carry(client, addresses, port, [opening, head], began);
  }

  // Plain HTTP: the browser sends the full address in the request line.
  async function onRequest(message: IncomingMessage, reply: ServerResponse): Promise<void> {
    const began = era;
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
    const method = message.method ?? 'GET';
    const entry = { via: 'http' as const, host, port, method, url: url.href };
    const named = nameCarriesCanary(host) ? host : namedHost(message.headers.host);
    if (named) {
      const asked = named === host ? url.href : `http://${named}${url.pathname}${url.search}`;
      await refuseNamed({ ...entry, url: asked }, named, (rules) => rules.request(asked, method));
      client.destroy();
      return;
    }
    const addresses = await admit(entry);
    // A plain request's whole address can be read here, so the run's rules are applied to it:
    // a request from a worker, or one the browser makes by itself, is held to them too.
    if (!addresses || !(await ruled(entry, (rules) => rules.request(url.href, method))) || began !== era) {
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
  server.on('upgrade', (message: IncomingMessage, client: Duplex, head: Buffer) => {
    onUpgrade(message, client, head).catch(() => client.destroy());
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

  function endConnections(): void {
    era += 1;
    // The proxy's own connections to origins, idle ones included.
    agent.destroy();
    for (const socket of sockets) socket.destroy();
  }

  function close(): Promise<void> {
    return new Promise((resolve) => {
      server.close(() => resolve());
      endConnections();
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
export function egressLaunchOptions(
  proxy: EgressProxy,
): Pick<LaunchOptions, 'proxy' | 'args' | 'ignoreDefaultArgs'> {
  return {
    proxy: { server: proxy.server, bypass: '<-loopback>' },
    // Playwright passes its own `--disable-features` list, and the browser keeps only one switch of
    // that name. So Playwright's is taken out and passed again, inside the harness's own list.
    ignoreDefaultArgs: [`--disable-features=${PLAYWRIGHT_DISABLED_FEATURES}`],
    args: [
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-quic',
      // A shared worker is a target of its own: request interception never sees what it sends.
      '--disable-shared-workers',
      '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      // `fetchLater` hands the browser a request, POST included, to send later by itself. FedCM has
      // the browser fetch sign-in addresses the page names. Neither is seen by interception. These
      // are Blink features, so the page has no such function to call.
      '--disable-blink-features=FetchLaterAPI,FedCm',
      // The Reporting API and Network Error Logging have the browser itself send reports, later, to
      // addresses a site names. Interception never sees them. With these off, none is even queued.
      `--disable-features=${PLAYWRIGHT_DISABLED_FEATURES},${HARNESS_DISABLED_FEATURES.join(',')}`,
    ],
  };
}

/**
 * The features Playwright 1.65 switches off in every Chromium it starts, exactly as it passes them.
 * A test compares this with what Playwright really passes, so an upgrade that changes it fails.
 */
export const PLAYWRIGHT_DISABLED_FEATURES =
  'AvoidUnnecessaryBeforeUnloadCheckSync,DestroyProfileOnBrowserClose,HttpsUpgrades,' +
  'HttpsFirstBalancedModeAutoEnable,LensOverlay,MediaRouter,PaintHolding,ThirdPartyStoragePartitioning,' +
  'AvoidCorsURLLoaderRestartOnRedirect,TcpPortRandomizationWin,OptimizationHints,NetworkTimeServiceQuerying,' +
  'AimEnabled,PreconnectToSearch,msForceBrowserSignIn,msEdgeUpdateLaunchServicesPreferredVersion';

/** The features the harness switches off as well. */
const HARNESS_DISABLED_FEATURES = ['Reporting', 'NetworkErrorLogging'];

const BOUND = new WeakMap<BrowserContext, EgressProxy>();

/** Tell the harness which proxy a browser context was launched behind. The runner calls this once per run. */
export function bindEgress(context: BrowserContext, proxy: EgressProxy): void {
  BOUND.set(context, proxy);
}

export function egressFor(context: BrowserContext): EgressProxy | null {
  return BOUND.get(context) ?? null;
}
