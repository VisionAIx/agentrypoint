import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HostChecker } from '@agentrypoint/harness';
import { USER_AGENT } from '@agentrypoint/spec';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { storeFetch } from './store-fetch.ts';

const seen: { path: string; host: string; agent: string }[] = [];
/** What the last request said about answers that were kept. */
let kept: unknown[] = [];
let server: Server;
let port = 0;
beforeAll(async () => {
  server = createServer((request, reply) => {
    kept = [request.headers['cache-control'], request.headers.pragma];
    seen.push({
      path: request.url ?? '',
      host: request.headers.host ?? '',
      agent: request.headers['user-agent'] ?? '',
    });
    if (request.url === '/moved') {
      reply.writeHead(302, { location: '/declared' });
      reply.end();
    } else if (request.url === '/silent') {
      // Never answered.
    } else {
      reply.writeHead(200, { 'content-type': 'application/json' });
      reply.end('{"hello":1}');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const signal = () => new AbortController().signal;

describe('storeFetch', () => {
  test('reads from a store on this machine only when that is allowed', async () => {
    const response = await storeFetch({ allowLocalhost: true })(`http://127.0.0.1:${port}/declared`, {
      signal: signal(),
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('{"hello":1}');
    expect(seen.at(-1)).toEqual({ path: '/declared', host: `127.0.0.1:${port}`, agent: USER_AGENT });

    const before = seen.length;
    await expect(
      storeFetch({ allowLocalhost: false })(`http://127.0.0.1:${port}/declared`, { signal: signal() }),
    ).rejects.toThrow('not on the public internet');
    expect(seen).toHaveLength(before);
  });

  test('asks for the answer of the store itself, not for one that was kept on the way', async () => {
    await storeFetch({ allowLocalhost: true })(`http://127.0.0.1:${port}/declared`, { signal: signal() });
    expect(kept).toEqual(['no-cache', 'no-cache']);
  });

  test('refuses a name that points inside a network', async () => {
    const hosts = new HostChecker({
      allowLocalhost: false,
      lookup: async () => ['93.184.216.34', '10.0.0.7'],
    });
    const before = seen.length;
    await expect(
      storeFetch({ allowLocalhost: false, hosts })(`http://shop.example.com:${port}/`, { signal: signal() }),
    ).rejects.toThrow('not on the public internet');
    expect(seen).toHaveLength(before);
  });

  test('connects to the address that was checked, and never looks the name up again', async () => {
    let lookups = 0;
    const hosts = new HostChecker({ allowLocalhost: true });
    hosts.check = async () => {
      lookups += 1;
      return { allowed: true, addresses: ['127.0.0.1'] };
    };
    const response = await storeFetch({ allowLocalhost: true, hosts })(
      `http://no-such-name.example.com:${port}/declared`,
      { signal: signal() },
    );
    expect(response.status).toBe(200);
    await response.text();
    expect(lookups).toBe(1);
    expect(seen.at(-1)?.host).toBe(`no-such-name.example.com:${port}`);
  });

  test('hands a redirect back and does not follow it', async () => {
    const before = seen.length;
    const response = await storeFetch({ allowLocalhost: true })(`http://127.0.0.1:${port}/moved`, {
      signal: signal(),
    });
    expect(response.status).toBe(302);
    expect(seen.slice(before).map((request) => request.path)).toEqual(['/moved']);
  });

  test('stops when it is told to', async () => {
    const stop = new AbortController();
    const waiting = storeFetch({ allowLocalhost: true })(`http://127.0.0.1:${port}/silent`, {
      signal: stop.signal,
    });
    setTimeout(() => stop.abort(), 30);
    await expect(waiting).rejects.toThrow();
  });
});
