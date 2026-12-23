/**
 * What the basket held when a run ended is kept with its result, as evidence. It decides nothing: a
 * basket that cannot be read is left out, and never makes a run fail, end late or turn into an error.
 */
import { mkdirSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type CartPlatform, demoJourney } from '@agentrypoint/demo-store';
import { type DemoStoreServer, serveDemoStore } from '@agentrypoint/demo-store/serve';
import type { AgentRef, Journey, RunResult } from '@agentrypoint/spec';
import { chromium } from 'playwright';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { type RunOptions, runOnce, runTimeBoundSeconds } from './index.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let outDir: string;
const stores: DemoStoreServer[] = [];
const servers: Server[] = [];

beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'agentrypoint-basket-'));
});

afterAll(async () => {
  for (const store of stores) await store.close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  if (outDir) await rm(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function storeOn(cartData?: CartPlatform[]): Promise<DemoStoreServer> {
  const store = await serveDemoStore({ port: 0, ...(cartData ? { cartData } : {}) });
  stores.push(store);
  return store;
}

const options = (over: Partial<RunOptions> = {}): RunOptions => ({
  outDir,
  env: {},
  allowLocalhost: true,
  ...over,
});

function run(journey: Journey, over: Partial<RunOptions> = {}): Promise<RunResult> {
  return runOnce(journey, journey.agents[0] as AgentRef, options(over));
}

const asked = (store: DemoStoreServer, path: string): number =>
  store.requests.filter((request) => request.path === path).length;

const TSHIRT = (url: string) => ({
  source: 'shopify',
  lines: [
    {
      title: 'Blue cotton t-shirt',
      variant: 'M',
      quantity: 1,
      unit_price: { amount: 18, currency: 'GBP' },
      url: `${url}/f/none/products/blue-cotton-t-shirt?variant=1002`,
      product_id: '1000',
      variant_id: '1002',
    },
  ],
  total: { amount: 18, currency: 'GBP' },
});

test('a run that passed keeps the basket its check was read from, and the store is asked for it once', async () => {
  const store = await storeOn();
  const result = await run(demoJourney({ baseUrl: store.url }));
  expect(result.status).toBe('passed');
  expect(result.basket).toEqual(TSHIRT(store.url));
  expect(asked(store, '/cart.js')).toBe(1);
  const kept = JSON.parse(await readFile(join(outDir, result.run_id, 'result.json'), 'utf8')) as RunResult;
  expect(kept.basket).toEqual(result.basket);
});

test('a run that failed keeps it too, and so does one with no check of the basket', async () => {
  const store = await storeOn();
  const journey = demoJourney({ baseUrl: store.url });
  const result = await run({ ...journey, success: [{ text_visible: 'Order confirmed' }] });
  expect(result.status).toBe('failed');
  expect(result.basket).toEqual(TSHIRT(store.url));
  expect(asked(store, '/cart.js')).toBe(1);
});

test('a shop whose interfaces disagree is bought from like any other, and the basket names its own pages', async () => {
  const store = await storeOn();
  const shop = `${store.url}/f/interface-mismatch/`;
  const result = await run({ ...demoJourney({ baseUrl: store.url }), site: shop });
  expect(result).toMatchObject({ status: 'passed', findings: [] });
  // The basket is asked for at the site's root, from a page of this shop.
  expect(result.basket?.lines).toMatchObject([
    {
      unit_price: { amount: 18, currency: 'GBP' },
      url: `${shop}products/blue-cotton-t-shirt?variant=1002`,
    },
  ]);
});

test('the structured data on the demo store’s product page is there in a browser, and breaks no rule of the page', async () => {
  const store = await storeOn();
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const said: string[] = [];
    page.on('console', (message) => said.push(message.text()));
    page.on('pageerror', (error) => said.push(String(error)));
    await page.goto(`${store.url}/f/none/products/blue-cotton-t-shirt`);
    const data = JSON.parse((await page.textContent('script[type="application/ld+json"]')) ?? 'null');
    expect(data).toMatchObject({ '@type': 'Product', name: 'Blue cotton t-shirt' });
    // The browser asks for an icon by itself, and the page's policy has never allowed one.
    expect(said.filter((text) => !text.includes('favicon'))).toEqual([]);
  } finally {
    await browser.close();
  }
});

test('a store that gives no cart data has none in its result, and is not asked twice', async () => {
  const store = await storeOn([]);
  const result = await run(demoJourney({ baseUrl: store.url }));
  expect(result).not.toHaveProperty('basket');
  expect(asked(store, '/cart.js')).toBe(1);
  expect(asked(store, '/wp-json/wc/store/v1/cart')).toBe(1);
});

test('cart data that never comes is given up on: the run keeps its verdict and ends in its time', async () => {
  const server = createServer((message, response) => {
    if (message.url === '/cart.js') return;
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end('<!doctype html><title>Shop</title><main><h1>Shop</h1><a href="/">Home</a></main>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const agent: AgentRef = { harness: 'scripted', script: [{ click: 'Home' }] };
  const journey: Journey = {
    ...demoJourney({ baseUrl: 'http://127.0.0.1', agents: [agent] }),
    site: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    success: [{ text_visible: 'Shop' }],
    limits: { max_steps: 5, timeout_seconds: 10 },
  };
  const began = performance.now();
  const result = await run(journey);
  expect(result).toMatchObject({ status: 'passed' });
  expect(result).not.toHaveProperty('basket');
  expect(performance.now() - began).toBeLessThan(runTimeBoundSeconds(journey) * 1000);
});

test('a run that ended in an error has none, even when the error came after its basket was read', async () => {
  const store = await storeOn();
  const result = await run(demoJourney({ baseUrl: store.url }), {
    onEvent: (event) => {
      // A folder stands where the trace file would go, so the run's files cannot be written.
      if (event.type === 'run_started')
        mkdirSync(join(outDir, event.run_id, 'trace.json'), { recursive: true });
    },
  });
  expect(result.status).toBe('error');
  expect(asked(store, '/cart.js')).toBe(1);
  expect(result).not.toHaveProperty('basket');
});
