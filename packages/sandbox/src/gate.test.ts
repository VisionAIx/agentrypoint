/**
 * The gate by itself, on a shop served over HTTPS: what the proxy cannot read there, and what the
 * browser does for a page out of sight of request interception.
 */
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createServer, type Server } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import {
  bindEgress,
  type EgressProxy,
  egressLaunchOptions,
  HostChecker,
  startEgressProxy,
} from '@agentrypoint/harness';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { PageGate } from './gate.ts';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const HOST = 'www.shop.example';

/** A certificate that signs itself, made for this run of the tests, so that no key is kept in a file. */
function certificate(): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const der = (tag: number, ...parts: Buffer[]): Buffer => {
    const body = Buffer.concat(parts);
    const { length } = body;
    const size = length < 128 ? [length] : length < 256 ? [0x81, length] : [0x82, length >> 8, length & 255];
    return Buffer.concat([Buffer.from([tag, ...size]), body]);
  };
  const algorithm = der(0x30, Buffer.from('06082a8648ce3d040302', 'hex'));
  const name = der(
    0x30,
    der(0x31, der(0x30, Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from(HOST)))),
  );
  const facts = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([1])),
    algorithm,
    name,
    der(0x30, der(0x17, Buffer.from('250101000000Z')), der(0x17, Buffer.from('491231235959Z'))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
  );
  const signature = der(0x03, Buffer.from([0]), sign('sha256', facts, privateKey));
  const text = der(0x30, facts, algorithm, signature).toString('base64');
  return {
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    cert: `-----BEGIN CERTIFICATE-----\n${text}\n-----END CERTIFICATE-----\n`,
  };
}

const seen: string[] = [];
/** The sockets that were opened, and how many bytes came over each after the opening request. */
const sockets: { bytes: number }[] = [];
/** The hosts whose names were looked up. */
const lookedUp: string[] = [];
let server: Server;
let origin = '';
let proxy: EgressProxy;
let browser: Browser;

const prefetching = (path: string): string =>
  JSON.stringify({ prefetch: [{ source: 'list', urls: [path], eagerness: 'immediate' }] });
/** Put the rules in the page, as its own script would. */
const speculate = (page: Page, rules: string): Promise<void> =>
  page.evaluate((text) => {
    const script = document.createElement('script');
    script.type = 'speculationrules';
    script.textContent = text;
    document.head.append(script);
  }, rules);
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  server = createServer(certificate(), (request, reply) => {
    const path = request.url ?? '';
    seen.push(`${request.method} ${path}`);
    if (path === '/worker.js') {
      reply.setHeader('content-type', 'text/javascript');
      reply.end(`const socket = new WebSocket('wss://' + location.host + '/socket');
socket.onopen = () => postMessage('open');
onmessage = (event) => socket.send(event.data);`);
    } else if (path === '/rules.json') {
      reply.setHeader('content-type', 'application/speculationrules+json');
      reply.end(prefetching('/from-header'));
    } else {
      reply.setHeader('content-type', 'text/html');
      if (path === '/next') reply.setHeader('speculation-rules', '"/rules.json"');
      const markup = `<script type="speculationrules">${prefetching('/from-markup')}</script>`;
      reply.end(`<!doctype html><title>Shop</title><h1>Shop</h1>${path === '/next' ? markup : ''}`);
    }
  });
  server.on('upgrade', (request, socket: Socket) => {
    const one = { bytes: 0 };
    sockets.push(one);
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      one.bytes += chunk.length;
    });
    const accept = createHash('sha1')
      .update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `https://${HOST}:${(server.address() as AddressInfo).port}`;
  const hosts = new HostChecker({ allowLocalhost: true });
  hosts.check = async (host) => {
    lookedUp.push(host);
    return { allowed: true, addresses: ['127.0.0.1'] };
  };
  proxy = await startEgressProxy({ allowLocalhost: true, hosts });
  browser = await chromium.launch(egressLaunchOptions(proxy));
});
afterAll(async () => {
  await browser?.close();
  await proxy?.close();
  server?.closeAllConnections();
  server?.close();
});
beforeEach(() => {
  proxy.rules = null;
  seen.length = 0;
  sockets.length = 0;
  lookedUp.length = 0;
});

async function open(): Promise<{ page: Page; gate: PageGate }> {
  const context = await browser.newContext({ serviceWorkers: 'block', ignoreHTTPSErrors: true });
  bindEgress(context, proxy);
  const page = await context.newPage();
  await page.goto(`${origin}/`);
  return { page, gate: new PageGate(page, origin) };
}

/** Start a worker in the page that opens a socket to the shop, and wait until it is open. */
const socketInWorker = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        const worker = new Worker('/worker.js');
        worker.onmessage = () => resolve();
        Object.assign(globalThis, { say: (text: string) => worker.postMessage(text) });
      }),
  );
const say = (page: Page, text: string): Promise<void> =>
  page.evaluate((words) => (globalThis as unknown as { say(text: string): void }).say(words), text);

test('a socket that a worker opened before the hold carries nothing after it', async () => {
  const { page, gate } = await open();
  await socketInWorker(page);
  await say(page, 'before');
  await vi.waitFor(() => expect(sockets[0]?.bytes).toBeGreaterThan(0));
  await gate.install();
  const carried = sockets[0]?.bytes;
  await say(page, '4242424242424242');
  await pause(500);
  expect(sockets.map((socket) => socket.bytes)).toEqual([carried]);
});

test('nor does one that was opened while the gate was open, once it is shut again', async () => {
  const { page, gate } = await open();
  await gate.install();
  gate.open([]);
  await socketInWorker(page);
  await say(page, 'while open');
  await vi.waitFor(() => expect(sockets[0]?.bytes).toBeGreaterThan(0));
  gate.shut();
  const carried = sockets[0]?.bytes;
  await say(page, 'after');
  await pause(500);
  expect(sockets.map((socket) => socket.bytes)).toEqual([carried]);
});

test('without the gate, this browser does load ahead: the tests below would see it', async () => {
  const { page } = await open();
  await speculate(page, prefetching('/ahead'));
  await vi.waitFor(() => expect(seen).toContain('GET /ahead'), { timeout: 5000 });
  await page.goto(`${origin}/next`);
  await vi.waitFor(
    () => expect(seen).toEqual(expect.arrayContaining(['GET /from-markup', 'GET /from-header'])),
    {
      timeout: 5000,
    },
  );
});

test('nothing is loaded ahead of a visit, with the gate shut or open', async () => {
  const { page, gate } = await open();
  await gate.install();
  seen.length = 0;
  await speculate(page, prefetching('/ahead-shut?4242424242424242'));
  await pause(700);
  expect(seen).toEqual([]);

  gate.open([]);
  await speculate(page, prefetching('/ahead-open'));
  await speculate(page, JSON.stringify({ prerender: [{ source: 'list', urls: ['/ahead-prerender'] }] }));
  await pause(700);
  expect(seen).toEqual([]);

  await page.goto(`${origin}/next`);
  await pause(700);
  expect(seen).toEqual(['GET /next']);
});

test('a name that a worker asks for is not even looked up, with the gate shut or open', async () => {
  // A look-up tells the name's own server what was asked, and a name can hold a card number.
  const ask = (page: Page, name: string): Promise<void> =>
    page.evaluate((host) => {
      const code = `try { new WebSocket('wss://${host}/'); } catch {}`;
      new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    }, name);
  const { page, gate } = await open();
  await ask(page, 'free.worker.example');
  await vi.waitFor(() => expect(lookedUp).toContain('free.worker.example'), { timeout: 5000 });

  await gate.install();
  lookedUp.length = 0;
  await ask(page, '4242424242424242.shut.example');
  await pause(700);
  gate.open([]);
  await ask(page, '4242424242424242.open.example');
  await pause(700);
  expect(lookedUp).toEqual([]);
  expect(gate.sent).toBe(false);
});
