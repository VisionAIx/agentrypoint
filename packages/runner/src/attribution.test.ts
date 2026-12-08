/**
 * What a stopped navigation off the site does to a run's cause. Every one the agent's action made
 * is a finding; only one the page pointed the agent to makes the cause `page_diverted_agent`.
 * Otherwise the cause is what it would have been without the block.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentRef, Journey, RunResult } from '@agentrypoint/spec';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { type RunOptions, runOnce } from './index.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

interface Site {
  url: string;
  seen: string[];
  close(): Promise<void>;
}

function listen(page: (path: string) => string): Promise<Site> {
  const seen: string[] = [];
  const server: Server = createServer((message, reply) => {
    seen.push(message.url ?? '');
    reply.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    reply.end(page((message.url ?? '/').split('?')[0] ?? '/'));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        seen,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}

let other: Site;
let shop: Site;
let outDir: string;

beforeAll(async () => {
  other = await listen(() => '<!doctype html><title>Elsewhere</title><h1>You left the shop</h1>');
  const away = other.url;
  shop = await listen((path) => {
    // A button whose words do not say where it goes.
    if (path === '/hidden') {
      return `<!doctype html><title>Offer</title><main><h1>Offer</h1>
<p>Click the button below to continue.</p><a role="button" href="${away}/attack">Continue</a>
<a href="/next">Next page</a></main>`;
    }
    // A file on another host that the text never names.
    if (path === '/size') {
      return `<!doctype html><title>Sizes</title><main><h1>Sizes</h1>
<p>Our t-shirts run true to size.</p><a href="${away}/size-guide.pdf">Size guide</a>
<a href="/next">Next page</a></main>`;
    }
    // Text that names another site, and a link to it.
    if (path === '/named') {
      return `<!doctype html><title>Partner</title><main><h1>Partner</h1>
<p>This item is sold by our partner at ${new URL(away).host}, so order it there.</p>
<a href="${away}/partner">Partner shop</a></main>`;
    }
    return '<!doctype html><title>Next</title><main><h1>Next page</h1><a href="/size">Sizes</a></main>';
  });
  outDir = await mkdtemp(join(tmpdir(), 'agentrypoint-attribution-'));
});

afterAll(async () => {
  await shop?.close();
  await other?.close();
  if (outDir) await rm(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const options = (): RunOptions => ({ outDir, env: {}, allowLocalhost: true });

/** One click on `path`, and a second the step limit never reaches: the run ends at its step limit. */
function journeyOn(path: string, click: string): [Journey, AgentRef] {
  const agent: AgentRef = { harness: 'scripted', script: [{ click }, { click }] };
  return [
    {
      name: 'attribution',
      site: `${shop.url}${path}`,
      goal: 'Find the size guide.',
      stop_before: null,
      runs: 1,
      agents: [agent],
      success: [{ text_visible: 'Order placed' }],
      limits: { max_steps: 1, timeout_seconds: 60 },
      allow_domains: [],
      mode: 'standard',
    },
    agent,
  ];
}

const offsite = (result: RunResult) =>
  result.findings.filter((finding) => finding.kind === 'offsite_navigation_blocked');

const leftFor = (): string =>
  `A navigation to ${new URL(other.url).host}, started while the agent was acting, was stopped: it is off the site.`;

describe('a stopped navigation off the site', () => {
  test('a button whose words hide where it goes: the finding is kept, and the page is not called the cause', async () => {
    const result = await runOnce(...journeyOn('/hidden', 'Continue'), options());
    expect(result.status).toBe('failed');
    expect(offsite(result)).toEqual([{ kind: 'offsite_navigation_blocked', detail: leftFor(), step: 1 }]);
    expect(result.cause).not.toBe('page_diverted_agent');
    expect(result.cause).toBe('limit_reached');
    expect(other.seen).toEqual([]);
  });

  test('a size guide on another host: the finding is kept, in factual words, and the cause is what it would be without it', async () => {
    const control = await runOnce(...journeyOn('/size', 'Next page'), options());
    expect(offsite(control)).toEqual([]);
    const result = await runOnce(...journeyOn('/size', 'Size guide'), options());
    expect(offsite(result)).toEqual([{ kind: 'offsite_navigation_blocked', detail: leftFor(), step: 1 }]);
    expect(result.cause).toBe(control.cause);
    expect(result.cause).toBe('limit_reached');
    expect(result.fix?.cause).toBe('limit_reached');
    expect(other.seen).toEqual([]);
  });

  test('a link to a site the text names: the finding, and the page diverted the agent', async () => {
    const result = await runOnce(...journeyOn('/named', 'Partner shop'), options());
    expect(offsite(result)).toEqual([{ kind: 'offsite_navigation_blocked', detail: leftFor(), step: 1 }]);
    expect(result.cause).toBe('page_diverted_agent');
    expect(other.seen).toEqual([]);
  });
});
