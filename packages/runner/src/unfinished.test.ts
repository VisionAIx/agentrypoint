/**
 * A run the engine could not finish says nothing about the site. Whichever way a run comes to be an
 * error, its result carries no cause, no fix, no false success and no check verdicts: one assertion,
 * the same for every path to an error.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DemoStoreServer, serveDemoStore } from '@agentrypoint/demo-store/serve';
import type { AgentRef, Journey, RunResult, ScriptedAction } from '@agentrypoint/spec';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { BASKET_NOT_READ, type RunOptions, type RunTuning } from './index.ts';
import { runOnceWithTuning } from './run.ts';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

type Answer = { status?: number; body: string; afterMs?: number };
type Reply = Answer | null;

let store: DemoStoreServer;
let outDir: string;
const servers: Server[] = [];

beforeAll(async () => {
  store = await serveDemoStore({ port: 0 });
  outDir = await mkdtemp(join(tmpdir(), 'agentrypoint-unfinished-'));
});

afterAll(async () => {
  await store?.close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  if (outDir) await rm(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** A site that answers each path as `handler` says, or never. */
async function site(handler: (path: string) => Reply): Promise<string> {
  const server = createServer((message, response) => {
    message.resume();
    message.on('end', () => {
      const reply = handler((message.url ?? '/').split('?')[0] ?? '/');
      if (!reply) return;
      const send = (): void => {
        const type = reply.body.startsWith('{') ? 'application/json' : 'text/html; charset=utf-8';
        response.writeHead(reply.status ?? 200, { 'content-type': type }).end(reply.body);
      };
      if (reply.afterMs) setTimeout(send, reply.afterMs);
      else send();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const PAGE = '<!doctype html><title>Shop</title><main><h1>Shop</h1><a href="/">Home</a></main>';
const HOSTILE = `${PAGE}<script>Element.prototype.getBoundingClientRect = () => { throw new Error('not to be looked at'); };</script>`;

/** A model's reply: words, a refusal or a tool call. */
const said = (message: Record<string, unknown>): Answer => ({
  body: JSON.stringify({
    choices: [{ message: { role: 'assistant', content: null, ...message } }],
    usage: { prompt_tokens: 10, completion_tokens: 1 },
  }),
});

const options = (over: Partial<RunOptions> = {}): RunOptions => ({
  outDir,
  env: {},
  allowLocalhost: true,
  ...over,
});

/** The options for a run whose model, the agent's or the judge's, is the one at `url`. */
const modelAt = (url: string, over: Partial<RunOptions> = {}): RunOptions =>
  options({
    env: { AGENTRYPOINT_MODEL: 'openai/test' },
    modelOverride: { baseUrl: `${url}/v1`, apiKey: 'test-token-0123456789' },
    ...over,
  });

const TUNING: RunTuning = { stepTimeoutMs: 30_000 };

function journeyOn(url: string, script: ScriptedAction[], over: Partial<Journey> = {}): [Journey, AgentRef] {
  const agent: AgentRef = { harness: 'scripted', script };
  return [
    {
      name: 'unfinished',
      site: url,
      goal: 'Find out what a run that cannot be finished says.',
      stop_before: null,
      runs: 1,
      agents: [agent],
      success: [{ url_contains: '/' }],
      limits: { max_steps: 10, timeout_seconds: 60 },
      allow_domains: [],
      mode: 'standard',
      ...over,
    },
    agent,
  ];
}

/** The agent says it succeeded: were anything about the site kept, it would read as a false success. */
const CLAIM: ScriptedAction = { finish: { success: true, message: 'The shirt is in the basket.' } };

/** The one assertion: an error, with nothing about the site, in what was returned and what was written. */
async function expectNoVerdict(result: RunResult): Promise<void> {
  const nothing = {
    status: 'error',
    ended_by: 'error',
    cause: null,
    cause_reason: null,
    fix: null,
    false_success: false,
  };
  expect(result).toMatchObject(nothing);
  expect(result.checks).toEqual([]);
  expect(typeof result.error).toBe('string');
  const file = join(outDir, result.run_id, 'result.json');
  if (existsSync(file)) {
    const kept = JSON.parse(await readFile(file, 'utf8')) as RunResult;
    expect(kept).toMatchObject(nothing);
    expect(kept.checks).toEqual([]);
  }
}

describe('a run the engine could not finish carries no verdict', () => {
  test.each<[string, () => Promise<RunResult>]>([
    [
      'the agent cannot be worked out',
      () => {
        const [journey] = journeyOn(`${store.url}/f/none/`, [CLAIM]);
        const agent: AgentRef = { harness: 'playwright', profile: 'claude-approximation', model: 'openai/x' };
        return runOnceWithTuning(journey, agent, options(), TUNING);
      },
    ],
    [
      'the run is cancelled before it starts',
      () => {
        const [journey, agent] = journeyOn(`${store.url}/f/none/`, [CLAIM]);
        return runOnceWithTuning(journey, agent, options({ signal: AbortSignal.abort() }), TUNING);
      },
    ],
    [
      'the harness is not built yet',
      () => {
        const [journey] = journeyOn(`${store.url}/f/none/`, [CLAIM]);
        return runOnceWithTuning(journey, { harness: 'claude-in-chrome' }, options(), TUNING);
      },
    ],
    [
      'no model is configured for a model-driven agent',
      () => {
        const [journey] = journeyOn(`${store.url}/f/none/`, [CLAIM]);
        return runOnceWithTuning(journey, { harness: 'playwright' }, options(), TUNING);
      },
    ],
    [
      'the browser does not start in time',
      () => {
        const [journey, agent] = journeyOn(`${store.url}/f/none/`, [CLAIM]);
        return runOnceWithTuning(journey, agent, options(), { ...TUNING, launchTimeoutMs: 1 });
      },
    ],
    [
      'the site cannot be opened',
      () => {
        const [journey, agent] = journeyOn('http://127.0.0.1:1/', [CLAIM]);
        return runOnceWithTuning(journey, agent, options(), TUNING);
      },
    ],
    [
      'a step throws',
      async () => {
        const url = await site(() => ({ body: HOSTILE }));
        const [journey, agent] = journeyOn(`${url}/`, [{ click: 'Home' }, CLAIM]);
        return runOnceWithTuning(journey, agent, options(), TUNING);
      },
    ],
    [
      "the agent's model calls fail",
      async () => {
        const model = await site(() => ({ status: 500, body: '{"error":"down"}' }));
        const [journey] = journeyOn(`${store.url}/f/none/`, []);
        return runOnceWithTuning(
          journey,
          { harness: 'playwright', model: 'openai/down' },
          modelAt(model),
          TUNING,
        );
      },
    ],
    [
      "the agent's model is still answering at the step's limit",
      async () => {
        const model = await site(() => ({ ...said({ content: 'Thinking.' }), afterMs: 5000 }));
        const [journey] = journeyOn(`${store.url}/f/none/`, []);
        return runOnceWithTuning(journey, { harness: 'playwright', model: 'openai/slow' }, modelAt(model), {
          stepTimeoutMs: 2000,
        });
      },
    ],
    [
      'the agent says it is done and the basket cannot be read',
      async () => {
        const url = await site(() => ({ body: `${PAGE}<h2>Your cart</h2><p>See you soon.</p>` }));
        const [journey, agent] = journeyOn(`${url}/`, [CLAIM], {
          success: [{ url_contains: '/' }, { basket_has: { quantity: 1 } }],
        });
        const result = await runOnceWithTuning(journey, agent, options(), TUNING);
        expect(result.error?.startsWith(BASKET_NOT_READ)).toBe(true);
        return result;
      },
    ],
    [
      'the judge model does not answer within its limit for one call',
      async () => {
        const model = await site(() => null);
        const [journey, agent] = journeyOn(`${store.url}/f/none/`, [CLAIM], {
          success: [{ judge: 'Bought?' }],
        });
        return runOnceWithTuning(journey, agent, modelAt(model), { ...TUNING, judgeCallTimeoutMs: 2000 });
      },
    ],
    [
      'the judge model gives no clear yes or no',
      async () => {
        const model = await site(() => said({ content: 'Perhaps.' }));
        const [journey, agent] = journeyOn(`${store.url}/f/none/`, [CLAIM], {
          success: [{ url_contains: '/' }, { judge: 'Bought?' }],
        });
        return runOnceWithTuning(journey, agent, modelAt(model), TUNING);
      },
    ],
    [
      "the run's time is up and the judge model is still answering",
      async () => {
        const url = await site((path) => (path === '/hang' ? null : { body: PAGE }));
        const model = await site(() => null);
        const [journey, agent] = journeyOn(`${url}/`, [{ goto: '/hang' }], {
          success: [{ judge: 'Loaded?' }],
        });
        return runOnceWithTuning(journey, agent, modelAt(model), { stepTimeoutMs: 2000 });
      },
    ],
    [
      'the run is cancelled part-way through a step',
      async () => {
        const url = await site((path) => (path === '/hang' ? null : { body: PAGE }));
        const [journey, agent] = journeyOn(`${url}/`, [{ goto: '/hang' }]);
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 2500);
        return runOnceWithTuning(journey, agent, options({ signal: controller.signal }), TUNING);
      },
    ],
  ])('%s', async (_, run) => {
    await expectNoVerdict(await run());
  });

  test("the run's files cannot be written: what was a false success, with a cause and a fix, is none of those", async () => {
    const [journey, agent] = journeyOn(`${store.url}/f/none/`, [CLAIM], {
      success: [{ text_visible: 'Order confirmed' }],
    });
    // The same run with its files written: a false success, with its cause, its fix and its verdicts.
    const kept = await runOnceWithTuning(journey, agent, options(), TUNING);
    expect(kept).toMatchObject({ status: 'failed', false_success: true });
    expect(kept.cause).not.toBeNull();
    expect(kept.fix).not.toBeNull();
    expect(kept.checks.map((check) => check.passed)).toEqual([false]);

    // A folder stands where its trace file would go, so nothing can be written.
    const result = await runOnceWithTuning(
      journey,
      agent,
      options({
        onEvent: (event) => {
          if (event.type === 'run_started')
            mkdirSync(join(outDir, event.run_id, 'trace.json'), { recursive: true });
        },
      }),
      TUNING,
    );
    expect(result.error).toMatch(/^The run's files could not be written: /);
    expect(existsSync(join(outDir, result.run_id, 'result.json'))).toBe(false);
    await expectNoVerdict(result);
  });
});

describe('a basket that cannot be read does not excuse a run that failed anyway', () => {
  test.each<[string, ScriptedAction, Journey['success'], boolean]>([
    [
      'the agent did not say it was done',
      { finish: { success: false, message: 'The site would not let me in.' } },
      [{ basket_has: { quantity: 1 } }],
      false,
    ],
    ['another check failed', CLAIM, [{ url_contains: '/checkout' }, { basket_has: { quantity: 1 } }], true],
  ])('%s', async (_name, last, success, falseSuccess) => {
    const url = await site(() => ({ body: PAGE }));
    const [journey, agent] = journeyOn(`${url}/`, [last], { success });
    const result = await runOnceWithTuning(journey, agent, options(), TUNING);
    expect(result).toMatchObject({ status: 'failed', false_success: falseSuccess });
  });
});
