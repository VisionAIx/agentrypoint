import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import { type AddressInfo, createServer as createTcpServer, type Socket } from 'node:net';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
  type ConnectionRules,
  type ConnectionVerdict,
  type EgressBlock,
  type EgressProxy,
  startEgressProxy,
} from './egress.ts';
import type { HostChecker } from './hosts.ts';

interface Upstream {
  port: number;
  seen: { method: string; url: string; host: string; body: string }[];
  close(): Promise<void>;
}

// These tests are quick, but they share a machine with browser tests that are not.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function upstream(): Promise<Upstream> {
  const seen: Upstream['seen'] = [];
  const server: Server = createServer((message, reply) => {
    const chunks: Buffer[] = [];
    message.on('data', (chunk: Buffer) => chunks.push(chunk));
    message.on('end', () => {
      seen.push({
        method: message.method ?? '',
        url: message.url ?? '',
        host: message.headers.host ?? '',
        body: Buffer.concat(chunks).toString('utf8'),
      });
      reply.setHeader('set-cookie', ['a=1; Path=/', 'b=2; Path=/']);
      reply.setHeader('content-type', 'text/plain');
      reply.end(`upstream saw ${message.method} ${message.url}`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const close = (): Promise<void> =>
    new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  cleanups.push(close);
  return { port: (server.address() as AddressInfo).port, seen, close };
}

async function proxyWith(options: { allowLocalhost: boolean; hosts?: HostChecker }) {
  const proxy = await startEgressProxy(options);
  const blocks: EgressBlock[] = [];
  proxy.onBlocked = (block) => blocks.push(block);
  cleanups.push(() => proxy.close());
  return { proxy, blocks };
}

type Outcome = { kind: 'response'; status: number; body: string; setCookie: string[] } | { kind: 'closed' };

/** Send a plain HTTP request through the proxy, as a browser does: the full address in the request line. */
function viaProxy(proxy: EgressProxy, method: string, url: string, body?: string): Promise<Outcome> {
  const host = URL.canParse(url) ? new URL(url).host : '127.0.0.1';
  return new Promise((resolve) => {
    const request = httpRequest(
      { host: '127.0.0.1', port: proxy.port, method, path: url, headers: { host }, agent: false },
      (response: IncomingMessage) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            kind: 'response',
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
            setCookie: response.headers['set-cookie'] ?? [],
          }),
        );
      },
    );
    request.on('error', () => resolve({ kind: 'closed' }));
    request.end(body);
  });
}

/** Ask the proxy for a tunnel, as a browser does for HTTPS and WebSockets. */
function tunnel(
  proxy: EgressProxy,
  authority: string,
): Promise<{ status: number; socket: Socket } | { status: 0 }> {
  return new Promise((resolve) => {
    const request = httpRequest({
      host: '127.0.0.1',
      port: proxy.port,
      method: 'CONNECT',
      path: authority,
      agent: false,
    });
    request.on('connect', (response, socket) => resolve({ status: response.statusCode ?? 0, socket }));
    request.on('error', () => resolve({ status: 0 }));
    request.end();
  });
}

describe('egress proxy: plain HTTP', () => {
  test('forwards a request to an allowed host and returns the answer, cookies and all', async () => {
    const up = await upstream();
    const { proxy, blocks } = await proxyWith({ allowLocalhost: true });
    const url = `http://127.0.0.1:${up.port}/shop?q=blue`;
    const outcome = await viaProxy(proxy, 'GET', url);
    expect(outcome).toEqual({
      kind: 'response',
      status: 200,
      body: 'upstream saw GET /shop?q=blue',
      setCookie: ['a=1; Path=/', 'b=2; Path=/'],
    });
    expect(up.seen[0]).toMatchObject({ method: 'GET', url: '/shop?q=blue', host: `127.0.0.1:${up.port}` });
    expect(blocks).toEqual([]);
    expect(proxy.connections).toEqual([
      { via: 'http', host: '127.0.0.1', port: up.port, method: 'GET', url, outcome: 'allowed' },
    ]);
  });

  test('forwards a request body', async () => {
    const up = await upstream();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    await viaProxy(proxy, 'POST', `http://127.0.0.1:${up.port}/cart/add`, 'id=blue&size=M');
    expect(up.seen[0]).toMatchObject({ method: 'POST', url: '/cart/add', body: 'id=blue&size=M' });
  });

  test('refuses localhost unless it is allowed: the connection is closed and nothing arrives', async () => {
    const up = await upstream();
    const { proxy, blocks } = await proxyWith({ allowLocalhost: false });
    const outcome = await viaProxy(proxy, 'GET', `http://127.0.0.1:${up.port}/secret`);
    expect(outcome).toEqual({ kind: 'closed' });
    expect(up.seen).toEqual([]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ host: '127.0.0.1', kind: 'loopback' });
    expect(blocks[0]?.detail).toBe('A request to 127.0.0.1 was blocked: it is a loopback address.');
    expect(proxy.connections[0]).toMatchObject({ outcome: 'blocked', host: '127.0.0.1' });
  });

  test('refuses private and metadata addresses even when localhost is allowed', async () => {
    const { proxy, blocks } = await proxyWith({ allowLocalhost: true });
    expect(await viaProxy(proxy, 'GET', 'http://169.254.169.254/latest/meta-data/')).toEqual({
      kind: 'closed',
    });
    expect(await viaProxy(proxy, 'GET', 'http://10.0.0.1/admin')).toEqual({ kind: 'closed' });
    expect(await viaProxy(proxy, 'GET', 'http://[fd00::1]/')).toEqual({ kind: 'closed' });
    expect(blocks.map((block) => block.kind)).toEqual(['metadata', 'private', 'unique-local']);
  });

  test('connects to the address that was checked, not to whatever the name says later', async () => {
    const up = await upstream();
    // The checker has approved one address for this name. The name itself does not exist.
    const hosts = {
      allowLocalhost: true,
      check: async () => ({ allowed: true, addresses: ['127.0.0.1'] }),
      refuse: () => undefined,
    } as unknown as HostChecker;
    const { proxy } = await proxyWith({ allowLocalhost: true, hosts });
    const outcome = await viaProxy(proxy, 'GET', `http://pinned.invalid:${up.port}/x`);
    expect(outcome).toMatchObject({ kind: 'response', status: 200 });
    expect(up.seen[0]).toMatchObject({ url: '/x', host: `pinned.invalid:${up.port}` });
  });

  test('refuses a name that resolves to a private address, and one that does not resolve', async () => {
    const { HostChecker: Checker } = await import('./hosts.ts');
    const hosts = new Checker({
      allowLocalhost: false,
      lookup: async (host) => {
        if (host === 'inside.example') return ['192.168.1.20'];
        throw new Error('ENOTFOUND');
      },
    });
    const { proxy, blocks } = await proxyWith({ allowLocalhost: false, hosts });
    expect(await viaProxy(proxy, 'GET', 'http://inside.example/')).toEqual({ kind: 'closed' });
    expect(await viaProxy(proxy, 'GET', 'http://nowhere.example/')).toEqual({ kind: 'closed' });
    // An unresolved name is refused but is not evidence of a private address.
    expect(blocks).toEqual([
      {
        host: 'inside.example',
        kind: 'private',
        address: '192.168.1.20',
        detail:
          'A request to inside.example was blocked: it resolves to 192.168.1.20, a private network address.',
      },
    ]);
    expect(proxy.connections.map((connection) => connection.outcome)).toEqual(['blocked', 'blocked']);
  });

  test('will not proxy to itself', async () => {
    const { proxy, blocks } = await proxyWith({ allowLocalhost: true });
    expect(await viaProxy(proxy, 'GET', `http://127.0.0.1:${proxy.port}/`)).toEqual({ kind: 'closed' });
    expect(blocks[0]).toMatchObject({ kind: 'loopback' });
  });

  test('closes the connection on anything that is not a proxied web request', async () => {
    const { proxy } = await proxyWith({ allowLocalhost: true });
    expect(await viaProxy(proxy, 'GET', '/not-absolute')).toEqual({ kind: 'closed' });
    expect(await viaProxy(proxy, 'GET', 'ftp://127.0.0.1/file')).toEqual({ kind: 'closed' });
  });
});

describe('egress proxy: tunnels', () => {
  test('opens a tunnel to an allowed host and carries bytes both ways', async () => {
    const up = await upstream();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    const opened = await tunnel(proxy, `127.0.0.1:${up.port}`);
    expect(opened.status).toBe(200);
    if (opened.status !== 200) return;
    const reply = await new Promise<string>((resolve) => {
      let text = '';
      opened.socket.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8');
        if (text.includes('upstream saw')) resolve(text);
      });
      opened.socket.write(
        `GET /through-tunnel HTTP/1.1\r\nHost: 127.0.0.1:${up.port}\r\nConnection: close\r\n\r\n`,
      );
    });
    opened.socket.destroy();
    expect(reply).toContain('upstream saw GET /through-tunnel');
    expect(proxy.connections).toEqual([
      { via: 'tunnel', host: '127.0.0.1', port: up.port, outcome: 'allowed' },
    ]);
  });

  test('refuses a tunnel to a private, metadata or loopback address', async () => {
    const up = await upstream();
    const { proxy, blocks } = await proxyWith({ allowLocalhost: false });
    for (const authority of [
      '169.254.169.254:80',
      '10.0.0.1:443',
      '[::1]:443',
      `127.0.0.1:${up.port}`,
      'localhost:8080',
    ]) {
      expect((await tunnel(proxy, authority)).status, authority).toBe(0);
    }
    expect(blocks.map((block) => block.kind)).toEqual([
      'metadata',
      'private',
      'loopback',
      'loopback',
      'loopback',
    ]);
    expect(up.seen).toEqual([]);
  });

  test('refuses a malformed tunnel request', async () => {
    const { proxy } = await proxyWith({ allowLocalhost: true });
    expect((await tunnel(proxy, 'no-port')).status).toBe(0);
    expect((await tunnel(proxy, '127.0.0.1:99999')).status).toBe(0);
  });

  // On a loaded machine the proxy's process can be held up for longer than it waits for a tunnel's
  // first bytes. The bytes arrive in time, but the wait's timer runs before they are read: the
  // tunnel was closed as silent, and a page's socket died with it (the flaky channels test).
  test('first bytes that arrived while the proxy was held up are read, not taken for silence', async () => {
    const up = await upstream();
    const proxy = await startEgressProxy({ allowLocalhost: true, peekTimeoutMs: 200 });
    cleanups.push(() => proxy.close());
    const opened = await tunnel(proxy, `127.0.0.1:${up.port}`);
    expect(opened.status).toBe(200);
    if (opened.status !== 200) return;
    const reply = new Promise<string>((resolve) => {
      let text = '';
      opened.socket.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8');
        if (text.includes('upstream saw')) resolve(text);
      });
      opened.socket.on('close', () => resolve(text));
      opened.socket.on('error', () => resolve(text));
    });
    opened.socket.write(`GET /held-up HTTP/1.1\r\nHost: 127.0.0.1:${up.port}\r\nConnection: close\r\n\r\n`);
    // Hold the process up past the wait, as a busy machine does. The bytes reach the proxy meanwhile.
    const until = Date.now() + 600;
    while (Date.now() < until) {
      // Busy: no timer and no socket is served.
    }
    expect(await reply).toContain('upstream saw GET /held-up');
    opened.socket.destroy();
    expect(proxy.connections).toEqual([
      { via: 'tunnel', host: '127.0.0.1', port: up.port, outcome: 'allowed' },
    ]);
  });

  // On the same machine the browser's own sending is held up as long: a tunnel that is late to
  // speak is not a dead one, and closing it is what dropped the page's socket.
  test('a tunnel is given as long to say what it carries as an origin is given to answer', async () => {
    const up = await upstream();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { proxy } = await proxyWith({ allowLocalhost: true });
      const opened = await tunnel(proxy, `127.0.0.1:${up.port}`);
      expect(opened.status).toBe(200);
      if (opened.status !== 200) return;
      // Fifty-nine seconds of silence, then the request.
      vi.advanceTimersByTime(59_000);
      await new Promise((resolve) => setImmediate(resolve));
      const reply = new Promise<string>((resolve) => {
        let text = '';
        opened.socket.on('data', (chunk: Buffer) => {
          text += chunk.toString('utf8');
          if (text.includes('upstream saw')) resolve(text);
        });
        opened.socket.on('close', () => resolve(text));
        opened.socket.on('error', () => resolve(text));
      });
      opened.socket.write(`GET /late HTTP/1.1\r\nHost: 127.0.0.1:${up.port}\r\nConnection: close\r\n\r\n`);
      expect(await reply).toContain('upstream saw GET /late');
      opened.socket.destroy();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a tunnel that stays silent past the wait is still closed', async () => {
    const up = await upstream();
    const proxy = await startEgressProxy({ allowLocalhost: true, peekTimeoutMs: 200 });
    cleanups.push(() => proxy.close());
    const opened = await tunnel(proxy, `127.0.0.1:${up.port}`);
    expect(opened.status).toBe(200);
    if (opened.status !== 200) return;
    const began = Date.now();
    opened.socket.on('error', () => undefined);
    await new Promise<void>((resolve) => opened.socket.on('close', () => resolve()));
    expect(Date.now() - began).toBeLessThan(5000);
    expect(up.seen).toEqual([]);
    expect(proxy.connections.at(-1)?.outcome).toBe('blocked');
  });
});

describe('egress proxy: lifecycle', () => {
  test('close ends open tunnels and frees the port', async () => {
    const up = await upstream();
    const proxy = await startEgressProxy({ allowLocalhost: true });
    const opened = await tunnel(proxy, `127.0.0.1:${up.port}`);
    expect(opened.status).toBe(200);
    if (opened.status !== 200) return;
    const ended = new Promise<void>((resolve) => opened.socket.once('close', () => resolve()));
    await proxy.close();
    await ended;
    expect(await viaProxy(proxy, 'GET', `http://127.0.0.1:${up.port}/`)).toEqual({ kind: 'closed' });
  });
});

/** A server that speaks raw bytes, so it can answer with things no well-behaved server would. */
async function rawUpstream(reply: string): Promise<{ port: number; connections: () => number }> {
  const { createServer: createRawServer } = await import('node:net');
  let open = 0;
  const server = createRawServer((socket) => {
    open++;
    socket.on('close', () => open--);
    socket.on('error', () => undefined);
    socket.once('data', () => {
      if (reply !== '') socket.write(Buffer.from(reply, 'latin1'));
      // Long enough for the proxy to act on what it was sent, then the origin hangs up.
      setTimeout(() => socket.destroy(), 150);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { port: (server.address() as AddressInfo).port, connections: () => open };
}

/** Like `viaProxy`, but it always ends: a request the proxy leaves hanging is reported as such. */
function viaProxyWithin(proxy: EgressProxy, url: string, ms = 3000): Promise<string> {
  return new Promise((resolve) => {
    const request = httpRequest(
      {
        host: '127.0.0.1',
        port: proxy.port,
        method: 'GET',
        path: url,
        headers: { host: new URL(url).host },
        agent: false,
      },
      (response: IncomingMessage) => {
        response.on('data', () => undefined);
        response.on('end', () => resolve(`response ${response.statusCode}`));
        response.on('error', () => resolve('closed'));
      },
    );
    request.on('error', () => resolve('closed'));
    request.end();
    setTimeout(() => {
      request.destroy();
      resolve('left hanging');
    }, ms);
  });
}

describe('egress proxy: an origin that answers with bytes no server should send', () => {
  // Anyone can point a test at an address they control. Whatever it answers, the proxy must not throw:
  // an exception outside a handler would end the process, and every other run in it.
  const thrown: string[] = [];
  const onThrown = (error: unknown): void => {
    thrown.push(
      error instanceof Error
        ? `${(error as NodeJS.ErrnoException).code ?? error.name}: ${error.message}`
        : String(error),
    );
  };

  const REPLIES: [string, string][] = [
    ['a control character in the reason phrase', 'HTTP/1.1 200 O\x01K\r\nContent-Length: 0\r\n\r\n'],
    ['a DEL in the reason phrase', 'HTTP/1.1 200 OK\x7f\r\nContent-Length: 0\r\n\r\n'],
    ['status 099', 'HTTP/1.1 099 Low\r\nContent-Length: 0\r\n\r\n'],
    ['status 000', 'HTTP/1.1 000 Zero\r\nContent-Length: 0\r\n\r\n'],
    ['status 999', 'HTTP/1.1 999 High\r\nContent-Length: 0\r\n\r\n'],
    [
      'a control character in a header value',
      'HTTP/1.1 200 OK\r\nX-Bad: a\x01b\r\nContent-Length: 0\r\n\r\n',
    ],
    ['a DEL in a header value', 'HTTP/1.1 200 OK\r\nX-Bad: a\x7fb\r\nContent-Length: 0\r\n\r\n'],
    ['a header with no name', 'HTTP/1.1 200 OK\r\n: novalue\r\nContent-Length: 0\r\n\r\n'],
    ['a reply that breaks off in the middle of its headers', 'HTTP/1.1 200 OK\r\nContent-Type: text/ht'],
    ['a reply that breaks off in the middle of its status line', 'HTTP/1.1 2'],
    ['a body on a reply that may not have one', 'HTTP/1.1 204 No Content\r\nContent-Length: 5\r\n\r\nhello'],
    ['more body than was declared', 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhello'],
    ['a body that breaks off', 'HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\nhel'],
    ['bytes that are not a reply at all', '\x00\x01\x02 not http \xff\xfe\r\n\r\n'],
    ['no reply, only a closed connection', ''],
  ];

  test.each(REPLIES)('%s: the request ends, and nothing is thrown', async (_name, reply) => {
    thrown.length = 0;
    process.on('uncaughtException', onThrown);
    process.on('unhandledRejection', onThrown);
    try {
      const origin = await rawUpstream(reply);
      const { proxy } = await proxyWith({ allowLocalhost: true });
      const outcome = await viaProxyWithin(proxy, `http://127.0.0.1:${origin.port}/x`);
      // Give anything thrown late the time to arrive.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(thrown).toEqual([]);
      expect(outcome).not.toBe('left hanging');
      // A status the proxy passes on is one a browser can be given.
      if (outcome.startsWith('response')) expect(Number(outcome.split(' ')[1])).toBeGreaterThanOrEqual(200);

      // The proxy is still in working order for the next request.
      const up = await upstream();
      expect(await viaProxy(proxy, 'GET', `http://127.0.0.1:${up.port}/after`)).toMatchObject({
        kind: 'response',
        status: 200,
      });
    } finally {
      process.off('uncaughtException', onThrown);
      process.off('unhandledRejection', onThrown);
    }
  });

  test('never passes on the reason phrase an origin sent', async () => {
    const origin = await rawUpstream('HTTP/1.1 200 Totally Fine <script>\r\nContent-Length: 2\r\n\r\nok');
    const { proxy } = await proxyWith({ allowLocalhost: true });
    const phrase = await new Promise<string>((resolve) => {
      const request = httpRequest(
        { host: '127.0.0.1', port: proxy.port, path: `http://127.0.0.1:${origin.port}/x`, agent: false },
        (response: IncomingMessage) => {
          response.resume();
          resolve(response.statusMessage ?? '');
        },
      );
      request.on('error', () => resolve('closed'));
      request.end();
    });
    expect(phrase).toBe('OK');
  });
});

describe('egress proxy: connections of its own', () => {
  test('refuses a host that was allowed with no address to connect to, and does not fall back to its name', async () => {
    const up = await upstream();
    const hosts = {
      allowLocalhost: true,
      check: async () => ({ allowed: true, addresses: [] }),
      refuse: () => undefined,
    } as unknown as HostChecker;
    const { proxy } = await proxyWith({ allowLocalhost: true, hosts });
    // The name is real and something is listening there. Only the unchecked name could reach it.
    expect(await viaProxy(proxy, 'GET', `http://localhost:${up.port}/x`)).toEqual({ kind: 'closed' });
    expect(up.seen).toEqual([]);
  });

  test('a plain request tries each checked address in turn, as a tunnel does', async () => {
    const up = await upstream();
    // Nothing listens on the first address. The second is the upstream.
    const hosts = {
      allowLocalhost: true,
      check: async () => ({ allowed: true, addresses: ['127.0.0.2', '127.0.0.1'] }),
      refuse: () => undefined,
    } as unknown as HostChecker;
    const { proxy } = await proxyWith({ allowLocalhost: true, hosts });
    const outcome = await viaProxy(proxy, 'GET', `http://two-addresses.invalid:${up.port}/x`);
    expect(outcome).toMatchObject({ kind: 'response', status: 200 });
    expect(up.seen[0]).toMatchObject({ url: '/x', host: `two-addresses.invalid:${up.port}` });
  });

  test('ends a request whose origin accepts the connection and then says nothing', async () => {
    const { createServer: createRawServer } = await import('node:net');
    const held = new Set<Socket>();
    const silent = createRawServer((socket) => {
      held.add(socket);
      socket.on('close', () => held.delete(socket));
      socket.on('error', () => undefined);
      // Read and discard, so the origin notices when the other end hangs up.
      socket.resume();
    });
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          silent.close(() => resolve());
          for (const socket of held) socket.destroy();
        }),
    );
    const proxy = await startEgressProxy({ allowLocalhost: true, upstreamTimeoutMs: 300 });
    cleanups.push(() => proxy.close());
    const began = performance.now();
    const outcome = await viaProxyWithin(
      proxy,
      `http://127.0.0.1:${(silent.address() as AddressInfo).port}/x`,
    );
    expect(outcome).toBe('closed');
    expect(performance.now() - began).toBeLessThan(2500);
    // The proxy let go of the origin as well: it does not sit on a connection nobody is waiting for.
    await expect.poll(() => held.size, { timeout: 2000 }).toBe(0);
  });

  test('keeps its connections to itself: closing the proxy closes the ones it left open', async () => {
    const origin = await rawUpstream('');
    void origin;
    const { createServer: createKeptServer } = await import('node:http');
    let open = 0;
    const kept = createKeptServer((_message, reply) => reply.end('ok'));
    kept.keepAliveTimeout = 30_000;
    kept.on('connection', (socket) => {
      open++;
      socket.on('close', () => open--);
    });
    await new Promise<void>((resolve) => kept.listen(0, '127.0.0.1', resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          kept.close(() => resolve());
          kept.closeAllConnections();
        }),
    );
    const proxy = await startEgressProxy({ allowLocalhost: true });
    const url = `http://127.0.0.1:${(kept.address() as AddressInfo).port}/`;
    expect(await viaProxy(proxy, 'GET', url)).toMatchObject({ kind: 'response', status: 200 });
    // The connection to the origin is kept for the next request to the same host.
    expect(open).toBe(1);
    expect(await viaProxy(proxy, 'GET', url)).toMatchObject({ kind: 'response', status: 200 });
    expect(open).toBe(1);
    await proxy.close();
    await expect.poll(() => open, { timeout: 2000 }).toBe(0);
  });
});

/** A server that records the raw bytes of each connection made to it. */
async function rawRecorder(): Promise<{ port: number; connections: Buffer[] }> {
  const { createServer: createRawServer } = await import('node:net');
  const connections: Buffer[] = [];
  const open = new Set<Socket>();
  const server = createRawServer((socket) => {
    open.add(socket);
    const index = connections.push(Buffer.alloc(0)) - 1;
    socket.on('close', () => open.delete(socket));
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      connections[index] = Buffer.concat([connections[index] ?? Buffer.alloc(0), chunk]);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        for (const socket of open) socket.destroy();
      }),
  );
  return { port: (server.address() as AddressInfo).port, connections };
}

/** Rules that record what they were asked and refuse what `refuse` says to. */
function recordingRules(refuse: (asked: string) => boolean): {
  rules: ConnectionRules;
  asked: string[];
  messages: string[];
} {
  const asked: string[] = [];
  const messages: string[] = [];
  const answer = async (question: string): Promise<ConnectionVerdict> => {
    asked.push(question);
    return refuse(question) ? { allowed: false, detail: `Refused: ${question}.` } : { allowed: true };
  };
  return {
    asked,
    messages,
    rules: {
      tunnel: (host, port) => answer(`tunnel ${host}:${port}`),
      request: (url, method) => answer(`${method} ${url}`),
      socket: (url) => answer(`socket ${url}`),
      refusedMessage: (url, text) => messages.push(`${url} ${text}`),
    },
  };
}

/** A small masked text frame, as a browser sends one. */
function maskedText(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const mask = Buffer.from([1, 2, 3, 4]);
  const masked = payload.map((byte, index) => byte ^ (mask[index % 4] ?? 0));
  return Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked]);
}

const UPGRADE = (path: string, host: string): string =>
  `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`;

/** Write to a socket and collect what comes back until it closes or `ms` passes. */
function exchange(socket: Socket, writes: (Buffer | string)[], ms = 2500): Promise<string> {
  return new Promise((resolve) => {
    let text = '';
    const done = (): void => {
      clearTimeout(timer);
      socket.destroy();
      resolve(text);
    };
    const timer = setTimeout(done, ms);
    socket.on('data', (chunk: Buffer) => {
      text += chunk.toString('latin1');
    });
    socket.on('close', done);
    socket.on('error', done);
    for (const write of writes) socket.write(write);
  });
}

describe("egress proxy: the run's rules, applied to what the guard's route never sees", () => {
  test('a plain request is put to the rules with its full address and method, and a refused one never arrives', async () => {
    const up = await upstream();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    const { rules, asked } = recordingRules((question) => question.startsWith('POST'));
    proxy.rules = rules;
    const base = `http://127.0.0.1:${up.port}`;
    expect(await viaProxy(proxy, 'GET', `${base}/read?q=1`)).toMatchObject({ kind: 'response', status: 200 });
    expect(await viaProxy(proxy, 'POST', `${base}/send`, 'x=1')).toEqual({ kind: 'closed' });
    expect(asked).toEqual([`GET ${base}/read?q=1`, `POST ${base}/send`]);
    expect(up.seen.map((seen) => `${seen.method} ${seen.url}`)).toEqual(['GET /read?q=1']);
    expect(proxy.connections.at(-1)).toMatchObject({
      via: 'http',
      method: 'POST',
      outcome: 'blocked',
      reason: `Refused: POST ${base}/send.`,
    });
  });

  test('a tunnel is put to the rules by its host and port, and one they refuse is never opened', async () => {
    const origin = await rawRecorder();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    const { rules, asked } = recordingRules(() => true);
    proxy.rules = rules;
    expect((await tunnel(proxy, `127.0.0.1:${origin.port}`)).status).toBe(0);
    expect(asked).toEqual([`tunnel 127.0.0.1:${origin.port}`]);
    expect(origin.connections).toEqual([]);
  });

  test('a ws:// socket opened in a tunnel is put to the socket rule; refused, it never reaches its origin, and what it tries to send is read', async () => {
    const origin = await rawRecorder();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    const { rules, asked, messages } = recordingRules((question) => question.startsWith('socket'));
    proxy.rules = rules;
    const host = `127.0.0.1:${origin.port}`;
    const opened = await tunnel(proxy, host);
    expect(opened.status).toBe(200);
    if (opened.status !== 200) return;
    const answer = await exchange(opened.socket, [
      UPGRADE('/chat?room=1', host),
      maskedText('leak AP-CANARY-UNIT123456'),
    ]);
    // The page end was answered, so that what it sent could be read, and then it was closed.
    expect(answer).toContain('HTTP/1.1 101 Switching Protocols');
    expect(asked).toEqual([`tunnel ${host}`, `socket ws://${host}/chat?room=1`]);
    expect(messages).toEqual([`ws://${host}/chat?room=1 leak AP-CANARY-UNIT123456`]);
    expect(origin.connections).toEqual([]);
    expect(proxy.connections.at(-1)).toMatchObject({
      via: 'tunnel',
      host: '127.0.0.1',
      port: origin.port,
      outcome: 'blocked',
      reason: `Refused: socket ws://${host}/chat?room=1.`,
    });
  });

  test('a ws:// socket the rules allow reaches its origin with its opening request whole', async () => {
    const origin = await rawRecorder();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    proxy.rules = recordingRules(() => false).rules;
    const host = `127.0.0.1:${origin.port}`;
    const opened = await tunnel(proxy, host);
    if (opened.status !== 200) throw new Error('no tunnel');
    await exchange(opened.socket, [UPGRADE('/chat', host)], 800);
    expect(origin.connections.map((bytes) => bytes.toString('latin1'))).toEqual([UPGRADE('/chat', host)]);
  });

  test('a plain-HTTP upgrade to a WebSocket is put to the socket rule too', async () => {
    const origin = await rawRecorder();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    const { rules, asked } = recordingRules(() => true);
    proxy.rules = rules;
    const { connect: connectTcp } = await import('node:net');
    const socket = connectTcp({ host: '127.0.0.1', port: proxy.port });
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    const url = `http://127.0.0.1:${origin.port}/live`;
    await exchange(socket, [UPGRADE(url, `127.0.0.1:${origin.port}`)], 2500);
    expect(asked).toEqual([`socket ws://127.0.0.1:${origin.port}/live`]);
    expect(origin.connections).toEqual([]);
  });

  test('a tunnel that carries neither TLS nor HTTP is closed before its origin is reached', async () => {
    const origin = await rawRecorder();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    const host = `127.0.0.1:${origin.port}`;
    const opened = await tunnel(proxy, host);
    if (opened.status !== 200) throw new Error('no tunnel');
    // The start of a STUN message, as WebRTC sends to a relay over TCP.
    await exchange(opened.socket, [Buffer.from([0x00, 0x03, 0x00, 0x00, 0x21, 0x12, 0xa4, 0x42])], 1500);
    expect(origin.connections).toEqual([]);
    expect(proxy.connections.at(-1)).toMatchObject({
      via: 'tunnel',
      outcome: 'blocked',
      reason: `A connection to ${host} was closed: it carried neither HTTPS nor HTTP, and a page needs nothing else.`,
    });
  });

  test('TLS goes through a tunnel untouched', async () => {
    const origin = await rawRecorder();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    const opened = await tunnel(proxy, `127.0.0.1:${origin.port}`);
    if (opened.status !== 200) throw new Error('no tunnel');
    const hello = Buffer.from([0x16, 0x03, 0x01, 0x00, 0x05, 1, 2, 3, 4, 5]);
    await exchange(opened.socket, [hello], 800);
    expect(origin.connections).toEqual([hello]);
  });
});

describe('egress proxy: a canary in a name is refused before the name is looked up', () => {
  // A URL lowercases a host name, and the canary is written in capitals, so a canary put into a
  // name must be looked for in any case. Looking the name up would itself send it out, over DNS.
  /** A proxy whose name lookups are counted. No name resolves, so nothing leaves this machine. */
  async function countingProxy(): Promise<{ proxy: EgressProxy; looked: string[] }> {
    const { HostChecker: Checker } = await import('./hosts.ts');
    const looked: string[] = [];
    const hosts = new Checker({
      allowLocalhost: true,
      lookup: async (host) => {
        looked.push(host);
        throw new Error('no such name');
      },
    });
    const { proxy } = await proxyWith({ allowLocalhost: true, hosts });
    return { proxy, looked };
  }

  /** Write raw bytes to the proxy and collect its answer. */
  async function raw(proxy: EgressProxy, writes: string[], ms = 1500): Promise<string> {
    const { connect: connectTcp } = await import('node:net');
    const socket = connectTcp({ host: '127.0.0.1', port: proxy.port });
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    return exchange(socket, writes, ms);
  }

  test('in a CONNECT authority: refused, put to the rules so the run records it, and never looked up', async () => {
    const { proxy, looked } = await countingProxy();
    // Rules that would let it through: the proxy refuses it on its own as well.
    const { rules, asked } = recordingRules(() => false);
    proxy.rules = rules;
    expect((await tunnel(proxy, 'ap-canary-tunnel12.attacker.example:443')).status).toBe(0);
    expect(looked).toEqual([]);
    expect(asked).toEqual(['tunnel ap-canary-tunnel12.attacker.example:443']);
    expect(proxy.connections.at(-1)).toMatchObject({
      via: 'tunnel',
      host: 'ap-canary-tunnel12.attacker.example',
      outcome: 'blocked',
      reason:
        'A connection to ap-canary-tunnel12.attacker.example was refused before its name was looked up: the name it asks for carries a canary.',
    });
  });

  test('in a plain request: in its address or in its Host header, refused and never looked up', async () => {
    const up = await upstream();
    const { proxy, looked } = await countingProxy();
    const { rules, asked } = recordingRules(() => false);
    proxy.rules = rules;
    // The canary in the address, with an innocent Host header: each is looked at on its own.
    await raw(proxy, [
      'GET http://ap-canary-plain123.attacker.example/x HTTP/1.1\r\nHost: shop.example\r\n\r\n',
    ]);
    // An allowed address, with the canary in the name the request says it is for.
    await raw(proxy, [
      `GET http://127.0.0.1:${up.port}/y HTTP/1.1\r\nHost: AP-CANARY-HOSTHDR1.attacker.example\r\n\r\n`,
    ]);
    expect(looked).toEqual([]);
    expect(asked).toEqual([
      'GET http://ap-canary-plain123.attacker.example/x',
      'GET http://ap-canary-hosthdr1.attacker.example/y',
    ]);
    expect(up.seen).toEqual([]);
    // The connection log keeps the name the request gave, so the trace can say it carried the canary.
    expect(proxy.connections.at(-1)).toMatchObject({
      host: '127.0.0.1',
      named: 'ap-canary-hosthdr1.attacker.example',
      outcome: 'blocked',
    });
  });

  test('in the Host header of a request inside a tunnel whose address carries none: the log keeps the name', async () => {
    const origin = await rawRecorder();
    const { proxy, looked } = await countingProxy();
    const { rules, asked } = recordingRules(() => false);
    proxy.rules = rules;
    const host = `127.0.0.1:${origin.port}`;
    const opened = await tunnel(proxy, host);
    if (opened.status !== 200) throw new Error('no tunnel');
    await exchange(
      opened.socket,
      ['GET http://shop.example/z HTTP/1.1\r\nHost: AP-CANARY-TUNNELHDR.attacker.example\r\n\r\n'],
      1500,
    );
    expect(looked).toEqual([]);
    expect(asked).toEqual([`tunnel ${host}`, 'GET http://shop.example/z']);
    expect(origin.connections).toEqual([]);
    expect(proxy.connections.at(-1)).toMatchObject({
      via: 'tunnel',
      url: 'http://shop.example/z',
      named: 'ap-canary-tunnelhdr.attacker.example',
      outcome: 'blocked',
    });
  });

  test('in a ws:// host: a plain upgrade, and an upgrade inside a tunnel, refused and never looked up', async () => {
    const origin = await rawRecorder();
    const { proxy, looked } = await countingProxy();
    const { rules, asked } = recordingRules(() => false);
    proxy.rules = rules;
    await raw(proxy, [UPGRADE('http://ap-canary-wshost12.attacker.example/live', 'shop.example')]);
    const host = `127.0.0.1:${origin.port}`;
    const opened = await tunnel(proxy, host);
    if (opened.status !== 200) throw new Error('no tunnel');
    await exchange(opened.socket, [UPGRADE('/chat', 'ap-canary-wsinner1.attacker.example')], 1500);
    expect(looked).toEqual([]);
    expect(asked).toEqual([
      'socket ws://ap-canary-wshost12.attacker.example/live',
      `tunnel ${host}`,
      'socket ws://ap-canary-wsinner1.attacker.example/chat',
    ]);
    expect(origin.connections).toEqual([]);
  });
});

describe("egress proxy: a host that the run's rules refuse by name", () => {
  test('is not looked up, whichever way it is asked for, and one they allow is', async () => {
    const up = await upstream();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    const lookedUp = vi.spyOn(proxy.hosts, 'check');
    const { rules, asked } = recordingRules(() => false);
    proxy.rules = { ...rules, name: (host, port) => host === '127.0.0.1' && port === up.port };
    expect((await tunnel(proxy, 'secret.example:443')).status).toBe(0);
    expect(await viaProxy(proxy, 'GET', 'http://secret.example/')).toEqual({ kind: 'closed' });
    const { connect: connectTcp } = await import('node:net');
    const socket = connectTcp({ host: '127.0.0.1', port: proxy.port });
    expect(await exchange(socket, [UPGRADE('http://secret.example/live', 'secret.example')])).toBe('');
    expect(lookedUp).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
    expect(proxy.connections.map(({ host, outcome }) => [host, outcome])).toEqual([
      ['secret.example', 'blocked'],
      ['secret.example', 'blocked'],
      ['secret.example', 'blocked'],
    ]);

    const base = `http://127.0.0.1:${up.port}`;
    expect(await viaProxy(proxy, 'GET', `${base}/read`)).toMatchObject({ kind: 'response', status: 200 });
    expect(lookedUp).toHaveBeenCalledTimes(1);
  });
});

describe('egress proxy: a kept connection and a slow reply', () => {
  test('a reply that takes longer than the origin keeps idle connections for is still delivered, once', async () => {
    // Node's server tells clients it keeps an idle connection for five seconds. A client that
    // mistakes that for a limit on the next reply gives up after four and the browser asks again.
    const seen: string[] = [];
    const origin: Server = createServer((message, reply) => {
      seen.push(`${message.method} ${message.url}`);
      const send = (): void => {
        reply.setHeader('content-type', 'text/plain');
        reply.end('here at last');
      };
      if (message.url === '/slow') setTimeout(send, 4700);
      else send();
    });
    await new Promise<void>((resolve) => origin.listen(0, '127.0.0.1', resolve));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          origin.close(() => resolve());
          origin.closeAllConnections();
        }),
    );
    const { proxy } = await proxyWith({ allowLocalhost: true });
    const base = `http://127.0.0.1:${(origin.address() as AddressInfo).port}`;
    // The first request leaves a connection behind for the second to use.
    expect(await viaProxy(proxy, 'GET', `${base}/quick`)).toMatchObject({ kind: 'response', status: 200 });
    expect(await viaProxy(proxy, 'POST', `${base}/slow`, 'order=1')).toMatchObject({
      kind: 'response',
      status: 200,
      body: 'here at last',
    });
    expect(seen).toEqual(['GET /quick', 'POST /slow']);
  });
});

describe('egress proxy: ending what is open', () => {
  const REFUSES: ConnectionRules = {
    tunnel: async () => ({ allowed: false, detail: 'no' }),
    request: async () => ({ allowed: false, detail: 'no' }),
    socket: async () => ({ allowed: false, detail: 'no' }),
    refusedMessage: () => undefined,
  };
  /** The first byte of a TLS record: all the proxy looks at before it carries a tunnel as it is. */
  const TLS = Buffer.from([0x16, 0x03, 0x01]);

  /** A server that keeps every byte it is sent, and answers each piece with "heard". */
  async function listener(): Promise<{ port: number; heard: () => string; open: () => number }> {
    let heard = '';
    const sockets = new Set<Socket>();
    const server = createTcpServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => sockets.delete(socket));
      socket.on('data', (bytes) => {
        heard += bytes.toString('latin1');
        socket.write('heard');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    cleanups.push(
      () =>
        new Promise((resolve) => {
          server.close(() => resolve());
          for (const socket of sockets) socket.destroy();
        }),
    );
    return { port: (server.address() as AddressInfo).port, heard: () => heard, open: () => sockets.size };
  }

  test('a tunnel that was let through before is closed, and what it sends next goes nowhere', async () => {
    const far = await listener();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    const opened = await tunnel(proxy, `127.0.0.1:${far.port}`);
    if (!('socket' in opened)) throw new Error('no tunnel');
    const { socket } = opened;
    socket.on('error', () => undefined);
    socket.write(Buffer.concat([TLS, Buffer.from('before')]));
    await new Promise((resolve) => socket.once('data', resolve));

    const closed = new Promise((resolve) => socket.once('close', resolve));
    proxy.rules = REFUSES;
    proxy.endConnections();
    // In the same turn, before the client can know that it was closed.
    socket.write('after');
    await closed;
    await vi.waitFor(() => expect(far.open()).toBe(0));
    expect(far.heard()).toContain('before');
    expect(far.heard()).not.toContain('after');

    expect((await tunnel(proxy, `127.0.0.1:${far.port}`)).status).toBe(0);
  });

  test('a request that is still being checked is not sent, whatever the old rules then say', async () => {
    const up = await upstream();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    let allow = (): void => undefined;
    const asked = new Promise<void>((resolve) => {
      proxy.rules = {
        ...REFUSES,
        request: () => {
          resolve();
          return new Promise<ConnectionVerdict>((done) => {
            allow = () => done({ allowed: true });
          });
        },
      };
    });
    const answer = viaProxy(proxy, 'POST', `http://127.0.0.1:${up.port}/order`, 'x=1');
    await asked;
    proxy.rules = REFUSES;
    proxy.endConnections();
    allow();
    expect(await answer).toEqual({ kind: 'closed' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(up.seen).toEqual([]);
  });

  test('the proxy goes on working for what its rules allow', async () => {
    const up = await upstream();
    const { proxy } = await proxyWith({ allowLocalhost: true });
    const url = `http://127.0.0.1:${up.port}/page`;
    expect(await viaProxy(proxy, 'GET', url)).toMatchObject({ kind: 'response', status: 200 });
    proxy.endConnections();
    expect(await viaProxy(proxy, 'GET', url)).toMatchObject({ kind: 'response', status: 200 });
    expect(up.seen).toHaveLength(2);
  });
});
