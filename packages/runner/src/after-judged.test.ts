/**
 * The one place where the harness can come off a page that is still open. It is reached only through
 * the runner's second entry, only after a run that passed and stopped at the payment page, and only once the
 * caller is seen to have a hold of its own on the page. Everything else must never get there.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demoJourney } from '@agentrypoint/demo-store';
import { type DemoStoreServer, serveDemoStore } from '@agentrypoint/demo-store/serve';
import { type EgressProxy, egressFor } from '@agentrypoint/harness';
import type { AgentRef, Journey } from '@agentrypoint/spec';
import type { Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { type AfterJudged, handOver, type JudgedStage } from './after-judged.ts';
import * as main from './index.ts';
import { type RunOptions, runCheck, runOnce, tuningFromEnv } from './index.ts';
import { runOnceAndHandOver } from './sandbox.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

let store: DemoStoreServer;
let outDir: string;
const servers: Server[] = [];
beforeAll(async () => {
  store = await serveDemoStore({ port: 0 });
  outDir = await mkdtemp(join(tmpdir(), 'agentrypoint-after-judged-'));
});
afterAll(async () => {
  await store?.close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  if (outDir) await rm(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const options = (over: Partial<RunOptions> = {}): RunOptions => ({
  outDir,
  env: {},
  allowLocalhost: true,
  ...over,
});
const journey = (over: Partial<Journey> = {}): Journey => ({
  ...demoJourney({ baseUrl: store.url }),
  ...over,
});
const agentOf = (from: Journey): AgentRef => from.agents[0] as AgentRef;

/** Sends the order from inside the page, as the page's own script could. True when it got an answer. */
const order = (page: Page): Promise<boolean> =>
  page.evaluate(async () => {
    try {
      return (await fetch('/f/none/checkout/payment', { method: 'POST', body: 'x=1' })).ok;
    } catch {
      return false;
    }
  });
const orders = (): number =>
  store.requests.filter((request) => request.method === 'POST' && request.path.endsWith('/checkout/payment'))
    .length;

/** Rules for the proxy that let everything through, or nothing. */
const rulesThat = (allowed: boolean): NonNullable<EgressProxy['rules']> => {
  const verdict = async () =>
    allowed ? { allowed: true as const } : { allowed: false as const, detail: 'Held.' };
  return { tunnel: verdict, request: verdict, socket: verdict, refusedMessage: () => undefined };
};
/** The least that is a hold: nothing goes through the proxy. */
const holdAll = (page: Page): void => {
  const egress = egressFor(page.context());
  if (egress) egress.rules = rulesThat(false);
};
const letGo = (page: Page): void => {
  const egress = egressFor(page.context());
  if (egress) egress.rules = rulesThat(true);
};

/** Holds the page and notes every call. `over` replaces what is done in one of them. */
function noted(over: Partial<AfterJudged> = {}): {
  calls: string[];
  after: AfterJudged;
  stage: JudgedStage[];
} {
  const calls: string[] = [];
  const stage: JudgedStage[] = [];
  const after: AfterJudged = {
    limitMs: 10_000,
    ...over,
    hold: async (page) => {
      calls.push('hold');
      if (over.hold) await over.hold(page);
      else holdAll(page);
    },
    run: async (given) => {
      calls.push('run');
      stage.push(given);
      await over.run?.(given);
    },
  };
  return { calls, stage, after };
}

describe('after the judging, in a run that has a hook', () => {
  test('the page is held before the harness comes off, and handed over after', async () => {
    const before = orders();
    const passes: [string, boolean][] = [];
    const { calls, stage, after } = noted({
      hold: async (page) => {
        passes.push(['before the hold', await order(page)]);
        holdAll(page);
      },
      run: async ({ page }) => {
        passes.push(['held', await order(page)]);
        letGo(page);
        passes.push(['let go', await order(page)]);
      },
    });
    const result = await runOnceAndHandOver(journey(), agentOf(journey()), options(), after);

    expect(calls).toEqual(['hold', 'run']);
    // The harness refused the order until the hold was on, and the hold did after that.
    expect(passes).toEqual([
      ['before the hold', false],
      ['held', false],
      ['let go', true],
    ]);
    expect(orders()).toBe(before + 1);
    expect(result).toMatchObject({ status: 'passed', ended_by: 'stop_point' });
    expect(stage[0]?.result).toMatchObject({
      run_id: result.run_id,
      ended_by: 'stop_point',
      checks: result.checks,
    });
  });

  test('a page that could not be held keeps the harness, and nothing is handed over', async () => {
    const before = orders();
    let page: Page | null = null;
    const { calls, after } = noted({
      hold: async (held) => {
        page = held;
        throw new Error('no hold');
      },
    });
    const result = await runOnceAndHandOver(journey(), agentOf(journey()), options(), after);
    expect(calls).toEqual(['hold']);
    expect(page).not.toBeNull();
    expect(orders()).toBe(before);
    expect(result.status).toBe('passed');
  });

  test('what goes wrong in it, or never ends, does not change the result or hold up the run', async () => {
    const broken = noted({
      run: async () => {
        throw new Error('the script broke');
      },
    });
    const result = await runOnceAndHandOver(journey(), agentOf(journey()), options(), broken.after);
    expect(result).toMatchObject({ status: 'passed', ended_by: 'stop_point' });

    let signal: AbortSignal | null = null;
    const endless = noted({
      limitMs: 1500,
      run: (stage) => {
        signal = stage.signal;
        return new Promise(() => undefined);
      },
    });
    const began = performance.now();
    const late = await runOnceAndHandOver(journey(), agentOf(journey()), options(), endless.after);
    expect(late.status).toBe('passed');
    expect(performance.now() - began).toBeLessThan(30_000);
    expect((signal as AbortSignal | null)?.aborted).toBe(true);
  });

  test.each<[string, (page: Page) => void]>([
    ['does nothing', () => undefined],
    [
      'takes the rules away',
      (page) => {
        const egress = egressFor(page.context());
        if (egress) egress.rules = null;
      },
    ],
    ['puts on rules that let the page send', letGo],
  ])('a hold that %s is none: the harness stays on and nothing is handed over', async (_, hold) => {
    const before = orders();
    let rules: [unknown, unknown] | null = null;
    let sent: Promise<boolean> | null = null;
    const { calls, after } = noted({
      hold: async (page) => {
        const egress = egressFor(page.context());
        const harness = egress?.rules;
        hold(page);
        // Looked at once the run has decided, while the page is still open.
        setTimeout(() => {
          rules = [harness, egress?.rules];
          sent = order(page).catch(() => false);
        }, 50);
      },
    });
    const result = await runOnceAndHandOver(journey(), agentOf(journey()), options(), after);
    expect(result.status).toBe('passed');
    expect(calls).toEqual(['hold']);
    if (sent) expect(await sent).toBe(false);
    if (rules) expect(rules[1]).toBe(rules[0]);
    expect(orders()).toBe(before);
  });

  test('is told the JSON that the pages read, before the page is held', async () => {
    const heard: string[] = [];
    let known = 0;
    const { after } = noted({
      heard: (json) => void heard.push(json),
      hold: async (page) => {
        known = heard.length;
        holdAll(page);
      },
    });
    const server = createServer((request, response) => {
      const [type, body] =
        request.url === '/data'
          ? ['application/json', '{"from":"the page"}']
          : request.url === '/text'
            ? ['text/plain', 'not JSON']
            : request.url === '/big'
              ? ['application/json', JSON.stringify('x'.repeat(2_000_000))]
              : [
                  'text/html',
                  `<title>Shop</title><h1>Payment</h1><script>for (const one of ['/data', '/text', '/big']) fetch(one);</script>
<a href="/checkout/payment">Continue</a>`,
                ];
      response.setHeader('content-type', type as string);
      response.setHeader('content-length', Buffer.byteLength(body as string));
      response.end(body);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const made = journey({
      site: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
      success: [{ url_contains: '/checkout/payment' }],
      agents: [{ harness: 'scripted', script: [{ click: 'Continue' }] } as AgentRef],
    });
    const result = await runOnceAndHandOver(made, agentOf(made), options(), after);
    expect(result.status).toBe('passed');
    expect(heard).toContain('{"from":"the page"}');
    expect(new Set(heard).size).toBe(1);
    expect(known).toBe(heard.length);
  });
});

describe('nothing else is ever handed over', () => {
  test.each<[string, () => Journey]>([
    ['a check failed', () => journey({ success: [{ text_visible: 'There is no such text' }] })],
    [
      'the agent gave up at the payment page',
      () => {
        const base = journey({ stop_before: null });
        const script = [
          ...((agentOf(base) as { script?: object[] }).script ?? []),
          { finish: { success: false, message: 'I stop here.' } },
        ];
        return { ...base, agents: [{ harness: 'scripted', script } as AgentRef] };
      },
    ],
    [
      'the journey stops earlier',
      () => journey({ stop_before: 'checkout', success: [{ url_contains: '/' }] }),
    ],
    [
      'the agent never got there',
      () => journey({ agents: [{ harness: 'scripted', script: [{ click: 'Checkout' }] } as AgentRef] }),
    ],
    ['the run is an error', () => journey({ site: 'http://127.0.0.1:1/' })],
  ])('when %s', async (_, make) => {
    const { calls, after } = noted();
    const made = make();
    await runOnceAndHandOver(made, agentOf(made), options(), after);
    expect(calls).toEqual([]);
  });

  test('when the run was cancelled', async () => {
    const stop = new AbortController();
    const { calls, after } = noted();
    const listening = options({
      signal: stop.signal,
      onEvent: (event) => {
        if (event.type === 'step' && event.step.index === 10) stop.abort();
      },
    });
    await runOnceAndHandOver(journey(), agentOf(journey()), listening, after);
    expect(calls).toEqual([]);
  });

  test('by way of the main entry, which does not have it', () => {
    expect(Object.keys(main).filter((name) => /tuning$|hand|judged/i.test(name))).toEqual(['DEFAULT_TUNING']);
  });

  test('in a check of several runs or an ordinary run, whatever its options and environment say', async () => {
    const { calls, after } = noted();
    const env = {
      afterJudged: 'yes',
      AFTER_JUDGED: '1',
      AGENTRYPOINT_AFTER_JUDGED: '1',
      AGENTRYPOINT_SANDBOX: '1',
      AGENTRYPOINT_STEP_TIMEOUT_SECONDS: '30',
      AGENTRYPOINT_MODEL_ASK_AGAIN_SECONDS: '5',
    };
    expect(Object.keys(tuningFromEnv(env)).sort()).toEqual(['askAgainMs', 'stepTimeoutMs']);
    const before = orders();
    const tuning = { stepTimeoutMs: 30_000, afterJudged: after, after };
    const smuggled = { ...options({ env }), ...tuning, tuning } as RunOptions;
    const ordinary = runOnce as (...given: unknown[]) => ReturnType<typeof runOnce>;
    const result = await ordinary(journey(), agentOf(journey()), smuggled, tuning, after);
    expect(result.status).toBe('passed');
    const check = runCheck as (...given: unknown[]) => ReturnType<typeof runCheck>;
    const summary = await check(journey(), smuggled, tuning, after);
    expect(summary.runs[0]?.status).toBe('passed');
    expect(calls).toEqual([]);
    expect(orders()).toBe(before);
  });
});

describe('the model', () => {
  test('is not asked anything once the harness is off', async () => {
    let asked = 0;
    const server = createServer((message, response) => {
      asked += 1;
      message.resume();
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: 'YES' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      );
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const counts: number[] = [];
    const { calls, after } = noted({
      hold: async (page) => {
        counts.push(asked);
        holdAll(page);
      },
      run: async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        counts.push(asked);
      },
    });
    const judged = journey({ success: [{ judge: 'Is this the payment page?' }] });
    const result = await runOnceAndHandOver(
      judged,
      agentOf(judged),
      options({
        env: { AGENTRYPOINT_MODEL: 'openai/judge' },
        modelOverride: { baseUrl, apiKey: 'test-token-0123456789' },
      }),
      after,
    );
    expect(result.status).toBe('passed');
    expect(calls).toEqual(['hold', 'run']);
    expect(counts).toEqual([1, 1]);
    expect(asked).toBe(1);
  });

  /** A proxy that notes when everything open is ended, with the harness's own rules on it. */
  const proxyOf = (order: string[]): EgressProxy =>
    ({ rules: rulesThat(true), endConnections: () => order.push('end') }) as unknown as EgressProxy;
  const at = 'http://shop.example.com/';
  const page = { url: () => at } as Page;
  const judged = { site: at } as JudgedStage['result'];

  test('is given up before the page is held, and the harness comes off only between the two', async () => {
    const order: string[] = [];
    const egress = proxyOf(order);
    await handOver(
      {
        limitMs: 1000,
        hold: async () => {
          order.push('hold');
          egress.rules = rulesThat(false);
        },
        run: async () => void order.push('run'),
      },
      {
        page,
        result: judged,
        egress,
        models: [{ abandon: () => order.push('abandon') }, { abandon: () => order.push('abandon') }],
        takeOff: async () => void order.push('take off'),
      },
    );
    expect(order).toEqual(['abandon', 'abandon', 'hold', 'end', 'take off', 'run']);
  });

  test('a harness that will not come off is not followed by anything', async () => {
    const order: string[] = [];
    const egress = proxyOf(order);
    const hold = async (): Promise<void> => {
      egress.rules = rulesThat(false);
    };
    await handOver(
      { limitMs: 50, hold, run: async () => void order.push('run') },
      {
        page,
        result: judged,
        egress,
        models: [],
        takeOff: () => new Promise(() => undefined),
      },
    );
    expect(order).toEqual(['end']);
  });
});
