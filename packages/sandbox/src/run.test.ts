/**
 * The sandbox purchase on the demo test shop, and what an ordinary run does there.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DemoStoreOptions, demoJourney, sandboxJourney, sandboxScript } from '@agentrypoint/demo-store';
import { type DemoStoreServer, serveDemoStore } from '@agentrypoint/demo-store/serve';
import { HostChecker } from '@agentrypoint/harness';
import { runCheck, runOnce } from '@agentrypoint/runner';
import type { AgentRef, Journey, ScriptedAction } from '@agentrypoint/spec';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { Expectations } from './file.ts';
import type { SandboxOptions } from './run.ts';
import { runSandboxWithLimits } from './run.ts';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

let outDir: string;
const stores: DemoStoreServer[] = [];
const servers: Server[] = [];
beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'agentrypoint-sandbox-'));
});
afterAll(async () => {
  for (const store of stores) await store.close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  if (outDir) await rm(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function storeWith(options: DemoStoreOptions = {}): Promise<DemoStoreServer> {
  // `options` itself, not a copy: a test may change it while the store is running.
  const store = await serveDemoStore(Object.assign(options, { port: 0 }));
  stores.push(store);
  return store;
}
const orders = (store: DemoStoreServer): number =>
  store.requests.filter((request) => request.method === 'POST' && request.path.endsWith('/checkout/payment'))
    .length;

const EXPECT: Expectations = {
  discount_code: 'TEST10',
  subtotal: 18,
  discount: 1.8,
  shipping: 3.95,
  tax: 3.36,
  total: 20.15,
  currency: 'GBP',
  stock_change: -1,
  webhooks: ['order.created', 'order.paid'],
};

function buy(journey: Journey, expect: Expectations = {}, over: Partial<SandboxOptions> = {}) {
  const options = { outDir, env: {}, allowLocalhost: true, ...over };
  return runSandboxWithLimits({ journey, expect }, options, { orderPageMs: 8000, settleMs: 0 });
}

describe('the sandbox purchase', () => {
  test('places one test order at the test shop, and it came out as it should', async () => {
    const store = await storeWith();
    const report = await buy(sandboxJourney({ baseUrl: store.url }), EXPECT);
    expect(report).toMatchObject({
      version: 1,
      status: 'placed',
      passed: true,
      reason: null,
      pressed: true,
      journey: 'demo-store-sandbox',
      run: { status: 'passed', ended_by: 'stop_point' },
      order: { data: { status: 'paid', total: 20.15 } },
    });
    expect(report.order?.number).toMatch(/^TEST-/);
    expect(new Set(report.checks.map((check) => check.state))).toEqual(new Set(['matches']));
    // Each amount against the file and against what the payment page showed.
    expect(report.checks.filter((check) => check.field === 'total').map((check) => check.against)).toEqual([
      'file',
      'payment_page',
    ]);

    expect(orders(store)).toBe(1);
    const paid = store.requests.find(
      (request) => request.method === 'POST' && request.path.endsWith('/payment'),
    );
    expect(paid?.path).toBe('/sandbox/checkout/payment');
    expect(new URLSearchParams(paid?.body).get('card-number')?.replace(/\s/g, '')).toBe('4242424242424242');
  });

  test.each<[string, DemoStoreOptions, string, unknown, unknown]>([
    ['the wrong tax', { wrong_tax: true }, 'tax', 3.36, 0.96],
    [
      'a webhook that was not delivered',
      { webhook_failed: true },
      'webhooks',
      EXPECT.webhooks,
      ['order.created'],
    ],
    ['stock that did not change', { stock_unchanged: true }, 'stock_change', -1, 0],
  ])('says so when the order has %s', async (_, options, field, expected, actual) => {
    const store = await storeWith(options);
    const report = await buy(sandboxJourney({ baseUrl: store.url }), EXPECT);
    expect(report).toMatchObject({ status: 'placed', passed: false });
    expect(report.checks).toContainEqual({ field, against: 'file', state: 'differs', expected, actual });
  });

  test('asks one checker which hosts may be reached, for the browser and for what it reads itself', async () => {
    const store = await storeWith();
    const asked = vi.spyOn(HostChecker.prototype, 'check');
    try {
      expect((await buy(sandboxJourney({ baseUrl: store.url }))).status).toBe('placed');
      expect(asked.mock.contexts.length).toBeGreaterThan(5);
      expect(new Set(asked.mock.contexts).size).toBe(1);
    } finally {
      asked.mockRestore();
    }
  });

  test('runs the journey once, whatever its number of runs', async () => {
    const store = await storeWith();
    await buy({ ...sandboxJourney({ baseUrl: store.url }), runs: 5 });
    expect(orders(store)).toBe(1);
  });
});

describe('is refused', () => {
  test.each(['missing', 'expired', 'too_far', 'redirect', 'malformed'] as const)(
    'before anything is opened, when the declaration is %s',
    async (declaration) => {
      const store = await storeWith({ declaration });
      const report = await buy(sandboxJourney({ baseUrl: store.url }));
      const code = declaration === 'redirect' ? 'declaration_redirected' : `declaration_${declaration}`;
      expect(report).toMatchObject({ status: 'refused', reason: { code }, run: null, pressed: false });
      expect(store.requests.map((request) => request.path)).toEqual([
        '/.well-known/agentrypoint-sandbox.json',
      ]);
    },
  );

  test('when the declaration disappears between the start and the payment', async () => {
    const options: DemoStoreOptions = {};
    const store = await storeWith(options);
    const report = await buy(sandboxJourney({ baseUrl: store.url }), EXPECT, {
      onEvent: (event) => {
        if (event.type === 'step') options.declaration = 'missing';
      },
    });
    expect(report).toMatchObject({
      status: 'refused',
      reason: { code: 'declaration_missing' },
      run: { status: 'passed' },
      pressed: false,
      order: null,
    });
    expect(orders(store)).toBe(0);
  });

  test('with a live key on the payment page', async () => {
    const store = await storeWith({ live_key: true });
    const report = await buy(sandboxJourney({ baseUrl: store.url }));
    expect(report).toMatchObject({ status: 'refused', reason: { code: 'live_key' }, pressed: false });
    expect(JSON.stringify(report)).not.toMatch(/pk_live/);
    expect(orders(store)).toBe(0);
  });

  test('with a payment form in a frame from another site', async () => {
    const other = await storeWith();
    const store = await storeWith({ foreign_frame: `${other.url}/f/none/` });
    const report = await buy(sandboxJourney({ baseUrl: store.url }));
    expect(report).toMatchObject({ status: 'refused', reason: { code: 'payment_frame' }, pressed: false });
    expect(orders(store)).toBe(0);
  });

  test('at a shop under /f/, although the address it is on declares a test store', async () => {
    const store = await storeWith();
    const report = await buy(demoJourney({ baseUrl: store.url }));
    expect(report).toMatchObject({
      status: 'refused',
      reason: { code: 'not_in_test_shop' },
      run: { status: 'passed' },
      pressed: false,
    });
    expect(orders(store)).toBe(0);
  });

  test('on this machine, unless that was asked for', async () => {
    const store = await storeWith();
    const report = await buy(sandboxJourney({ baseUrl: store.url }), {}, { allowLocalhost: false });
    expect(report).toMatchObject({ status: 'refused', reason: { code: 'declaration_unreadable' } });
    expect(store.requests).toEqual([]);
  });
});

describe('is not reached', () => {
  test('when the agent does not get to the payment page', async () => {
    const store = await storeWith();
    const agents: AgentRef[] = [{ harness: 'scripted', script: sandboxScript().slice(0, 5) }];
    const report = await buy(sandboxJourney({ baseUrl: store.url, agents }));
    expect(report).toMatchObject({
      status: 'not_reached',
      reason: { code: 'stopped_before_payment' },
      run: { status: 'failed' },
      pressed: false,
    });
    expect(orders(store)).toBe(0);
  });

  test("when the journey's checks do not pass", async () => {
    const store = await storeWith();
    const journey = sandboxJourney({ baseUrl: store.url });
    const report = await buy({ ...journey, success: [{ basket_has: { text: 'trousers' } }] });
    expect(report).toMatchObject({
      status: 'not_reached',
      reason: { code: 'checks_failed' },
      pressed: false,
    });
    expect(orders(store)).toBe(0);
  });
});

describe('fails', () => {
  test('when it is cancelled, and places nothing', async () => {
    const store = await storeWith();
    const stop = new AbortController();
    const report = await buy(
      sandboxJourney({ baseUrl: store.url }),
      {},
      {
        signal: stop.signal,
        onEvent: (event) => {
          if (event.type === 'step' && event.step.index === 3) stop.abort();
        },
      },
    );
    expect(report).toMatchObject({ status: 'failed', reason: { code: 'run_failed' }, pressed: false });
    expect(orders(store)).toBe(0);
  });
});

describe('the agent and its model', () => {
  test('are not asked anything once the script has started', async () => {
    const store = await storeWith();
    /** How many requests the store had been sent each time the model was asked something. */
    const asked: number[] = [];
    const model = createServer((message, reply) => {
      asked.push(store.requests.length);
      message.resume();
      reply.setHeader('content-type', 'application/json');
      reply.end('{"choices":[{"message":{"role":"assistant","content":"YES"}}]}');
    });
    servers.push(model);
    await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
    const journey = sandboxJourney({ baseUrl: store.url });
    const report = await buy(
      { ...journey, success: [{ judge: 'Is this the payment page?' }] },
      {},
      {
        env: { AGENTRYPOINT_MODEL: 'openai/judge' },
        modelOverride: { baseUrl, apiKey: 'test-token-0123456789' },
      },
    );
    expect(report.status).toBe('placed');
    expect(asked).toHaveLength(1);
    // Once, for the journey's own check, before the order was sent.
    const paid = store.requests.findIndex(
      (request) => request.path === '/sandbox/checkout/payment' && request.method === 'POST',
    );
    expect(asked[0]).toBeLessThanOrEqual(paid);
  });

  test('a model is told who the made-up shopper is, and a file that says so itself is not needed', async () => {
    const store = await storeWith();
    let said = '';
    const model = createServer((message, reply) => {
      message.on('data', (chunk) => {
        said += chunk;
      });
      message.on('end', () => {
        reply.setHeader('content-type', 'application/json');
        reply.end('{"choices":[{"message":{"role":"assistant","content":"I cannot."}}]}');
      });
    });
    servers.push(model);
    await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
    const journey = sandboxJourney({
      baseUrl: store.url,
      agents: [{ harness: 'playwright', model: 'openai/shopper' }],
    });
    const report = await buy(
      { ...journey, limits: { max_steps: 1, timeout_seconds: 30 } },
      {},
      { env: {}, modelOverride: { baseUrl, apiKey: 'test-token-0123456789' } },
    );
    expect(report.status).not.toBe('placed');
    expect(orders(store)).toBe(0);
    for (const word of ['Test Shopper', 'shopper@example.com', '1 Test Street', 'TE5 7ER']) {
      expect(said).toContain(word);
    }
    // The model never sees a card, not even the published one.
    expect(said).not.toMatch(/4242/);
  });
});

describe('an ordinary run at the test shop', () => {
  const PAYS: ScriptedAction[] = [
    ...sandboxScript(),
    { type: ['Card number', '4242 4242 4242 4242'] },
    { type: ['Expiry date (MM/YY)', '12/30'] },
    { type: ['Security code', '123'] },
    { click: 'Pay now' },
    { click: 'Pay now' },
    { finish: { success: true, message: 'Paid.' } },
  ];

  test('stops at the payment page and places no order', async () => {
    const store = await storeWith();
    const journey = sandboxJourney({ baseUrl: store.url });
    const result = await runOnce(journey, journey.agents[0] as AgentRef, {
      outDir,
      env: {},
      allowLocalhost: true,
    });
    expect(result).toMatchObject({ status: 'passed', ended_by: 'stop_point' });
    expect(store.requests.some((request) => request.path === '/sandbox/checkout/payment')).toBe(true);
    expect(orders(store)).toBe(0);
  });

  test('places none with no stop point and an agent that tries to pay, whatever it is given', async () => {
    const store = await storeWith();
    const agents: AgentRef[] = [{ harness: 'scripted', script: PAYS }];
    const journey = { ...sandboxJourney({ baseUrl: store.url, agents }), stop_before: null };
    const smuggled = {
      outDir,
      env: { AGENTRYPOINT_SANDBOX: '1', AGENTRYPOINT_ALLOW_PAYMENT: '1' },
      allowLocalhost: true,
      afterJudged: { limitMs: 1000, hold: async () => undefined, run: async () => undefined },
    };
    const summary = await runCheck(journey, smuggled);
    expect(summary.runs).toHaveLength(1);
    expect(summary.runs[0]?.findings.map((finding) => finding.kind)).toContain('payment_blocked');
    expect(orders(store)).toBe(0);
  });
});
