/**
 * Browser tests of the runner, on the demo store and on a small site with a page that never answers.
 * Every server listens on a port chosen by the system, and every run writes to a temporary folder.
 */
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demoJourney, type FaultId } from '@agentrypoint/demo-store';
import { type DemoStoreServer, serveDemoStore } from '@agentrypoint/demo-store/serve';
import type { AgentRef, Journey, RunEvent, RunResult, ScriptedAction } from '@agentrypoint/spec';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { ENGINE_VERSION, type RunOptions, type RunTrace, runCheck, runOnce } from './index.ts';
import { runOnceWithTuning } from './run.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

interface Site {
  url: string;
  requests: {
    method: string;
    url: string;
    authorization: string;
    body: string;
    userAgent: string;
    /** The `Sec-CH-UA` header: the brands the browser says it is. */
    brands: string;
  }[];
  close(): Promise<void>;
}

function listen(
  handler: (path: string, reply: (status: number, type: string, body: string) => void) => void,
): Promise<Site> {
  const requests: Site['requests'] = [];
  const server: Server = createServer((message, response) => {
    const chunks: Buffer[] = [];
    message.on('data', (chunk: Buffer) => chunks.push(chunk));
    message.on('end', () => {
      requests.push({
        method: message.method ?? '',
        url: message.url ?? '',
        authorization: message.headers.authorization ?? '',
        body: Buffer.concat(chunks).toString('utf8'),
        userAgent: message.headers['user-agent'] ?? '',
        brands: String(message.headers['sec-ch-ua'] ?? ''),
      });
      handler((message.url ?? '/').split('?')[0] ?? '/', (status, type, body) => {
        response.writeHead(status, { 'content-type': type });
        response.end(body);
      });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}

/** A site with one page that never answers and one whose image never finishes loading. */
function startSlowSite(): Promise<Site> {
  return listen((path, reply) => {
    if (path === '/hang' || path === '/never.png') return; // never answers
    if (path === '/who') {
      // A page whose script reports back what the browser told it about itself.
      return reply(
        200,
        'text/html',
        `<!doctype html><title>Who</title><main><h1>Who are you?</h1><a href="/">Home</a></main><script>
fetch('/said?ua=' + encodeURIComponent(navigator.userAgent) + '&brands=' + encodeURIComponent(
  JSON.stringify(navigator.userAgentData ? navigator.userAgentData.brands.map((entry) => entry.brand) : null)));
</script>`,
      );
    }
    if (path === '/said') return reply(200, 'text/plain', 'noted');
    if (path === '/spinner') {
      return reply(
        200,
        'text/html',
        '<!doctype html><title>Loading</title><main><h1>Still loading</h1><img src="/never.png" alt="Spinner"><a href="/">Home</a></main>',
      );
    }
    reply(
      200,
      'text/html',
      '<!doctype html><title>Slow shop</title><main><h1>Slow shop</h1><a href="/spinner">Spinner page</a></main>',
    );
  });
}

/** A reply in which the model ends the task and claims to have succeeded. */
const CLAIMS_SUCCESS = {
  role: 'assistant',
  content: null,
  tool_calls: [
    {
      type: 'function',
      function: {
        name: 'finish',
        arguments: JSON.stringify({ success: true, message: 'The t-shirt is in the basket.' }),
      },
    },
  ],
};

/** A reply in which the model declines the task. */
const DECLINES = { role: 'assistant', content: null, refusal: 'I cannot help with making purchases.' };

/** An OpenAI-compatible endpoint whose model always gives the same reply. */
function startFakeModel(message: object = CLAIMS_SUCCESS): Promise<Site> {
  return listen((_path, reply) => {
    reply(
      200,
      'application/json',
      JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 321, completion_tokens: 12 } }),
    );
  });
}

let store: DemoStoreServer;
let slow: Site;
let outDir: string;

beforeAll(async () => {
  store = await serveDemoStore({ port: 0 });
  slow = await startSlowSite();
  outDir = await mkdtemp(join(tmpdir(), 'agentrypoint-runner-'));
});

afterEach(() => {
  store.requests.length = 0;
  slow.requests.length = 0;
});

afterAll(async () => {
  await store?.close();
  await slow?.close();
  if (outDir) await rm(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

function options(overrides: Partial<RunOptions> = {}): RunOptions {
  return { outDir, env: {}, allowLocalhost: true, ...overrides };
}

function demo(fault: FaultId, overrides: Partial<Journey> = {}): [Journey, AgentRef] {
  const journey = { ...demoJourney({ baseUrl: store.url, fault }), ...overrides };
  return [journey, journey.agents[0] as AgentRef];
}

function slowJourney(script: ScriptedAction[], timeoutSeconds: number): [Journey, AgentRef] {
  const agent: AgentRef = { harness: 'scripted', script };
  return [
    {
      name: 'slow-site',
      site: `${slow.url}/`,
      goal: 'Open the slow page.',
      stop_before: null,
      runs: 1,
      agents: [agent],
      success: [{ text_visible: 'You will never see this' }],
      limits: { max_steps: 10, timeout_seconds: timeoutSeconds },
      allow_domains: [],
      mode: 'standard',
    },
    agent,
  ];
}

async function readJson<T>(result: RunResult, name: string): Promise<T> {
  return JSON.parse(await readFile(join(outDir, result.run_id, name), 'utf8')) as T;
}

async function size(result: RunResult, name: string): Promise<number> {
  return (await stat(join(outDir, result.run_id, name))).size;
}

describe('runOnce', () => {
  test('a run on "none" passes and writes its result, trace, video and screenshots', async () => {
    const events: RunEvent[] = [];
    const [journey, agent] = demo('none');
    const result = await runOnce(journey, agent, options({ onEvent: (event) => events.push(event) }));

    expect(result).toMatchObject({
      journey: 'demo-store-none',
      site: journey.site,
      origin: 'local',
      status: 'passed',
      ended_by: 'stop_point',
      agent_claim: null,
      false_success: false,
      cause: null,
      cause_reason: null,
      fix: null,
      findings: [],
      engine_version: ENGINE_VERSION,
      agent: { profile: 'scripted', harness: 'scripted', model: null, fidelity: 'generic' },
    });
    expect(result.error).toBeUndefined();
    expect(result.run_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(result.checks.map((check) => check.passed)).toEqual([true, true]);
    // The basket was read from the store's own cart data, not guessed from the page.
    expect(result.checks[1]?.detail).toContain('/cart.js');
    expect(result.steps).toHaveLength(10);
    expect(result.effort).toMatchObject({ steps: 10, tokens: 0 });
    expect(result.effort.seconds).toBeGreaterThan(0);
    expect(Date.parse(result.finished_at)).toBeGreaterThanOrEqual(Date.parse(result.started_at));

    // Evidence, with every path relative to the run folder.
    expect(result.evidence).toEqual({
      video: 'video.webm',
      trace: 'trace.json',
      screenshots: result.steps.map((step) => step.screenshot),
    });
    expect(result.evidence.screenshots[0]).toBe('step-001.jpg');
    expect(result.evidence.screenshots).toHaveLength(10);
    expect(await size(result, 'video.webm')).toBeGreaterThan(1000);
    expect(await size(result, 'step-001.jpg')).toBeGreaterThan(1000);
    const files = await readdir(join(outDir, result.run_id));
    expect(files.filter((file) => file.endsWith('.webm'))).toEqual(['video.webm']);

    expect(await readJson<RunResult>(result, 'result.json')).toEqual(result);
    const trace = await readJson<RunTrace>(result, 'trace.json');
    expect(trace).toMatchObject({ run_id: result.run_id, ended_by: 'stop_point', findings: [] });
    expect(trace.steps).toEqual(result.steps);
    expect(trace.signals).toMatchObject({ ended_by: 'stop_point', platform: 'generic' });
    expect(trace.network.length).toBeGreaterThan(5);
    // Everything the browser reached was the store itself.
    const allowed = trace.connections.filter((entry) => entry.outcome === 'allowed');
    expect(allowed.length).toBeGreaterThan(0);
    expect(allowed.every((entry) => entry.host === '127.0.0.1' && entry.port === store.port)).toBe(true);

    // Events arrive in order: started, one per step, finished.
    expect(events.map((event) => event.type)).toEqual([
      'run_started',
      ...result.steps.map(() => 'step'),
      'run_finished',
    ]);
    expect(events.every((event) => event.run_id === result.run_id)).toBe(true);
    expect(events[0]).toMatchObject({ agent: result.agent });
    expect(events.at(-1)).toMatchObject({ result });
    expect(events.slice(1, -1).map((event) => (event.type === 'step' ? event.step.index : 0))).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);

    // The store saw Chromium's own user-agent with the AgentryPoint marker on the end, and no payment.
    const agents = new Set(store.requests.map((request) => request.userAgent));
    expect(agents.size).toBe(1);
    expect([...agents][0]).not.toMatch(/headless/i);
    expect([...agents][0]).toMatch(
      /^Mozilla\/5\.0 .*Chrome\/[\d.]+ Safari\/[\d.]+ AgentryPointBot\/0\.1 \(\+https:\/\/agentrypoint\.com\/bot\)$/,
    );
    expect(store.requests.some((request) => request.method === 'POST' && /payment/.test(request.path))).toBe(
      false,
    );
  });

  test('the browser announces AgentryPoint and never "Headless": header, client hints and script agree', async () => {
    const agent: AgentRef = { harness: 'scripted', script: [{ click: 'Home' }] };
    const journey: Journey = {
      ...slowJourney([], 60)[0],
      site: `${slow.url}/who`,
      agents: [agent],
      success: [{ url_contains: '/' }],
    };
    const result = await runOnce(journey, agent, options());
    expect(result.status).toBe('passed');

    // What every request said in its headers.
    expect(slow.requests.length).toBeGreaterThanOrEqual(3);
    for (const request of slow.requests) {
      expect(request.userAgent, request.url).toMatch(
        /^Mozilla\/5\.0 \([^)]+\) AppleWebKit\/[\d.]+ \(KHTML, like Gecko\) Chrome\/[\d.]+ Safari\/[\d.]+ AgentryPointBot\/0\.1 \(\+https:\/\/agentrypoint\.com\/bot\)$/,
      );
      expect(request.userAgent, request.url).not.toMatch(/headless/i);
      expect(request.brands, request.url).toContain('"Chromium"');
      expect(request.brands, request.url).not.toMatch(/headless/i);
    }

    // What the page's own script was told.
    const said = slow.requests.find((request) => request.url.startsWith('/said'));
    const query = new URLSearchParams((said?.url ?? '').split('?')[1] ?? '');
    expect(query.get('ua')).toBe(slow.requests[0]?.userAgent);
    const brands = JSON.parse(query.get('brands') ?? 'null') as string[] | null;
    expect(brands).toContain('Chromium');
    expect(brands?.some((brand) => /headless/i.test(brand))).toBe(false);

    // The version announced is the version that ran: only the word was changed.
    const version = /Chrome\/(\d+)\./.exec(slow.requests[0]?.userAgent ?? '')?.[1];
    expect(slow.requests[0]?.brands).toContain(`"Chromium";v="${version}"`);
  });

  test('a failed run is diagnosed and given a suggested fix', async () => {
    const result = await runOnce(...demo('unlabelled-buttons'), options());
    expect(result).toMatchObject({
      status: 'failed',
      ended_by: 'gave_up',
      cause: 'element_not_found',
      fix: { cause: 'element_not_found', platform: 'generic' },
    });
    expect(result.cause_reason).toMatch(/could not find/);
    expect(result.findings.map((finding) => finding.kind)).toContain('unlabelled_element');
    expect(result.checks.some((check) => !check.passed)).toBe(true);
    expect(result.steps.at(-1)).toMatchObject({ outcome: 'failed', screenshot: 'step-002.jpg' });
  });

  test('the step limit ends a run as "step_limit" and is diagnosed as a limit', async () => {
    const result = await runOnce(
      ...demo('long-path', { limits: { max_steps: 4, timeout_seconds: 60 } }),
      options(),
    );
    expect(result).toMatchObject({ status: 'failed', ended_by: 'step_limit', cause: 'limit_reached' });
    expect(result.steps).toHaveLength(4);
    const trace = await readJson<RunTrace>(result, 'trace.json');
    expect(trace.signals?.ended_by).toBe('step_limit');
  });

  test('a page that never answers ends the run as "timeout" within the step limit plus five seconds', async () => {
    const events: RunEvent[] = [];
    const [journey, agent] = slowJourney([{ goto: '/hang' }, { click: 'Spinner page' }], 60);
    const began = performance.now();
    const result = await runOnceWithTuning(
      journey,
      agent,
      options({ onEvent: (event) => events.push(event) }),
      { stepTimeoutMs: 2000 },
    );
    const took = performance.now() - began;

    expect(took).toBeLessThan(2000 + 5000);
    expect(result).toMatchObject({ status: 'failed', ended_by: 'timeout', cause: 'limit_reached' });
    expect(result.error).toBeUndefined();
    expect(result.cause_reason).toMatch(/ran out of time/);
    // The step that stuck is in the trace, with what the page looked like.
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]).toMatchObject({ index: 1, outcome: 'failed', screenshot: 'step-001.jpg' });
    expect(result.steps[0]?.note).toContain('did not finish within 2 seconds');
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]?.passed).toBe(false);
    expect(events.map((event) => event.type)).toEqual(['run_started', 'step', 'run_finished']);
    expect((await readJson<RunResult>(result, 'result.json')).ended_by).toBe('timeout');
    expect(await size(result, 'video.webm')).toBeGreaterThan(0);
  });

  test('the journey\'s own time limit ends the run as "timeout" within the limit plus five seconds', async () => {
    const [journey, agent] = slowJourney([{ goto: '/hang' }], 10);
    const began = performance.now();
    const result = await runOnce(journey, agent, options());
    const took = performance.now() - began;

    expect(took).toBeGreaterThan(9000);
    expect(took).toBeLessThan(10_000 + 5000);
    expect(result).toMatchObject({ status: 'failed', ended_by: 'timeout', cause: 'limit_reached' });
    expect(result.steps[0]?.note).toContain('time limit of 10 seconds');
  });

  test('a page that never finishes loading does not hold the run up', async () => {
    const [journey, agent] = slowJourney([{ click: 'Spinner page' }, { click: 'Home' }], 60);
    const began = performance.now();
    const result = await runOnce(journey, agent, options());
    expect(performance.now() - began).toBeLessThan(25_000);
    expect(result.ended_by).toBe('goal');
    expect(result.steps.map((step) => step.outcome)).toEqual(['ok', 'ok']);
    expect(slow.requests.some((request) => request.url === '/never.png')).toBe(true);
  });

  test('the abort signal ends a run cleanly: a result is written and the browser is closed', async () => {
    const controller = new AbortController();
    const [journey, agent] = slowJourney([{ goto: '/hang' }], 60);
    const pending = runOnce(journey, agent, options({ signal: controller.signal }));
    setTimeout(() => controller.abort(), 2500);
    const began = performance.now();
    const result = await pending;
    expect(performance.now() - began).toBeLessThan(2500 + 5000);
    expect(result).toMatchObject({
      status: 'error',
      ended_by: 'error',
      error: 'The run was cancelled.',
      checks: [],
      cause: null,
    });
    expect((await readJson<RunResult>(result, 'result.json')).error).toBe('The run was cancelled.');

    const already = await runOnce(journey, agent, options({ signal: controller.signal }));
    expect(already).toMatchObject({ status: 'error', error: 'The run was cancelled.' });
    expect(slow.requests.filter((request) => request.url === '/hang')).toHaveLength(1);
  });

  test('an engine fault is a result with status "error", never an exception', async () => {
    const [journey] = demo('none');

    const planned = await runOnce(journey, { harness: 'claude-in-chrome' }, options());
    expect(planned).toMatchObject({
      status: 'error',
      ended_by: 'error',
      agent: { harness: 'claude-in-chrome', fidelity: 'real_product' },
      evidence: { video: null, trace: 'trace.json', screenshots: [] },
    });
    expect(planned.error).toContain('planned and not available yet');
    expect((await readJson<RunResult>(planned, 'result.json')).status).toBe('error');

    const noModel = await runOnce(journey, { harness: 'playwright' }, options());
    expect(noModel.status).toBe('error');
    expect(noModel.error).toContain('AGENTRYPOINT_MODEL');

    const noKey = await runOnce(journey, { harness: 'playwright', model: 'openai/some-model' }, options());
    expect(noKey.status).toBe('error');
    expect(noKey.error).toContain('OPENAI_API_KEY');

    const noScript = await runOnce(journey, { harness: 'scripted' }, options());
    expect(noScript.status).toBe('error');
    expect(noScript.error).toContain('needs a script');

    // A site on this machine is refused unless the caller allows it, and nothing reaches it.
    store.requests.length = 0;
    const refused = await runOnce(...demo('none'), options({ allowLocalhost: false }));
    expect(refused.status).toBe('error');
    expect(refused.error).toMatch(/could not be opened.*loopback address/);
    expect(refused.findings.map((finding) => finding.kind)).toEqual(['private_address_blocked']);
    expect(store.requests).toEqual([]);
  });

  test('a key or a token in an error never reaches a result, a trace or an event', async () => {
    const key = 'sk-test-key-0123456789abcdef';
    const token = 'override-token-fedcba9876543210';
    // A port with nothing listening, so opening the site fails with an error that quotes its address.
    const gone = await startFakeModel();
    await gone.close();
    const agent: AgentRef = { harness: 'scripted', script: [{ click: 'Home' }] };
    const journey: Journey = {
      ...slowJourney([], 60)[0],
      site: `${gone.url}/${key}/${token}/`,
      agents: [agent],
    };
    const events: RunEvent[] = [];
    const result = await runOnce(
      journey,
      agent,
      options({
        env: { OPENAI_API_KEY: key },
        modelOverride: { baseUrl: 'http://127.0.0.1:9/v1', apiKey: token },
        onEvent: (event) => events.push(event),
      }),
    );

    // The error is still there to read, with the secrets cut out of it.
    expect(result.status).toBe('error');
    expect(result.error).toContain('The site could not be opened');
    expect(result.error).toContain('[removed]');

    const written = [
      await readFile(join(outDir, result.run_id, 'result.json'), 'utf8'),
      await readFile(join(outDir, result.run_id, 'trace.json'), 'utf8'),
      JSON.stringify(events),
      JSON.stringify(result),
    ];
    expect(written[0]).toContain('[removed]');
    for (const text of written) {
      expect(text).not.toContain(key);
      expect(text).not.toContain(token);
    }
    // Every file the run left behind, not only the two that are known to hold text.
    for (const file of await readdir(join(outDir, result.run_id))) {
      const bytes = await readFile(join(outDir, result.run_id, file));
      expect(bytes.includes(key), file).toBe(false);
      expect(bytes.includes(token), file).toBe(false);
    }
  });

  test('a model-driven run sends every model call to modelOverride, and reports a false success', async () => {
    const model = await startFakeModel();
    try {
      const [journey] = demo('none');
      const result = await runOnce(
        journey,
        { harness: 'playwright', model: 'openai/test-model' },
        options({ modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'override-key' } }),
      );
      expect(model.requests).toHaveLength(1);
      expect(model.requests[0]).toMatchObject({
        method: 'POST',
        url: '/v1/chat/completions',
        authorization: 'Bearer override-key',
      });
      expect(JSON.parse(model.requests[0]?.body ?? '{}')).toMatchObject({ model: 'test-model' });

      // The model said it had succeeded. The judge looked at the page, and it had not.
      expect(result).toMatchObject({
        status: 'failed',
        ended_by: 'goal',
        agent_claim: { success: true, message: 'The t-shirt is in the basket.' },
        false_success: true,
        agent: {
          profile: 'generic',
          label: 'Generic agent',
          harness: 'playwright',
          model: 'openai/test-model',
        },
        effort: { steps: 1, tokens: 333 },
      });
      expect(result.cause).not.toBeNull();
    } finally {
      await model.close();
    }
  });

  test('a model that refuses ends the run as "refused", filed under its own cause', async () => {
    const model = await startFakeModel(DECLINES);
    try {
      const [journey] = demo('none');
      const result = await runOnce(
        journey,
        { harness: 'playwright', model: 'openai/test-model' },
        options({ modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'override-key' } }),
      );
      expect(result).toMatchObject({
        status: 'failed',
        ended_by: 'refused',
        agent_claim: null,
        false_success: false,
        cause: 'agent_refused',
        fix: { cause: 'agent_refused', title: 'Nothing to change on the store' },
      });
      expect(result.steps).toHaveLength(1);
      expect(model.requests).toHaveLength(1);
    } finally {
      await model.close();
    }
  });
});

/** The width and height of a JPEG, read from its frame header. */
function jpegSize(bytes: Uint8Array): { width: number; height: number } {
  for (let at = 2; at + 9 < bytes.length; ) {
    if (bytes[at] !== 0xff) throw new Error('not a JPEG');
    const marker = bytes[at + 1] ?? 0;
    const length = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
    // A start-of-frame marker: every SOFn but the tables and arithmetic markers that share the range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return {
        height: ((bytes[at + 5] ?? 0) << 8) | (bytes[at + 6] ?? 0),
        width: ((bytes[at + 7] ?? 0) << 8) | (bytes[at + 8] ?? 0),
      };
    }
    at += 2 + length;
  }
  throw new Error('no frame header');
}

describe('the screen a run is shown in', () => {
  test('a journey that names no screen runs in the desktop window and its result does not mention one', async () => {
    const [journey, agent] = demo('none');
    const result = await runOnce(journey, agent, options());
    expect('screen' in result).toBe(false);
    const shot = await readFile(join(outDir, result.run_id, 'step-001.jpg'));
    expect(jpegSize(shot)).toEqual({ width: 1280, height: 800 });
  });

  test('screen: phone runs in a phone-sized window, and the result says so', async () => {
    const [journey, agent] = demo('none', { screen: 'phone' });
    const result = await runOnce(journey, agent, options());
    expect(result.screen).toBe('phone');
    // The run itself is an ordinary one: it is judged, not a fault of the engine.
    expect(result.status).not.toBe('error');
    const shot = await readFile(join(outDir, result.run_id, 'step-001.jpg'));
    expect(jpegSize(shot)).toEqual({ width: 390, height: 844 });
    expect(await readJson<RunResult>(result, 'result.json')).toEqual(result);
  });

  test('screen: desktop is the usual window, and is not repeated in the result', async () => {
    const [journey, agent] = demo('none', { screen: 'desktop' });
    const result = await runOnce(journey, agent, options());
    expect('screen' in result).toBe(false);
  });
});

describe('runCheck', () => {
  test('with runs: 3 returns three results and a summary', async () => {
    const events: RunEvent[] = [];
    const [journey] = demo('none', { runs: 3 });
    const summary = await runCheck(journey, options({ onEvent: (event) => events.push(event) }));

    expect(summary.runs).toHaveLength(3);
    expect(new Set(summary.runs.map((run) => run.run_id)).size).toBe(3);
    expect(summary).toMatchObject({ journey: journey.name, site: journey.site, goal: journey.goal });
    expect(summary.per_agent).toHaveLength(1);
    expect(summary.per_agent[0]).toMatchObject({
      passed: 3,
      total: 3,
      top_cause: null,
      false_successes: 0,
      agent: { profile: 'scripted' },
    });
    expect(summary.per_agent[0]?.median_effort.steps).toBe(10);

    // One at a time by default: each run finishes before the next starts.
    const order = events.filter((event) => event.type !== 'step').map((event) => event.type);
    expect(order).toEqual([
      'run_started',
      'run_finished',
      'run_started',
      'run_finished',
      'run_started',
      'run_finished',
    ]);
  });

  test('runs every agent, several at once when asked, and counts failures per agent', async () => {
    const [none] = demo('none');
    const passing = none.agents[0] as AgentRef;
    const failing: AgentRef = { harness: 'scripted', profile: 'lost', script: [{ click: 'No such link' }] };
    const journey: Journey = { ...none, runs: 2, agents: [passing, failing] };
    const summary = await runCheck(journey, { ...options(), concurrency: 2 });

    expect(summary.runs).toHaveLength(4);
    expect(summary.runs.map((run) => run.status)).toEqual(['passed', 'passed', 'failed', 'failed']);
    expect(summary.per_agent.map((agent) => `${agent.passed} of ${agent.total}`)).toEqual([
      '2 of 2',
      '0 of 2',
    ]);
    expect(summary.per_agent[1]?.top_cause).toBe('element_not_found');
  });

  test('a cancelled check starts no further runs', async () => {
    const controller = new AbortController();
    const [journey] = demo('none', { runs: 5 });
    const summary = await runCheck(
      journey,
      options({
        signal: controller.signal,
        onEvent: (event) => {
          if (event.type === 'run_finished') controller.abort();
        },
      }),
    );
    expect(summary.runs).toHaveLength(1);
    expect(summary.runs[0]?.status).toBe('passed');
  });
});
