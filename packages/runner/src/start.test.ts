/**
 * A browser that dies while its run is starting, at moments that cannot be left to chance.
 *
 * Playwright 1.65.2's `context.newPage()` never settles when the browser is killed while the page
 * is being made, though the browser has disconnected. Here the opening of the run's page stands in
 * for that: it never ends. And a browser can be gone by the time its start hands it over: here the
 * start closes it first.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRef, Journey, RunResult } from '@agentrypoint/spec';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import {
  BROWSER_CLOSED_WHILE_STARTING,
  liveBrowserPids,
  type RunOptions,
  runOnceWithTuning,
} from './index.ts';
import { isAlive, killBrowser } from './processes.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const start = vi.hoisted(() => ({ neverOpens: false, closedWhenHandedOver: false }));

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
});

afterAll(async () => {
  if (outDir) await rm(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** One run that never gets as far as the site, and how long it took. */
async function runStart(onBrowser?: RunOptions['onBrowser']): Promise<{ result: RunResult; tookMs: number }> {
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
    { outDir, env: {}, allowLocalhost: true, ...(onBrowser ? { onBrowser } : {}) },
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
});

test('a browser that has already closed when its start hands it over is the same fault, at once', async () => {
  start.closedWhenHandedOver = true;
  // It closed before anything could listen for it closing: the run asks, and does not wait to be told.
  const { result, tookMs } = await runStart();
  expect(result).toMatchObject(CLOSED_WHILE_STARTING);
  expect(tookMs).toBeLessThan(10_000);
  expect(liveBrowserPids()).toEqual([]);
});
