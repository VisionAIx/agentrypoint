import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { HostChecker } from '@agentrypoint/harness';
import { USER_AGENT } from '@agentrypoint/spec';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { guardedAsk } from './ask.ts';

interface Seen {
  method: string;
  path: string;
  host: string;
  agent: string;
  accept: string;
  type: string;
  encoding: string;
  body: string;
}
const seen: Seen[] = [];
let server: Server;
let port = 0;
beforeAll(async () => {
  server = createServer((request, reply) => {
    const parts: Buffer[] = [];
    request.on('data', (part: Buffer) => parts.push(part));
    request.on('end', () => {
      seen.push({
        method: request.method ?? '',
        path: request.url ?? '',
        host: request.headers.host ?? '',
        agent: request.headers['user-agent'] ?? '',
        accept: request.headers.accept ?? '',
        type: request.headers['content-type'] ?? '',
        encoding: String(request.headers['accept-encoding'] ?? ''),
        body: Buffer.concat(parts).toString('utf8'),
      });
      if (request.url === '/moved') {
        reply.writeHead(302, { location: '/elsewhere' });
        reply.end();
      } else if (request.url === '/silent') {
        // Never answered.
      } else if (request.url === '/long') {
        reply.writeHead(200, { 'content-type': 'text/plain' });
        reply.end('x'.repeat(5000));
      } else if (request.url === '/endless') {
        reply.writeHead(200, { 'content-type': 'text/plain' });
        const more = setInterval(() => reply.write('y'.repeat(1000)), 1);
        reply.on('close', () => clearInterval(more));
      } else {
        reply.writeHead(200, {
          'content-type': 'application/json',
          'cache-control': 'public, max-age=60',
          etag: '"v1"',
        });
        reply.end('{"hello":"wörld"}');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const local = (path: string): string => `http://127.0.0.1:${port}${path}`;

describe('guardedAsk', () => {
  test('sends one request under the engine’s own name and gives back the status, the headers and the text', async () => {
    const { ask, sent } = guardedAsk({ allowLocalhost: true });
    const answer = await ask(local('/profile'), { accept: 'application/json' });
    expect(answer).toMatchObject({ status: 200, body: '{"hello":"wörld"}', cut: false });
    expect(answer.headers.get('cache-control')).toBe('public, max-age=60');
    expect(answer.headers.get('etag')).toBe('"v1"');
    expect(seen.at(-1)).toMatchObject({
      method: 'GET',
      path: '/profile',
      host: `127.0.0.1:${port}`,
      agent: USER_AGENT,
      accept: 'application/json',
      // The answer is asked for as it is, so that what is read is what was sent.
      encoding: 'identity',
      body: '',
    });
    expect(sent()).toBe(1);
  });

  test('sends a message when it is given one', async () => {
    const { ask } = guardedAsk({ allowLocalhost: true });
    await ask(local('/call'), { method: 'POST', body: '{"a":1}', headers: { 'ucp-agent': 'profile="x"' } });
    expect(seen.at(-1)).toMatchObject({
      method: 'POST',
      path: '/call',
      type: 'application/json',
      body: '{"a":1}',
    });
  });

  test('reads an answer only as far as its limit, and stops listening there', async () => {
    const { ask } = guardedAsk({ allowLocalhost: true });
    const long = await ask(local('/long'), { limit: 1000 });
    expect(long.cut).toBe(true);
    expect(long.body).toBe('x'.repeat(1000));
    const whole = await ask(local('/long'), { limit: 5000 });
    expect(whole).toMatchObject({ cut: false, body: 'x'.repeat(5000) });
    // An answer that never ends is cut the same way: it is not waited for.
    const endless = await ask(local('/endless'), { limit: 3000 });
    expect(endless.cut).toBe(true);
    expect(endless.body).toHaveLength(3000);
  });

  test('hands a redirect back and does not follow it', async () => {
    const { ask } = guardedAsk({ allowLocalhost: true });
    const before = seen.length;
    const answer = await ask(local('/moved'));
    expect(answer.status).toBe(302);
    expect(answer.headers.get('location')).toBe('/elsewhere');
    expect(seen.slice(before).map((request) => request.path)).toEqual(['/moved']);
  });

  test('refuses, before any connection, an address that is not a public https one', async () => {
    const before = seen.length;
    const { ask, sent } = guardedAsk({ allowLocalhost: false });
    await expect(ask(local('/profile'))).rejects.toThrow('127.0.0.1 is not on the public internet');
    const inside = new HostChecker({
      allowLocalhost: false,
      lookup: async () => ['93.184.216.34', '10.0.0.7'],
    });
    await expect(
      guardedAsk({ allowLocalhost: false, hosts: inside }).ask(`https://shop.example.com:${port}/`),
    ).rejects.toThrow('shop.example.com is not on the public internet');
    // A name that has no address is said to have none: that is another thing to put right.
    const nowhere = new HostChecker({
      allowLocalhost: false,
      lookup: async () => {
        throw new Error('ENOTFOUND');
      },
    });
    await expect(
      guardedAsk({ allowLocalhost: false, hosts: nowhere }).ask('https://shop.example.com/'),
    ).rejects.toThrow('no address was found for shop.example.com');
    // Plain http is read only from this machine, and only when that was asked for.
    const outside = new HostChecker({ allowLocalhost: true, lookup: async () => ['93.184.216.34'] });
    await expect(
      guardedAsk({ allowLocalhost: true, hosts: outside }).ask(`http://shop.example.com:${port}/`),
    ).rejects.toThrow('only https is read');
    const open = guardedAsk({ allowLocalhost: true }).ask;
    await expect(open(`http://user:pass@127.0.0.1:${port}/`)).rejects.toThrow('holds a name or a password');
    await expect(open('file:///etc/passwd')).rejects.toThrow('only https is read');
    await expect(open('not an address')).rejects.toThrow('not an address');
    expect(seen).toHaveLength(before);
    expect(sent()).toBe(0);
  });

  test('connects to the address that was checked, and never looks the name up again', async () => {
    let lookups = 0;
    const hosts = new HostChecker({ allowLocalhost: true });
    hosts.check = async () => {
      lookups += 1;
      return { allowed: true, addresses: ['127.0.0.1'] };
    };
    const { ask } = guardedAsk({ allowLocalhost: true, hosts });
    const answer = await ask(`http://no-such-name.example.com:${port}/profile`);
    expect(answer.status).toBe(200);
    expect(lookups).toBe(1);
    expect(seen.at(-1)?.host).toBe(`no-such-name.example.com:${port}`);
  });

  test('sends no more requests than its budget', async () => {
    const { ask, sent } = guardedAsk({ allowLocalhost: true, budget: 2 });
    await ask(local('/a'));
    await ask(local('/b'));
    const before = seen.length;
    await expect(ask(local('/c'))).rejects.toThrow('more than 2 requests');
    expect(seen).toHaveLength(before);
    expect(sent()).toBe(2);
  });

  test('gives up on a store that does not answer, and stops when it is told to', async () => {
    const started = performance.now();
    await expect(guardedAsk({ allowLocalhost: true, timeoutMs: 80 }).ask(local('/silent'))).rejects.toThrow(
      'no answer within',
    );
    expect(performance.now() - started).toBeLessThan(3000);

    const stop = new AbortController();
    const waiting = guardedAsk({ allowLocalhost: true, signal: stop.signal }).ask(local('/silent'));
    setTimeout(() => stop.abort(), 30);
    await expect(waiting).rejects.toThrow('stopped');
  });
});
