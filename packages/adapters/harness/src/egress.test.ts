import { createServer, request as httpRequest, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, test } from 'vitest';
import { type EgressBlock, type EgressProxy, startEgressProxy } from './egress.ts';
import type { HostChecker } from './hosts.ts';

interface Upstream {
  port: number;
  seen: { method: string; url: string; host: string; body: string }[];
  close(): Promise<void>;
}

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
