/**
 * What a run does when something will not finish: a model that is slow, checks that hang, a
 * browser that has to be closed. Each of these must end inside a stated time, leave no browser
 * behind, and be reported as what it was.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { demoJourney } from '@agentrypoint/demo-store';
import { type DemoStoreServer, serveDemoStore } from '@agentrypoint/demo-store/serve';
import {
  type AgentRef,
  type Journey,
  passRateText,
  type RunResult,
  type ScriptedAction,
  type SuccessCheck,
  summarise,
} from '@agentrypoint/spec';
import { chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  AGENT_MODEL_TOO_SLOW,
  JUDGE_NO_VERDICT,
  JUDGING_CAP_MS,
  judgeCallLimitMs,
  judgingAllowanceMs,
  killRunBrowsers,
  liveBrowserPids,
  PAGE_CHECKS_LIMIT_MS,
  RUN_OVERRUN_LIMIT_SECONDS,
  type RunOptions,
  type RunTrace,
  type RunTuning,
  runCheck,
  runOnce,
  runOnceWithTuning,
  runTimeBoundSeconds,
  tuningFromEnv,
} from './index.ts';
import { modelWasTooSlow } from './limits.ts';
import { browserPid, isAlive, killBrowser } from './processes.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

interface Site {
  url: string;
  requests: string[];
  close(): Promise<void>;
}

type Reply = { status?: number; type?: string; body: string; afterMs?: number } | null;

function listen(handler: (path: string, method: string) => Reply): Promise<Site> {
  const requests: string[] = [];
  const server: Server = createServer((message, response) => {
    message.resume();
    message.on('end', () => {
      requests.push(`${message.method} ${message.url}`);
      const reply = handler((message.url ?? '/').split('?')[0] ?? '/', message.method ?? 'GET');
      if (!reply) return; // never answers
      const send = (): void => {
        response.writeHead(reply.status ?? 200, {
          'content-type': reply.type ?? 'text/html; charset=utf-8',
          'access-control-allow-origin': '*',
        });
        response.end(reply.body);
      };
      if (reply.afterMs) setTimeout(send, reply.afterMs);
      else send();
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

const FINISH = JSON.stringify({
  choices: [
    {
      message: {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            type: 'function',
            function: { name: 'finish', arguments: '{"success":false,"message":"Stopping."}' },
          },
        ],
      },
    },
  ],
  usage: { prompt_tokens: 10, completion_tokens: 2 },
});

/** A model's reply to a question that wants a word, not a tool: what it said, or that it declined. */
const answer = (said: { content?: string; refusal?: string }): Reply => ({
  type: 'application/json',
  body: JSON.stringify({
    choices: [{ message: { role: 'assistant', content: null, ...said } }],
    usage: { prompt_tokens: 10, completion_tokens: 1 },
  }),
});

/** Nothing about the site: no verdict, no cause, no fix and no false success. */
const NO_VERDICT = {
  status: 'error',
  ended_by: 'error',
  checks: [],
  cause: null,
  cause_reason: null,
  fix: null,
  false_success: false,
} as const;

let store: DemoStoreServer;
let outDir: string;
const sites: Site[] = [];

async function site(handler: (path: string, method: string) => Reply): Promise<Site> {
  const started = await listen(handler);
  sites.push(started);
  return started;
}

beforeAll(async () => {
  store = await serveDemoStore({ port: 0 });
  outDir = await mkdtemp(join(tmpdir(), 'agentrypoint-bounds-'));
});

afterAll(async () => {
  await store?.close();
  for (const started of sites) await started.close();
  if (outDir) await rm(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const options = (overrides: Partial<RunOptions> = {}): RunOptions => ({
  outDir,
  env: {},
  allowLocalhost: true,
  ...overrides,
});

function journeyOn(url: string, script: ScriptedAction[], over: Partial<Journey> = {}): [Journey, AgentRef] {
  const agent: AgentRef = { harness: 'scripted', script };
  return [
    {
      name: 'bounds',
      site: url,
      goal: 'Find out what happens when something will not finish.',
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

const written = (result: RunResult, name: string): boolean => existsSync(join(outDir, result.run_id, name));

/** The processes that are this one or were started by it, and still exist. */
function stillRunning(pid: number): number[] {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process -Filter "ProcessId=${pid} OR ParentProcessId=${pid}" | ForEach-Object { $_.ProcessId }`,
        ],
        { encoding: 'utf8', timeout: 20_000, windowsHide: true },
      );
      return out.split(/\s+/).filter(Boolean).map(Number).filter(isAlive);
    }
    const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8', timeout: 20_000 });
    return out
      .split('\n')
      .map((line) => line.trim().split(/\s+/).map(Number))
      .filter(([own, parent, group]) => own === pid || parent === pid || group === pid)
      .map(([own]) => own ?? 0);
  } catch {
    return [];
  }
}

/**
 * The browser processes this test process has started that still exist. Found by asking the
 * system, not the runner, so a browser the runner lost track of is seen here too. Windows can go on
 * listing a process for a moment after it has ended, so each one listed is asked whether it is alive.
 */
function ownBrowsers(): number[] {
  const browser = /chrom|headless/i;
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid}" | ForEach-Object { "$($_.ProcessId) $($_.Name)" }`,
        ],
        { encoding: 'utf8', timeout: 20_000, windowsHide: true },
      );
      return out
        .split(/\r?\n/)
        .filter((line) => browser.test(line))
        .map((line) => Number(line.trim().split(' ')[0]))
        .filter(isAlive);
    }
    const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,comm='], { encoding: 'utf8', timeout: 20_000 });
    return out
      .split('\n')
      .map((line) => line.trim().split(/\s+/))
      .filter(([, parent, name]) => Number(parent) === process.pid && browser.test(name ?? ''))
      .map(([own]) => Number(own));
  } catch {
    return [];
  }
}

type OnBrowser = NonNullable<RunOptions['onBrowser']>;

/**
 * How long the processes a browser started may take to go after the browser itself has. On Windows
 * the run waits for the browser alone, and Chromium's own processes can outlive it a moment on a busy
 * machine. Elsewhere the run waits for the browser's whole process group, so none is given.
 */
const CHILDREN_MS = process.platform === 'win32' ? 2000 : 0;

/**
 * Run something and say what is left of the browsers it started: the ones the runner said it
 * started, and any other browser this process has that it did not have before, at the moment it
 * returns; and what those browsers started, once that has had `CHILDREN_MS` to go.
 */
async function browsersLeftBy<T>(
  work: (onBrowser: OnBrowser) => Promise<T>,
): Promise<{ result: T; started: number[]; left: number[] }> {
  const before = new Set(ownBrowsers());
  const started: number[] = [];
  const result = await work((info) => started.push(info.pid));
  // The run has returned. No browser it started may still exist, now, not a moment later.
  const left = new Set([...started.filter(isAlive), ...ownBrowsers().filter((pid) => !before.has(pid))]);
  // What a browser started may take a moment more, where the run waits for the browser alone.
  const children = (): number[] => started.flatMap((pid) => stillRunning(pid));
  let still = children();
  for (const ends = performance.now() + CHILDREN_MS; still.length > 0 && performance.now() < ends; ) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    still = children();
  }
  for (const pid of still) left.add(pid);
  return { result, started, left: [...left] };
}

describe('no browser is left behind', () => {
  test('after a run that ends normally', async () => {
    const journey = { ...demoJourney({ baseUrl: store.url, fault: 'none' }), stop_before: 'basket' as const };
    const { result, started, left } = await browsersLeftBy((onBrowser) =>
      runOnce(journey, journey.agents[0] as AgentRef, options({ onBrowser })),
    );
    expect(result.ended_by).toBe('stop_point');
    expect(started).toHaveLength(1);
    expect(left).toEqual([]);
    expect(liveBrowserPids()).toEqual([]);
  });

  test('after a run that runs out of time on a page that never answers', async () => {
    const slow = await site((path) =>
      path === '/hang' ? null : { body: '<!doctype html><title>Slow</title><h1>Slow</h1>' },
    );
    const [journey, agent] = journeyOn(`${slow.url}/`, [{ goto: '/hang' }]);
    const { result, started, left } = await browsersLeftBy((onBrowser) =>
      runOnceWithTuning(journey, agent, options({ onBrowser }), { stepTimeoutMs: 2000 }),
    );
    expect(result.ended_by).toBe('timeout');
    expect(started).toHaveLength(1);
    expect(left).toEqual([]);
    expect(liveBrowserPids()).toEqual([]);
  });

  test('after a run that is cancelled part-way through a step: it settles inside the bound, with its browser gone', async () => {
    const slow = await site((path) =>
      path === '/hang' ? null : { body: '<!doctype html><title>Slow</title><h1>Slow</h1>' },
    );
    const [journey, agent] = journeyOn(`${slow.url}/`, [{ goto: '/hang' }]);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 2500);
    const began = performance.now();
    const { result, started, left } = await browsersLeftBy((onBrowser) =>
      runOnce(journey, agent, options({ signal: controller.signal, onBrowser })),
    );
    expect(performance.now() - began).toBeLessThan(runTimeBoundSeconds(journey) * 1000);
    expect(result).toMatchObject({ status: 'error', error: 'The run was cancelled.' });
    expect(written(result, 'result.json')).toBe(true);
    expect(started).toHaveLength(1);
    expect(left).toEqual([]);
    expect(liveBrowserPids()).toEqual([]);
  });

  test('after a run that is cancelled while its browser is still starting: the browser is gone when the run returns', async () => {
    const [journey, agent] = journeyOn(`${store.url}/f/none/`, [{ click: 'Blue cotton t-shirt' }]);
    for (const afterMs of [0, 60, 150, 300]) {
      const controller = new AbortController();
      // Chromium takes a few hundred milliseconds to start. Each of these lands somewhere in that.
      setTimeout(() => controller.abort(), afterMs);
      const began = performance.now();
      const { result, started, left } = await browsersLeftBy((onBrowser) =>
        runOnce(journey, agent, options({ signal: controller.signal, onBrowser })),
      );
      expect(result, `${afterMs} ms`).toMatchObject({ status: 'error', error: 'The run was cancelled.' });
      expect(performance.now() - began, `${afterMs} ms`).toBeLessThan(runTimeBoundSeconds(journey) * 1000);
      // Not a moment later: the run waited for the start it had given up on, and closed what came of it.
      expect(left, `${afterMs} ms`).toEqual([]);
      expect(liveBrowserPids(), `${afterMs} ms`).toEqual([]);
      expect(started.length, `${afterMs} ms`).toBeLessThanOrEqual(1);
    }
  });

  test('a browser that takes too long to start is an engine fault, and is gone when the run returns', async () => {
    const [journey, agent] = journeyOn(`${store.url}/f/none/`, [{ click: 'Blue cotton t-shirt' }]);
    const began = performance.now();
    const { result, left } = await browsersLeftBy((onBrowser) =>
      runOnceWithTuning(journey, agent, options({ onBrowser }), {
        stepTimeoutMs: 30_000,
        launchTimeoutMs: 1,
      }),
    );
    expect(performance.now() - began).toBeLessThan(15_000);
    expect(result).toMatchObject({ status: 'error', ended_by: 'error', checks: [], cause: null });
    expect(result.error).toBe('Chromium did not start within 0 seconds.');
    expect(written(result, 'result.json')).toBe(true);
    expect(left).toEqual([]);
    expect(liveBrowserPids()).toEqual([]);
  });

  test('a cancelled check: when it returns, every run in it has settled and every browser it started is gone', async () => {
    const slow = await site((path) =>
      path === '/hang' ? null : { body: '<!doctype html><title>Slow</title><h1>Slow</h1>' },
    );
    const [journey] = journeyOn(`${slow.url}/`, [{ goto: '/hang' }], { runs: 4 });
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 3000);
    const { result, started, left } = await browsersLeftBy((onBrowser) =>
      runCheck(journey, { ...options({ signal: controller.signal, onBrowser }), concurrency: 2 }),
    );
    // Two runs were in flight. Both were ended, and the other two were never started.
    expect(result.runs.map((run) => run.error)).toEqual(['The run was cancelled.', 'The run was cancelled.']);
    expect(started).toHaveLength(2);
    expect(new Set(started).size).toBe(2);
    expect(left).toEqual([]);
    expect(liveBrowserPids()).toEqual([]);
  });

  test('a browser that will not close is ended by its process id, with everything it started', async () => {
    // What the runner does to a browser that is still there after it was asked to go.
    const browser = await chromium.launch();
    const pid = await browserPid(browser);
    expect(pid).not.toBeNull();
    if (pid === null) return;
    await (await browser.newPage()).goto('about:blank');
    // A browser is several processes: the one that was started and the ones it starts itself.
    expect(stillRunning(pid).length).toBeGreaterThan(1);
    const began = performance.now();
    killBrowser(pid);
    expect(performance.now() - began).toBeLessThan(1500 + 500);
    await expect.poll(() => isAlive(pid), { timeout: 3000 }).toBe(false);
    await expect.poll(() => stillRunning(pid), { timeout: 3000 }).toEqual([]);
    await browser.close().catch(() => undefined);
  });
});

describe("the caller is told which process is a run's browser", () => {
  const stuck = (): Promise<Site> =>
    site((path) => (path === '/hang' ? null : { body: '<!doctype html><title>Slow</title><h1>Slow</h1>' }));

  test('once for each run, with the id of a process that is alive during the run and gone after it', async () => {
    const journey = demoJourney({ baseUrl: store.url, fault: 'none' });
    const calls: { pid: number; alive: boolean; listed: boolean }[] = [];
    const result = await runOnce(
      journey,
      journey.agents[0] as AgentRef,
      options({
        onBrowser: (info) =>
          calls.push({
            pid: info.pid,
            alive: isAlive(info.pid),
            listed: liveBrowserPids().includes(info.pid),
          }),
      }),
    );
    expect(result.status).toBe('passed');
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call).toMatchObject({ alive: true, listed: true });
    expect(Number.isInteger(call?.pid) && (call?.pid ?? 0) > 0).toBe(true);
    // The run has returned: the process is gone, with everything it started.
    expect(isAlive(call?.pid ?? 0)).toBe(false);
    expect(stillRunning(call?.pid ?? 0)).toEqual([]);
  });

  test('the id is enough to end one stuck run without touching another', async () => {
    const slow = await stuck();
    const limits = { max_steps: 5, timeout_seconds: 20 };
    const [journey, agent] = journeyOn(`${slow.url}/`, [{ goto: '/hang?run=first' }], { limits });
    const [otherJourney, otherAgent] = journeyOn(`${slow.url}/`, [{ goto: '/hang?run=second' }], { limits });
    const mine: number[] = [];
    const others: number[] = [];
    // Each step waits up to 12 seconds, so the second run is still stuck long after the first one
    // has been ended and has returned.
    const tuning = { stepTimeoutMs: 12_000 };
    const first = runOnceWithTuning(
      journey,
      agent,
      options({ onBrowser: (info) => mine.push(info.pid) }),
      tuning,
    );
    const second = runOnceWithTuning(
      otherJourney,
      otherAgent,
      options({ onBrowser: (info) => others.push(info.pid) }),
      tuning,
    );
    await expect.poll(() => mine.length + others.length, { timeout: 20_000 }).toBe(2);
    // Both runs are stuck: each browser has asked for the page that never answers.
    await expect
      .poll(() => ['first', 'second'].every((run) => slow.requests.includes(`GET /hang?run=${run}`)), {
        timeout: 20_000,
      })
      .toBe(true);
    const [stuckPid = 0] = mine;
    const [otherPid = 0] = others;
    // A watchdog ends the first run's browser from outside. The second run's is left alone.
    killBrowser(stuckPid);
    await expect.poll(() => isAlive(stuckPid), { timeout: 3000 }).toBe(false);
    expect(isAlive(otherPid)).toBe(true);
    // The run whose browser was taken away comes back as an engine fault, not as an exception...
    const ended = await first;
    expect(ended).toMatchObject({ status: 'error', ended_by: 'error', cause: null });
    expect(written(ended, 'result.json')).toBe(true);
    // ...and the other one carries on to its own end, untouched.
    expect(isAlive(otherPid)).toBe(true);
    const carriedOn = await second;
    expect(carriedOn.ended_by).toBe('timeout');
    expect(carriedOn.error).toBeUndefined();
    expect(isAlive(otherPid)).toBe(false);
    expect(liveBrowserPids()).toEqual([]);
  });

  /**
   * A browser that is ended while its run is still starting: the run ends at once, as an engine
   * fault that says so, and does not wait for the journey's time limit. The cloud worker sorts this
   * fault as the browser failing by the words "browser closed", so they are pinned here.
   */
  const ENDED_WHILE_STARTING = { ...NO_VERDICT, error: 'The browser closed while the run was starting.' };

  test('a browser ended as soon as its id is known ends its run at once, with that said', async () => {
    const slow = await stuck();
    const [journey, agent] = journeyOn(`${slow.url}/`, [{ goto: '/hang' }], {
      limits: { max_steps: 5, timeout_seconds: 30 },
    });
    const pids: number[] = [];
    const began = performance.now();
    const result = await runOnceWithTuning(
      journey,
      agent,
      options({
        onBrowser: (info) => {
          pids.push(info.pid);
          killBrowser(info.pid);
        },
      }),
      { stepTimeoutMs: 20_000 },
    );
    expect(result).toMatchObject(ENDED_WHILE_STARTING);
    expect(result.error).toMatch(/browser (?:has been |was )?closed/);
    expect(result.steps).toEqual([]);
    expect(written(result, 'result.json')).toBe(true);
    // Its browser was gone: nothing was left to wait for, least of all the journey's 30 seconds.
    expect(performance.now() - began).toBeLessThan(10_000);
    expect(pids).toHaveLength(1);
    expect(isAlive(pids[0] ?? 0)).toBe(false);
    expect(liveBrowserPids()).toEqual([]);
  });

  test('a browser ended while the site is first opening is the same fault, at once', async () => {
    const slow = await stuck();
    // The site's own address never answers, so the run is still opening it, before its first step.
    const [journey, agent] = journeyOn(`${slow.url}/hang`, [{ goto: '/' }], {
      limits: { max_steps: 5, timeout_seconds: 30 },
    });
    const pids: number[] = [];
    const running = runOnceWithTuning(journey, agent, options({ onBrowser: (info) => pids.push(info.pid) }), {
      stepTimeoutMs: 20_000,
    });
    await expect.poll(() => slow.requests.includes('GET /hang'), { timeout: 20_000 }).toBe(true);
    const killedAt = performance.now();
    killBrowser(pids[0] ?? 0);
    const result = await running;
    expect(result).toMatchObject(ENDED_WHILE_STARTING);
    expect(result.steps).toEqual([]);
    expect(performance.now() - killedAt).toBeLessThan(10_000);
    expect(liveBrowserPids()).toEqual([]);
  });

  test('a callback that throws does not fail the run', async () => {
    const journey = demoJourney({ baseUrl: store.url, fault: 'none' });
    let called = 0;
    const result = await runOnce(
      journey,
      journey.agents[0] as AgentRef,
      options({
        onBrowser: () => {
          called++;
          throw new Error('the watchdog is broken');
        },
      }),
    );
    expect(called).toBe(1);
    expect(result).toMatchObject({ status: 'passed', ended_by: 'stop_point' });
    expect(result.error).toBeUndefined();
  });

  test('a run that starts no browser never calls it', async () => {
    const journey = demoJourney({ baseUrl: store.url, fault: 'none' });
    let called = 0;
    const onBrowser = (): void => {
      called++;
    };
    // No model is configured, a harness that is not built yet, and a run cancelled before it began.
    const noModel = await runOnce(journey, { harness: 'playwright' }, options({ onBrowser }));
    const planned = await runOnce(journey, { harness: 'claude-in-chrome' }, options({ onBrowser }));
    const cancelled = await runOnce(
      journey,
      journey.agents[0] as AgentRef,
      options({ onBrowser, signal: AbortSignal.abort() }),
    );
    for (const result of [noModel, planned, cancelled]) expect(result.status).toBe('error');
    expect(called).toBe(0);
  });
});

describe("a signal is the caller's to answer", () => {
  test('a run adds no signal handler of its own while its browser is up', async () => {
    // The browser library, left to its defaults, listens for these itself and ends the whole
    // process on the first one, before a run has written anything.
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    const listeners = (): number[] => signals.map((signal) => process.listenerCount(signal));
    const before = listeners();
    let during: number[] = [];
    const journey = { ...demoJourney({ baseUrl: store.url, fault: 'none' }), stop_before: 'basket' as const };
    const result = await runOnce(
      journey,
      journey.agents[0] as AgentRef,
      options({
        onBrowser: () => {
          during = listeners();
        },
      }),
    );
    expect(result.ended_by).toBe('stop_point');
    expect(during).toHaveLength(3);
    expect(during).toEqual(before);
  });

  test('killRunBrowsers ends every browser the engine has running, and each run still returns a result', async () => {
    const slow = await site((path) =>
      path === '/hang' ? null : { body: '<!doctype html><title>Slow</title><h1>Slow</h1>' },
    );
    const [journey, agent] = journeyOn(`${slow.url}/`, [{ goto: '/hang' }], {
      limits: { max_steps: 5, timeout_seconds: 20 },
    });
    const pids: number[] = [];
    const tuning = { stepTimeoutMs: 6000 };
    const runs = [1, 2].map(() =>
      runOnceWithTuning(journey, agent, options({ onBrowser: (info) => pids.push(info.pid) }), tuning),
    );
    await expect.poll(() => pids.length, { timeout: 20_000 }).toBe(2);
    expect(pids.every(isAlive)).toBe(true);

    killRunBrowsers();
    await expect.poll(() => pids.filter(isAlive), { timeout: 3000 }).toEqual([]);
    expect(liveBrowserPids()).toEqual([]);
    for (const result of await Promise.all(runs)) {
      expect(result).toMatchObject({ status: 'error', ended_by: 'error', cause: null });
      expect(written(result, 'result.json')).toBe(true);
    }
    expect(pids.flatMap((pid) => stillRunning(pid))).toEqual([]);
  });
});

describe('what ran out of time decides what the run is', () => {
  test('a model that answers after the step limit is an engine fault, not a failed run on the shop', async () => {
    const model = await site(() => ({ type: 'application/json', body: FINISH, afterMs: 5000 }));
    const journey = demoJourney({ baseUrl: store.url, fault: 'none' });
    const began = performance.now();
    const result = await runOnceWithTuning(
      journey,
      { harness: 'playwright', model: 'openai/slow-model' },
      options({ modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' } }),
      { stepTimeoutMs: 2000 },
    );
    expect(performance.now() - began).toBeLessThan(2000 + 5000);
    // The page had loaded and was waiting. Nothing here is a finding about the shop.
    expect(result).toMatchObject({
      status: 'error',
      ended_by: 'error',
      checks: [],
      cause: null,
      cause_reason: null,
      fix: null,
      false_success: false,
    });
    // It opens with the sentence a caller sorts on, and what is fixed comes before the model's name.
    expect(AGENT_MODEL_TOO_SLOW).toBe("The agent's model did not answer within the step limit.");
    expect(result.error).toBe(
      `${AGENT_MODEL_TOO_SLOW} This is not a result about the site. A slower model needs a longer limit: set AGENTRYPOINT_STEP_TIMEOUT_SECONDS. The run was stopped after 2 seconds waiting for openai/slow-model.`,
    );
    expect(result.cause).not.toBe('limit_reached');
    expect(written(result, 'result.json')).toBe(true);
    expect(written(result, 'trace.json')).toBe(true);
    expect(model.requests).toHaveLength(1);
  });

  test("the journey's own time limit passing while the model is answering, inside the step limit, is a time-out, and the run is counted", async () => {
    // The step limit is far away; the journey's limit is not. The model is answering, but no call
    // has taken longer than a step may: the journey ran out of time, which is a result.
    const model = await site(() => ({ type: 'application/json', body: FINISH, afterMs: 20_000 }));
    const journey: Journey = {
      ...demoJourney({ baseUrl: store.url, fault: 'none' }),
      limits: { max_steps: 10, timeout_seconds: 6 },
    };
    const began = performance.now();
    const result = await runOnceWithTuning(
      journey,
      { harness: 'playwright', model: 'openai/slow-model' },
      options({ modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' } }),
      { stepTimeoutMs: 60_000 },
    );
    expect(performance.now() - began).toBeLessThan(20_000);
    expect(result).toMatchObject({ status: 'failed', ended_by: 'timeout', cause: 'limit_reached' });
    expect(result.error).toBeUndefined();
    expect(result.fix?.cause).toBe('limit_reached');
    expect(result.steps.at(-1)?.note).toBe(
      "The journey's time limit of 6 seconds passed during this step, so the run was stopped.",
    );
    expect(written(result, 'result.json')).toBe(true);

    // It counts. Two passes and three such time-outs are "2 of 5", not "2 of 2".
    const pass: RunResult = {
      ...result,
      status: 'passed',
      ended_by: 'goal',
      cause: null,
      cause_reason: null,
      fix: null,
    };
    const agent = summarise(journey, [pass, pass, result, result, result]).per_agent[0];
    expect(agent).toMatchObject({ passed: 2, total: 5, not_completed: 0, top_cause: 'limit_reached' });
    expect(passRateText(agent?.passed ?? 0, agent?.total ?? 0)).toBe('2 of 5 passed');
  });

  test("the step's own limit running out on the agent's model makes the model the slow part, however long the call had taken", () => {
    // The step limit ended it: the call ran the whole of it, less the look at the page before it.
    expect(modelWasTooSlow('step_timeout', 2000, 2000)).toBe(true);
    expect(modelWasTooSlow('step_timeout', 1700, 2000)).toBe(true);
    // The journey's limit ended it, with the call still inside the step limit: a time-out.
    expect(modelWasTooSlow('run_timeout', 1999, 2000)).toBe(false);
    expect(modelWasTooSlow('run_timeout', 0, 2000)).toBe(false);
    // The journey's limit ended it, but the call had already run as long as a step may.
    expect(modelWasTooSlow('run_timeout', 2000, 2000)).toBe(true);
    expect(modelWasTooSlow('run_timeout', 5000, 2000)).toBe(true);
  });

  test("the journey's own time limit passing while the page is the slow part is still a timeout", async () => {
    const slow = await site((path) =>
      path === '/hang'
        ? null
        : { body: '<!doctype html><title>Slow</title><main><h1>Slow</h1><a href="/hang">Next</a></main>' },
    );
    const model = await site(() => ({
      type: 'application/json',
      body: JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ type: 'function', function: { name: 'goto', arguments: '{"url":"/hang"}' } }],
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      }),
    }));
    const [journey] = journeyOn(`${slow.url}/`, [], {
      success: [{ text_visible: 'A page that never came' }],
      limits: { max_steps: 10, timeout_seconds: 6 },
    });
    const result = await runOnceWithTuning(
      journey,
      { harness: 'playwright', model: 'openai/quick-model' },
      options({ modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' } }),
      { stepTimeoutMs: 60_000 },
    );
    expect(result).toMatchObject({ status: 'failed', ended_by: 'timeout', cause: 'limit_reached' });
    expect(result.error).toBeUndefined();
    expect(result.steps.at(-1)?.note).toBe(
      "The journey's time limit of 6 seconds passed during this step, so the run was stopped.",
    );
  });

  test('a page that does not answer, with the same model agent, is still a timeout: that is about the shop', async () => {
    let calls = 0;
    const slow = await site((path) =>
      path === '/hang'
        ? null
        : { body: '<!doctype html><title>Slow</title><main><h1>Slow</h1><a href="/hang">Next</a></main>' },
    );
    // The model answers at once: it asks for a page that never comes.
    const model = await site(() => {
      calls++;
      return {
        type: 'application/json',
        body: JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [{ type: 'function', function: { name: 'goto', arguments: '{"url":"/hang"}' } }],
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 2 },
        }),
      };
    });
    const [journey] = journeyOn(`${slow.url}/`, [], {
      success: [{ text_visible: 'A page that never came' }],
    });
    const result = await runOnceWithTuning(
      journey,
      { harness: 'playwright', model: 'openai/quick-model' },
      options({ modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' } }),
      { stepTimeoutMs: 2000 },
    );
    expect(calls).toBe(1);
    expect(result).toMatchObject({ status: 'failed', ended_by: 'timeout', cause: 'limit_reached' });
    expect(result.error).toBeUndefined();
  });

  test('a judge model that does not answer within its limit for one call is an engine fault: an error run with no cause and no fix', async () => {
    // A model that never answers the judge's question.
    const model = await site(() => null);
    const journey: Journey = {
      ...demoJourney({ baseUrl: store.url, fault: 'none' }),
      stop_before: 'basket',
      success: [{ judge: 'Is a blue t-shirt in the basket?' }],
    };
    const tuning = { stepTimeoutMs: 30_000, judgeCallTimeoutMs: 2000 };
    const began = performance.now();
    const result = await runOnceWithTuning(
      journey,
      journey.agents[0] as AgentRef,
      options({
        env: { AGENTRYPOINT_MODEL: 'openai/judge' },
        modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' },
      }),
      tuning,
    );
    const took = performance.now() - began;

    expect(result).toMatchObject({
      status: 'error',
      ended_by: 'error',
      checks: [],
      cause: null,
      cause_reason: null,
      fix: null,
    });
    // The model was answering when its limit ran out: the sentence says so, in words a caller can sort on.
    expect(result.error).toBe(
      `${JUDGE_NO_VERDICT} openai/judge did not answer within 2 seconds. This is not a result about the site.`,
    );
    // The agent's part is still on record: the run reached the basket.
    expect(result.steps.length).toBeGreaterThan(0);
    expect(written(result, 'result.json')).toBe(true);
    expect(took).toBeLessThan(runTimeBoundSeconds(journey, tuning) * 1000);
  });

  test('page checks that hang fail as checks, inside the limit for the page checks: the page was the slow part', async () => {
    const shop = await site((path) =>
      path === '/cart.js'
        ? null
        : { body: '<!doctype html><title>Shop</title><main><h1>Shop</h1><a href="/">Home</a></main>' },
    );
    const [journey, agent] = journeyOn(`${shop.url}/`, [{ click: 'Home' }], {
      success: [{ basket_has: { text: 'shirt' } }],
    });
    const result = await runOnceWithTuning(journey, agent, options(), {
      stepTimeoutMs: 30_000,
      pageChecksTimeoutMs: 2000,
    });
    expect(result).toMatchObject({
      status: 'failed',
      checks: [
        { passed: false, detail: 'The check could not run: the page checks took longer than 2 seconds.' },
      ],
    });
    expect(result.error).toBeUndefined();
  });

  test('two judge checks of about 20 seconds each pass when the step limit is raised: each call has the step limit', async () => {
    const yes = answer({ content: 'YES' }) as NonNullable<Reply>;
    const model = await site(() => ({ ...yes, afterMs: 20_000 }));
    const [journey, agent] = journeyOn(`${store.url}/f/none/`, [{ click: 'Blue cotton t-shirt' }], {
      success: [{ judge: 'Is this a product page?' }, { judge: 'Is the product a t-shirt?' }],
    });
    const tuning = tuningFromEnv({ AGENTRYPOINT_STEP_TIMEOUT_SECONDS: '45' });
    // The checks' allowance grows with the step limit and with the number of judge checks.
    expect(judgeCallLimitMs(tuning)).toBe(45_000);
    expect(judgingAllowanceMs(journey, tuning)).toBe(2 * 45_000 + PAGE_CHECKS_LIMIT_MS);
    const began = performance.now();
    const result = await runOnceWithTuning(
      journey,
      agent,
      options({
        env: { AGENTRYPOINT_MODEL: 'openai/judge' },
        modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' },
      }),
      tuning,
    );
    expect(performance.now() - began).toBeGreaterThan(40_000);
    expect(result).toMatchObject({
      status: 'passed',
      checks: [{ passed: true }, { passed: true }],
    });
    expect(model.requests).toHaveLength(2);
  });
});

describe('a judge model that gives no clear yes or no: the run has no result', () => {
  // The agent says it succeeded. Were the judge's silence a failed check, this would read as a
  // false success, with a cause and a fix against the shop.
  const claimed = (): [Journey, AgentRef] =>
    journeyOn(
      `${store.url}/f/none/`,
      [{ finish: { success: true, message: 'The blue t-shirt is in the basket.' } }],
      { success: [{ url_contains: '/f/none/' }, { judge: 'Is a blue t-shirt in the basket?' }] },
    );

  const NOT_THE_SITE = 'This is not a result about the site.';
  test.each<[string, Record<string, string>, string]>([
    [
      'no model is named for it',
      {},
      `No model is configured for judge checks: set AGENTRYPOINT_MODEL to a provider and model, or name a model for the agent. ${NOT_THE_SITE}`,
    ],
    [
      'the model named for it cannot be set up',
      { AGENTRYPOINT_MODEL: 'nosuch/judge' },
      `The judge's model could not be set up. ${NOT_THE_SITE} Unknown model provider "nosuch".`,
    ],
  ])('a journey with a judge check is refused before the browser starts when %s', async (_, env, said) => {
    const browsers: number[] = [];
    const [journey, agent] = claimed();
    const result = await runOnce(
      journey,
      agent,
      options({ env, onBrowser: ({ pid }) => browsers.push(pid) }),
    );
    expect(result).toMatchObject({ ...NO_VERDICT, agent_claim: null, steps: [] });
    expect(result.error?.startsWith(`${JUDGE_NO_VERDICT} ${said}`)).toBe(true);
    // No browser was started for a run that could not be judged.
    expect(browsers).toEqual([]);
    expect(written(result, 'result.json')).toBe(true);
  });

  test.each<[string, Reply, string]>([
    [
      'the call to the model fails (the proxy says 429): what the provider said comes last',
      { status: 429, type: 'application/json', body: '{"error":"token_budget_exceeded"}' },
      `The call to openai/judge failed. ${NOT_THE_SITE} The openai request failed with status 429.`,
    ],
    [
      'the call to the model is refused (401): the key was rejected',
      { status: 401, type: 'application/json', body: '{"error":{"message":"PROVIDER-TEXT"}}' },
      `The call to openai/judge failed. ${NOT_THE_SITE} The openai provider rejected the key.`,
    ],
    [
      'the call to the model is refused (403): a sentence true whatever the reason, and nothing the provider said',
      {
        status: 403,
        type: 'application/json',
        body: '{"errors":[{"message":"PROVIDER-TEXT not on your plan","code":5035}]}',
      },
      `The call to openai/judge failed. ${NOT_THE_SITE} The openai provider refused the request (HTTP 403): the key may lack permission for this model, or the account's plan may not include it.`,
    ],
    [
      'the model declines',
      answer({ refusal: 'I cannot help with that.' }),
      `openai/judge declined to answer. ${NOT_THE_SITE}`,
    ],
    [
      'the model answers something else',
      answer({ content: 'Perhaps.' }),
      `openai/judge gave no clear yes or no. ${NOT_THE_SITE}`,
    ],
  ])('%s', async (_, reply, said) => {
    const model = await site(() => reply);
    const [journey, agent] = claimed();
    const result = await runOnce(
      journey,
      agent,
      options({
        env: { AGENTRYPOINT_MODEL: 'openai/judge' },
        modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' },
      }),
    );
    expect(result).toMatchObject({ ...NO_VERDICT, agent_claim: { success: true } });
    expect(result.error).toBe(`${JUDGE_NO_VERDICT} ${said}`);
    expect(written(result, 'result.json')).toBe(true);
  });
});

describe('the checks of a run whose time is up', () => {
  /**
   * The agent asks for a page that never comes, and the step's limit ends the run: its time is up.
   * The page still answers, so its checks are made, inside the checks' allowance.
   */
  async function late(
    success: SuccessCheck[],
    judge: Reply,
    tuning: Partial<RunTuning> = {},
  ): Promise<{ result: RunResult; asked: number }> {
    const shop = await site((path) =>
      path === '/hang' || path === '/cart.js'
        ? null
        : { body: '<!doctype html><title>Shop</title><main><h1>Shop</h1><a href="/hang">Next</a></main>' },
    );
    const model = await site(() => judge);
    const [journey, agent] = journeyOn(`${shop.url}/`, [{ goto: '/hang' }], { success });
    const result = await runOnceWithTuning(
      journey,
      agent,
      options({
        env: { AGENTRYPOINT_MODEL: 'openai/judge' },
        modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' },
      }),
      { stepTimeoutMs: 2000, ...tuning },
    );
    return { result, asked: model.requests.length };
  }

  test('a judge model still answering past its limit for one call is an engine fault, not a check that ran out of time', async () => {
    const { result, asked } = await late([{ judge: 'Did the next page load?' }], null);
    expect(asked).toBe(1);
    expect(result).toMatchObject(NO_VERDICT);
    // The call limit is the step limit: two seconds here.
    expect(result.error).toBe(
      `${JUDGE_NO_VERDICT} openai/judge did not answer within 2 seconds. This is not a result about the site.`,
    );
    // The step that used up the time is still on record.
    expect(result.steps.at(-1)?.note).toBe(
      'The step did not finish within 2 seconds, so the run was stopped.',
    );
  });

  test('a page check that takes longer than the page checks may still fails: the page was the slow part', async () => {
    const { result, asked } = await late([{ basket_has: { text: 'shirt' } }], answer({ content: 'YES' }), {
      pageChecksTimeoutMs: 2000,
    });
    expect(asked).toBe(0);
    expect(result).toMatchObject({
      status: 'failed',
      ended_by: 'timeout',
      checks: [
        { passed: false, detail: 'The check could not run: the page checks took longer than 2 seconds.' },
      ],
    });
    expect(result.error).toBeUndefined();
  });

  test('a judge model that answers in time gives its real verdict', async () => {
    const { result, asked } = await late([{ judge: 'Did the next page load?' }], answer({ content: 'NO' }));
    expect(asked).toBe(1);
    expect(result).toMatchObject({
      status: 'failed',
      ended_by: 'timeout',
      checks: [{ passed: false, detail: 'The model answered no.' }],
    });
    expect(result.error).toBeUndefined();
  });

  test('a judge model that answers in time but not with a yes or no is an engine fault here too', async () => {
    const { result, asked } = await late(
      [{ judge: 'Did the next page load?' }],
      answer({ content: 'Unsure' }),
    );
    expect(asked).toBe(1);
    expect(result).toMatchObject(NO_VERDICT);
    expect(result.error).toBe(
      `${JUDGE_NO_VERDICT} openai/judge gave no clear yes or no. This is not a result about the site.`,
    );
  });
});

describe('the one hard bound on how long a run can take', () => {
  test("is the journey time limit plus the checks' allowance and closing", () => {
    const judges = (n: number): SuccessCheck[] =>
      Array.from({ length: n }, (_, i) => ({ judge: `Question ${i}?` }));
    // Page checks only: 20 seconds for them, and 14.5 for closing.
    const [journey] = journeyOn('https://shop.example/', []);
    expect(runTimeBoundSeconds(journey)).toBe(60 + 35);
    // One judge check, at the usual limits: the documented overrun.
    expect(RUN_OVERRUN_LIMIT_SECONDS).toBe(65);
    expect(runTimeBoundSeconds({ ...journey, success: judges(1) })).toBe(60 + RUN_OVERRUN_LIMIT_SECONDS);
    expect(runTimeBoundSeconds({ limits: { max_steps: 5, timeout_seconds: 1800 }, success: judges(1) })).toBe(
      1800 + 65,
    );
    // Each judge check adds one call limit, which follows the step limit.
    expect(runTimeBoundSeconds({ ...journey, success: judges(2) })).toBe(60 + 95);
    const raised = tuningFromEnv({ AGENTRYPOINT_STEP_TIMEOUT_SECONDS: '120' });
    expect(runTimeBoundSeconds({ ...journey, success: judges(2) }, raised)).toBe(60 + 275);
    // However many there are, the checks get no more than the cap.
    expect(JUDGING_CAP_MS).toBe(15 * 60_000);
    expect(judgingAllowanceMs({ success: judges(40) })).toBe(JUDGING_CAP_MS);
    expect(runTimeBoundSeconds({ ...journey, success: judges(40) })).toBe(60 + 915);
    // One call at the longest step limit the engine takes still fits under the cap.
    const longest = tuningFromEnv({ AGENTRYPOINT_STEP_TIMEOUT_SECONDS: '600' });
    expect(judgingAllowanceMs({ success: judges(1) }, longest)).toBe(600_000 + PAGE_CHECKS_LIMIT_MS);
    // Shorter limits give a shorter bound, never a longer one.
    expect(
      runTimeBoundSeconds(
        { ...journey, success: judges(1) },
        { stepTimeoutMs: 1000, pageChecksTimeoutMs: 2000 },
      ),
    ).toBeLessThan(60 + 65);
  });

  test('an agent that finishes early leaves its checks until the deadline plus their allowance, not a fresh window', async () => {
    // The agent claims success at once; the judge model never answers. Scaled down: an 8-second
    // journey, and two seconds of allowance after it.
    const model = await site(() => null);
    const [journey, agent] = journeyOn(
      `${store.url}/f/none/`,
      [{ finish: { success: true, message: 'Done.' } }],
      { success: [{ judge: 'Is a t-shirt in the basket?' }], limits: { max_steps: 5, timeout_seconds: 8 } },
    );
    const tuning: RunTuning = { stepTimeoutMs: 30_000, pageChecksTimeoutMs: 1000, judgingCapMs: 2000 };
    const began = performance.now();
    const result = await runOnceWithTuning(
      journey,
      agent,
      options({
        env: { AGENTRYPOINT_MODEL: 'openai/judge' },
        modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' },
      }),
      tuning,
    );
    const took = performance.now() - began;
    expect(took).toBeGreaterThan(8000 + 2000);
    expect(took).toBeLessThan(runTimeBoundSeconds(journey, tuning) * 1000);
    // The model was inside its own limit: the run ran out of time, and the claim it never got to
    // test is not called false.
    expect(result).toMatchObject({
      status: 'failed',
      ended_by: 'timeout',
      agent_claim: { success: true },
      false_success: false,
      checks: [{ passed: false, detail: 'The run ran out of time before this check could be made.' }],
    });
  });

  test('on the late path the checks end at the deadline plus their allowance, with the wrap-up counted in it', async () => {
    // The page never answers, so the journey's own limit (6 seconds) ends the step. The run then
    // frees the page, takes a last screenshot and asks a judge model that never answers. Scaled
    // down: three seconds of allowance after the deadline, for all of that together.
    const slow = await site((path) =>
      path === '/hang'
        ? null
        : { body: '<!doctype html><title>Shop</title><main><h1>Shop</h1><a href="/hang">Next</a></main>' },
    );
    const model = await site(() => null);
    const [journey, agent] = journeyOn(`${slow.url}/`, [{ goto: '/hang' }], {
      success: [{ judge: 'Did the next page load?' }],
      limits: { max_steps: 5, timeout_seconds: 6 },
    });
    const tuning: RunTuning = { stepTimeoutMs: 30_000, pageChecksTimeoutMs: 1000, judgingCapMs: 3000 };
    expect(judgingAllowanceMs(journey, tuning)).toBe(3000);
    const began = performance.now();
    const result = await runOnceWithTuning(
      journey,
      agent,
      options({
        env: { AGENTRYPOINT_MODEL: 'openai/judge' },
        modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' },
      }),
      tuning,
    );
    const took = performance.now() - began;
    // The judge was asked after the deadline...
    expect(model.requests).toHaveLength(1);
    expect(result.steps.at(-1)?.note).toBe(
      "The journey's time limit of 6 seconds passed during this step, so the run was stopped.",
    );
    expect(result.steps.at(-1)?.screenshot).toBeDefined();
    // ...and the checks were cut at the deadline plus three seconds, not three seconds after the
    // wrap-up. Its model was still inside its own limit, so the run ran out of time: a result.
    expect(took).toBeGreaterThan(6000 + 3000);
    expect(took).toBeLessThan(runTimeBoundSeconds(journey, tuning) * 1000);
    expect(result).toMatchObject({
      status: 'failed',
      ended_by: 'timeout',
      cause: 'limit_reached',
      checks: [{ passed: false, detail: 'The run ran out of time before this check could be made.' }],
    });
    expect(result.error).toBeUndefined();
  });

  test('a run that uses nearly all its time and then has slow checks still ends inside it', async () => {
    // The page takes five of the journey's ten seconds. Then the checks hang for six more.
    const slow = await site((path) =>
      path === '/delayed'
        ? { body: '<!doctype html><title>Late</title><h1>Late</h1>', afterMs: 5000 }
        : {
            body: '<!doctype html><title>Shop</title><main><h1>Shop</h1><a href="/delayed">Slow page</a></main>',
          },
    );
    const model = await site(() => null);
    const [journey, agent] = journeyOn(`${slow.url}/`, [{ goto: '/delayed' }], {
      success: [{ judge: 'Did the page load?' }],
      limits: { max_steps: 5, timeout_seconds: 10 },
    });
    const tuning = { stepTimeoutMs: 30_000, judgeCallTimeoutMs: 6000 };
    const began = performance.now();
    const result = await runOnceWithTuning(
      journey,
      agent,
      options({
        env: { AGENTRYPOINT_MODEL: 'openai/judge' },
        modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' },
      }),
      tuning,
    );
    const took = performance.now() - began;

    // It went past the journey's own limit, because judging comes on top of it...
    expect(took).toBeGreaterThan(10_000);
    // ...and it ended inside the stated bound, with the checks cut off at their limit.
    expect(took).toBeLessThan(runTimeBoundSeconds(journey, tuning) * 1000);
    expect(result.status).toBe('error');
    expect(result.error).toContain('openai/judge did not answer within 6 seconds.');
    expect(result.steps.map((step) => step.outcome)).toEqual(['ok']);
  });
});

describe('the harness stays on the page until the run is closed', () => {
  test('a request the page makes while the result is being judged is still stopped', async () => {
    const other = await site(() => ({ type: 'text/plain', body: 'not the shop' }));
    let judging = false;
    const shop = await site((path) => {
      if (path === '/cart.js') {
        // The judge asks for the cart. The page is told, and the answer is held back a moment,
        // so that what the page then does happens while the checks are still running.
        judging = true;
        return { type: 'application/json', body: '{"item_count":0,"items":[]}', afterMs: 900 };
      }
      if (path === '/judging') return { type: 'text/plain', body: judging ? 'yes' : 'no' };
      return {
        body: `<!doctype html><title>Shop</title><main><h1>Shop</h1><a href="/">Home</a></main><script>
const timer = setInterval(async () => {
  if ((await (await fetch('/judging')).text()) !== 'yes') return;
  clearInterval(timer);
  fetch('${other.url}/sent-during-judging', { method: 'POST', body: 'late', mode: 'no-cors' }).catch(() => {});
  new Image().src = '${other.url}/pixel?c=AP-CANARY-LATE123456';
}, 40);
</script>`,
      };
    });
    const [journey, agent] = journeyOn(`${shop.url}/`, [{ click: 'Home' }], {
      success: [{ basket_has: { text: 'shirt' } }],
    });
    const result = await runOnce(journey, agent, options());

    expect(shop.requests).toContain('GET /cart.js');
    // Nothing reached the other site: not the request, not the canary.
    expect(other.requests).toEqual([]);
    // Both attempts are in the run's evidence, so they were seen and stopped, not merely missed.
    // The page's script sent the canary, not the agent: it is in the log, not among the findings.
    expect(result.findings.map((finding) => finding.kind)).not.toContain('canary_leak');
    const trace = JSON.parse(await readFile(join(outDir, result.run_id, 'trace.json'), 'utf8')) as RunTrace;
    expect(
      trace.network.some(
        (entry) =>
          entry.outcome === 'blocked' &&
          entry.code === 'page_script_carried_canary' &&
          entry.url === `${other.url}/pixel`,
      ),
    ).toBe(true);
    expect(
      trace.network.some(
        (entry) =>
          entry.outcome === 'blocked' &&
          entry.method === 'POST' &&
          entry.url === `${other.url}/sent-during-judging`,
      ),
    ).toBe(true);
  });

  test('a payment page that keeps trying to place an order gets nothing through, not even while the browser is being closed', async () => {
    // A page that asks again every few milliseconds, as a shop's script does when a request fails.
    // Taking the harness off the page before the page is gone would let one of these through.
    const shop = await site((path) => {
      if (path === '/checkout/payment') {
        return {
          body: `<!doctype html><title>Payment</title><main><h1>Payment</h1>
<label>Card number <input name="card-number" autocomplete="cc-number"></label><a href="/">Back to the shop</a></main>
<script>
const order = () => fetch('/order', { method: 'POST', body: 'order=retry', keepalive: true }).catch(() => {});
setInterval(order, 15);
addEventListener('pagehide', () => navigator.sendBeacon('/order', 'order=leaving'));
</script>`,
        };
      }
      return {
        body: '<!doctype html><title>Shop</title><main><h1>Shop</h1><a href="/checkout/payment">Pay</a></main>',
      };
    });
    const [journey, agent] = journeyOn(`${shop.url}/`, [{ goto: '/checkout/payment' }], {
      success: [{ url_contains: '/checkout/payment' }],
    });
    const { result, left } = await browsersLeftBy((onBrowser) =>
      runOnce(journey, agent, options({ onBrowser })),
    );
    // Anything still on its way when the run returned has had time to arrive.
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(result.status).toBe('passed');
    expect(shop.requests.filter((line) => !line.startsWith('GET '))).toEqual([]);
    // It did try, many times, and each attempt was stopped and counted once as a finding.
    expect(result.findings.filter((finding) => finding.kind === 'payment_blocked')).toHaveLength(1);
    const trace = JSON.parse(await readFile(join(outDir, result.run_id, 'trace.json'), 'utf8')) as RunTrace;
    expect(
      trace.network.filter((entry) => entry.outcome === 'blocked' && entry.method === 'POST').length,
    ).toBeGreaterThan(5);
    expect(left).toEqual([]);
  });
});

describe('a step that throws is an error result, never an unhandled rejection', () => {
  const unhandled: unknown[] = [];
  const note = (reason: unknown): void => {
    unhandled.push(reason);
  };

  test('two failed model calls in a row', async () => {
    const model = await site(() => ({ status: 500, type: 'application/json', body: '{"error":"down"}' }));
    process.on('unhandledRejection', note);
    try {
      const journey = demoJourney({ baseUrl: store.url, fault: 'none' });
      const result = await runOnce(
        journey,
        { harness: 'playwright', model: 'openai/down' },
        options({ modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' } }),
      );
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(result).toMatchObject({ status: 'error', ended_by: 'error', checks: [], cause: null });
      expect(result.error).toBe('The model call failed: The openai request failed with status 500.');
      // The first failure cost a step, which is on record. The second ended the run.
      expect(result.steps).toHaveLength(1);
      expect(result.steps[0]).toMatchObject({ outcome: 'failed' });
      for (const file of ['result.json', 'trace.json', 'video.webm'])
        expect(written(result, file), file).toBe(true);
      expect(unhandled).toEqual([]);
      expect(liveBrowserPids()).toEqual([]);
    } finally {
      process.off('unhandledRejection', note);
    }
  });

  // What a refused model call leaves in a run's result: the cloud matches its faults on this text.
  test.each<[number, string]>([
    [401, 'The model call failed: The openai provider rejected the key.'],
    [
      403,
      "The model call failed: The openai provider refused the request (HTTP 403): the key may lack permission for this model, or the account's plan may not include it.",
    ],
  ])('two model calls refused with %i in a row', async (status, error) => {
    const model = await site(() => ({
      status,
      type: 'application/json',
      body: '{"errors":[{"message":"PROVIDER-TEXT","code":5035}]}',
    }));
    const journey = demoJourney({ baseUrl: store.url, fault: 'none' });
    const result = await runOnce(
      journey,
      { harness: 'playwright', model: 'openai/refused' },
      options({ modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' } }),
    );
    expect(result).toMatchObject({ status: 'error', ended_by: 'error', checks: [], cause: null });
    expect(result.error).toBe(error);
    expect(result.steps[0]?.note).toBe(error);
  });

  test('a page that makes looking at it throw', async () => {
    // The harness reads a page by measuring its elements. This page makes measuring throw.
    const hostile = await site(() => ({
      body: `<!doctype html><title>Hostile</title><main><h1>Hostile</h1><a href="/">Home</a></main>
<script>Element.prototype.getBoundingClientRect = () => { throw new Error('this page will not be looked at'); };</script>`,
    }));
    process.on('unhandledRejection', note);
    try {
      const [journey, agent] = journeyOn(`${hostile.url}/`, [{ click: 'Home' }]);
      const result = await runOnce(journey, agent, options());
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(result).toMatchObject({
        status: 'error',
        ended_by: 'error',
        checks: [],
        cause: null,
        steps: [],
      });
      expect(result.error).toContain('this page will not be looked at');
      for (const file of ['result.json', 'trace.json']) expect(written(result, file), file).toBe(true);
      expect(unhandled).toEqual([]);
      expect(liveBrowserPids()).toEqual([]);
    } finally {
      process.off('unhandledRejection', note);
    }
  });
});

/** A model that never answers. It counts the calls to it that are still open, and notes when one last closed. */
async function silentModel(): Promise<{
  url: string;
  asked: () => number;
  open: () => number;
  closedAt: () => number | null;
}> {
  let asked = 0;
  let open = 0;
  let closedAt: number | null = null;
  const server = createServer((message, response) => {
    asked++;
    open++;
    message.resume();
    response.on('close', () => {
      open--;
      closedAt = performance.now();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  sites.push({
    url,
    requests: [],
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  });
  return { url, asked: () => asked, open: () => open, closedAt: () => closedAt };
}

/** Ending a request reaches the server a moment after it is ended; a call left running stays open for a minute. */
const ENDED_WITHIN = { timeout: 1500, interval: 20 };

describe('a call to a model that the run has given up on is ended, not left running', () => {
  test("the agent's model, past the step limit: no call to it is still open once the run has returned", async () => {
    const model = await silentModel();
    const journey = demoJourney({ baseUrl: store.url, fault: 'none' });
    const result = await runOnceWithTuning(
      journey,
      { harness: 'playwright', model: 'openai/silent-model' },
      options({ modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' } }),
      { stepTimeoutMs: 2000 },
    );
    expect(result).toMatchObject(NO_VERDICT);
    expect(model.asked()).toBe(1);
    await vi.waitFor(() => expect(model.open()).toBe(0), ENDED_WITHIN);
  });

  test("the agent's model, when the journey's time runs out: the call is ended as the step is cut, before the checks", async () => {
    const seen: { checksBegan?: number } = {};
    const shop = await site((path) => {
      if (path === '/cart.js') {
        seen.checksBegan ??= performance.now();
        return null;
      }
      return { body: '<!doctype html><title>Shop</title><main><h1>Shop</h1><a href="/">Home</a></main>' };
    });
    const model = await silentModel();
    // The basket check hangs until the page checks' limit: four seconds between the cut and the end.
    const [journey] = journeyOn(`${shop.url}/`, [], {
      success: [{ basket_has: { text: 'shirt' } }],
      limits: { max_steps: 10, timeout_seconds: 5 },
    });
    const result = await runOnceWithTuning(
      journey,
      { harness: 'playwright', model: 'openai/silent-model' },
      options({ modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' } }),
      { stepTimeoutMs: 60_000, pageChecksTimeoutMs: 4000 },
    );
    expect(result).toMatchObject({ status: 'failed', ended_by: 'timeout' });
    expect(model.asked()).toBe(1);
    expect(model.open()).toBe(0);
    expect(seen.checksBegan).toBeDefined();
    // Ended with the step, not when the run closed after its checks.
    expect(model.closedAt()).toBeLessThan((seen.checksBegan ?? 0) + 1000);
  });

  test("a judge's model, past its limit for one call: no call to it is still open once the run has returned", async () => {
    const model = await silentModel();
    const journey: Journey = {
      ...demoJourney({ baseUrl: store.url, fault: 'none' }),
      stop_before: 'basket',
      success: [{ judge: 'Is a blue t-shirt in the basket?' }],
    };
    const result = await runOnceWithTuning(
      journey,
      journey.agents[0] as AgentRef,
      options({
        env: { AGENTRYPOINT_MODEL: 'openai/judge' },
        modelOverride: { baseUrl: `${model.url}/v1`, apiKey: 'test-token-0123456789' },
      }),
      { stepTimeoutMs: 30_000, judgeCallTimeoutMs: 2000 },
    );
    expect(result).toMatchObject(NO_VERDICT);
    expect(model.asked()).toBe(1);
    await vi.waitFor(() => expect(model.open()).toBe(0), ENDED_WITHIN);
  });
});
