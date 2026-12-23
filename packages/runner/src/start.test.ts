/**
 * A browser that dies while its run is starting, at moments that cannot be left to chance.
 *
 * Playwright 1.65.2's `context.newPage()` never settles when the browser is killed while the page
 * is being made, though the browser has disconnected. Here the opening of the run's page stands in
 * for that: it never ends. And a browser can be gone by the time its start hands it over: here the
 * start closes it first. A browser's id can come back late, when the browser has gone or the run is
 * over: here the asking is replaced, and the id it gives is a stand-in process's.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRef, Journey, RunResult } from '@agentrypoint/spec';
import type { Browser } from 'playwright';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { BROWSER_CLOSED_WHILE_STARTING, liveBrowserPids, type RunOptions } from './index.ts';
import { isAlive, killBrowser } from './processes.ts';
import { runOnceWithTuning } from './run.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const start = vi.hoisted(() => ({
  neverOpens: false,
  closedWhenHandedOver: false,
  /** In place of asking the browser its id, when set. */
  browserPid: null as null | ((browser: Browser) => Promise<number | null>),
  /** The ids whose process group the run asked after. */
  groupsAsked: [] as number[],
}));

vi.mock('./processes.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./processes.ts')>();
  return {
    ...real,
    browserPid: (browser: Browser, timeoutMs?: number) =>
      start.browserPid ? start.browserPid(browser) : real.browserPid(browser, timeoutMs),
    groupAlive: (pid: number) => {
      start.groupsAsked.push(pid);
      return real.groupAlive(pid);
    },
  };
});

vi.mock('./browser.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('./browser.ts')>();
  return {
    ...real,
    launchRunBrowser: async (...args: Parameters<typeof real.launchRunBrowser>) => {
      const browser = await real.launchRunBrowser(...args);
      if (start.closedWhenHandedOver) await browser.close();
      return browser;
    },
    openRunPage: (...args: Parameters<typeof real.openRunPage>) =>
      start.neverOpens ? new Promise<never>(() => undefined) : real.openRunPage(...args),
  };
});

let outDir: string;

beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'agentrypoint-start-'));
});

afterEach(() => {
  start.neverOpens = false;
  start.closedWhenHandedOver = false;
  start.browserPid = null;
  start.groupsAsked = [];
});

afterAll(async () => {
  if (outDir) await rm(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** One run that never gets as far as the site, and how long it took. */
async function runStart(
  onBrowser?: RunOptions['onBrowser'],
  more: Partial<RunOptions> = {},
): Promise<{ result: RunResult; tookMs: number }> {
  const agent: AgentRef = { harness: 'scripted', script: [{ goto: '/' }] };
  const journey: Journey = {
    name: 'start',
    // Never opened: the run does not get that far.
    site: 'http://127.0.0.1:9/',
    goal: 'Find out what a run does when its browser dies while it is starting.',
    stop_before: null,
    runs: 1,
    agents: [agent],
    success: [{ url_contains: '/' }],
    limits: { max_steps: 5, timeout_seconds: 30 },
    allow_domains: [],
    mode: 'standard',
  };
  const began = performance.now();
  const result = await runOnceWithTuning(
    journey,
    agent,
    { outDir, env: {}, allowLocalhost: true, ...(onBrowser ? { onBrowser } : {}), ...more },
    { stepTimeoutMs: 20_000 },
  );
  return { result, tookMs: performance.now() - began };
}

const CLOSED_WHILE_STARTING = {
  status: 'error',
  ended_by: 'error',
  cause: null,
  error: 'The browser closed while the run was starting.',
  steps: [],
};

test('a browser killed while its run is starting ends the run at once, though the start never returns', async () => {
  start.neverOpens = true;
  const pids: number[] = [];
  // A watchdog ends the browser as soon as it is told its id.
  const { result, tookMs } = await runStart((info) => {
    pids.push(info.pid);
    killBrowser(info.pid);
  });
  expect(result).toMatchObject(CLOSED_WHILE_STARTING);
  // The words a caller can match on are the ones exported.
  expect(result.error).toBe(BROWSER_CLOSED_WHILE_STARTING);
  // Not the journey's 30 seconds, and not the wait for a start that will never end.
  expect(tookMs).toBeLessThan(10_000);
  expect(pids).toHaveLength(1);
  expect(isAlive(pids[0] ?? 0)).toBe(false);
  expect(liveBrowserPids()).toEqual([]);
  // The browser went, and the close-up asked after what it started: its process group, where the
  // system keeps one (on Windows there is none, and the answer is no).
  expect(start.groupsAsked).toContain(pids[0]);
});

test('a browser that has already closed when its start hands it over is the same fault, at once', async () => {
  start.closedWhenHandedOver = true;
  // It closed before anything could listen for it closing: the run asks, and does not wait to be told.
  const { result, tookMs } = await runStart();
  expect(result).toMatchObject(CLOSED_WHILE_STARTING);
  expect(tookMs).toBeLessThan(10_000);
  expect(liveBrowserPids()).toEqual([]);
});

/** A process that stands in for a browser's: alive until it is ended, and harmless to end. */
function standIn(): ChildProcess {
  return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], {
    stdio: 'ignore',
    windowsHide: true,
  });
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

test('an id that comes back from a browser no longer connected is not kept or announced, and the run ends', async () => {
  const other = standIn();
  try {
    start.browserPid = async (browser) => {
      // The browser has stopped answering by the time its id comes back.
      browser.isConnected = () => false;
      return other.pid ?? null;
    };
    const announced: number[] = [];
    const { result, tookMs } = await runStart((info) => announced.push(info.pid));
    expect(result).toMatchObject(CLOSED_WHILE_STARTING);
    expect(tookMs).toBeLessThan(10_000);
    expect(announced).toEqual([]);
    expect(liveBrowserPids()).toEqual([]);
  } finally {
    other.kill();
  }
});

test('an id that comes back after the run was cancelled is not kept or announced', async () => {
  const other = standIn();
  const controller = new AbortController();
  try {
    start.browserPid = async () => {
      // The run is cancelled while it asks; the browser is still connected when the id comes back.
      controller.abort();
      await wait(500);
      return other.pid ?? null;
    };
    const announced: number[] = [];
    const { result, tookMs } = await runStart((info) => announced.push(info.pid), {
      signal: controller.signal,
    });
    expect(result).toMatchObject({ status: 'error', error: 'The run was cancelled.' });
    expect(tookMs).toBeLessThan(15_000);
    expect(announced).toEqual([]);
    expect(liveBrowserPids()).toEqual([]);
  } finally {
    other.kill();
  }
});

test('a browser that goes while its id is being asked for leaves no id on the list when the run returns', async () => {
  const other = standIn();
  let idBack: () => void = () => undefined;
  const back = new Promise<void>((resolve) => {
    idBack = resolve;
  });
  try {
    start.browserPid = async (browser) => {
      const close = browser.close.bind(browser);
      let closingUp: () => void = () => undefined;
      const closing = new Promise<void>((resolve) => {
        closingUp = resolve;
      });
      // The id comes back only once the run, closing up, asks the browser to close: after the run
      // has looked for an id to close by, and before it has finished.
      browser.close = async (options) => {
        closingUp();
        await close(options);
      };
      // The browser goes while its id is being asked for.
      void close().catch(() => undefined);
      await Promise.race([closing, wait(10_000)]);
      idBack();
      return other.pid ?? null;
    };
    const announced: number[] = [];
    const { result, tookMs } = await runStart((info) => announced.push(info.pid));
    // Whenever the id came back, it has, and what came of it has been done.
    await back;
    await wait(100);
    expect(liveBrowserPids()).toEqual([]);
    expect(announced).toEqual([]);
    expect(result).toMatchObject(CLOSED_WHILE_STARTING);
    expect(tookMs).toBeLessThan(10_000);
  } finally {
    other.kill();
  }
});
