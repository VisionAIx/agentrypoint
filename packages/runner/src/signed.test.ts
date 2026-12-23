/**
 * A whole run that signs its requests, from the first page to the payment step, against the demo
 * store on this machine. The store checks every signature as a shop would.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createSigner,
  type Identity,
  identifyRequest,
  type Jwk,
  type Signer,
} from '@agentrypoint/agent-identity';
import { createDemoStore, demoJourney } from '@agentrypoint/demo-store';
import type { AgentRef, RunResult } from '@agentrypoint/spec';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { type RunOptions, runCheck, runOnce } from './index.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const AGENT = 'https://agent.example';

interface Received {
  method: string;
  path: string;
  /** What the browser followed a redirect to. */
  hop: boolean;
  identity: Identity;
  names: string[];
}

let outDir: string;
let privateJwk: Jwk;
let signer: Signer;
const servers: Server[] = [];

beforeAll(async () => {
  outDir = await mkdtemp(join(tmpdir(), 'agentrypoint-signed-'));
  const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  if (!('privateKey' in pair)) throw new Error('No key pair.');
  privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  signer = await createSigner({ privateJwk, agentUrl: AGENT });
});

afterAll(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  if (outDir) await rm(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Another service, that a page of the store loads two pictures from: one by a redirect of the store's. */
async function otherHost(): Promise<{ url: string; received: { path: string; names: string[] }[] }> {
  const received: { path: string; names: string[] }[] = [];
  const server = createServer((message, reply) => {
    received.push({ path: message.url ?? '', names: Object.keys(message.headers) });
    reply
      .writeHead(200, { 'content-type': 'image/svg+xml' })
      .end('<svg xmlns="http://www.w3.org/2000/svg"/>');
  });
  return { url: await listen(server), received };
}

/** The demo store, with a look at who sent each request and two pictures from the other host on every page. */
async function storeWith(other: string): Promise<{ url: string; received: Received[] }> {
  const store = createDemoStore();
  const received: Received[] = [];
  const hops = new Set<string>();
  const server = createServer(async (message, reply) => {
    const chunks: Buffer[] = [];
    for await (const chunk of message) chunks.push(chunk as Buffer);
    const url = `http://${message.headers.host}${message.url}`;
    const method = message.method ?? '';
    const headers = Object.entries(message.headers).map(([name, value]) => [name, String(value)]);
    received.push({
      method,
      path: message.url ?? '',
      hop: method === 'GET' && hops.delete(url),
      identity: await identifyRequest(
        { method, url, headers: new Headers(headers as [string, string][]) },
        { directory: async (address) => (address === AGENT ? [signer.publicJwk] : null) },
      ),
      names: Object.keys(message.headers),
    });
    if (message.url === '/moved.svg') {
      reply.writeHead(302, { location: `${other}/by-redirect.svg` }).end();
      return;
    }
    const answer = await store.fetch(
      new Request(url, {
        method,
        headers: headers as [string, string][],
        ...(chunks.length > 0 ? { body: new Uint8Array(Buffer.concat(chunks)) } : {}),
      }),
    );
    const location = answer.headers.get('location');
    if (location) hops.add(new URL(location, url).href);
    answer.headers.forEach((value, name) => {
      if (name !== 'set-cookie' && name !== 'content-length' && name !== 'content-security-policy')
        reply.setHeader(name, value);
    });
    reply.setHeader('set-cookie', answer.headers.getSetCookie());
    reply.statusCode = answer.status;
    let body = Buffer.from(await answer.arrayBuffer());
    if (answer.headers.get('content-type')?.startsWith('text/html')) {
      const pictures = `<img alt="" src="${other}/picture.svg"><img alt="" src="/moved.svg">`;
      body = Buffer.from(body.toString('utf8').replace('</body>', `${pictures}</body>`));
    }
    reply.end(body);
  });
  return { url: await listen(server), received };
}

const options = (over: Partial<RunOptions> = {}): RunOptions => ({
  outDir,
  env: {},
  allowLocalhost: true,
  ...over,
});

const reasons = (received: Received[]): string[] => [
  ...new Set(received.map((request) => request.identity.reason)),
];

/** What a run says about the store, without what belongs to that one run. */
const verdict = (result: RunResult) => ({
  status: result.status,
  ended_by: result.ended_by,
  cause: result.cause,
  checks: result.checks.map((check) => check.passed),
  steps: result.steps.map((step) => [step.action, step.outcome]),
  findings: result.findings,
  lines: result.basket?.lines.map((line) => [line.title, line.quantity]),
});

test('it passes as an unsigned run does, the store can check every signature, and no other host gets one', async () => {
  const other = await otherHost();
  const store = await storeWith(other.url);
  const journey = demoJourney({ baseUrl: store.url });
  const agent = journey.agents[0] as AgentRef;

  const plain = await runOnce(journey, agent, options());
  const unsigned = store.received.splice(0);
  expect(plain.status).toBe('passed');
  // The browser says which agent it is run for, so without a signature that name is all there is.
  expect(reasons(unsigned)).toEqual(['name_only']);

  const result = await runOnce(journey, agent, options({ signer }));
  expect(verdict(result)).toEqual(verdict(plain));
  expect(result.ended_by).toBe('stop_point');

  const { received } = store;
  expect(received.map(({ method, path }) => `${method} ${path}`).sort()).toEqual(
    unsigned.map(({ method, path }) => `${method} ${path}`).sort(),
  );
  // A form was sent, and a page was reached by a redirect: both are in what follows.
  expect(received.some((request) => request.method === 'POST')).toBe(true);
  expect(received.some((request) => request.hop)).toBe(true);
  for (const { method, path, hop, identity } of received) {
    if (hop) expect(identity.reason, `${method} ${path}`).toBe('name_only');
    else {
      const verified = { status: 'verified', agent: AGENT, key_id: signer.keyId, reason: 'signature_valid' };
      expect(identity, `${method} ${path}`).toEqual(verified);
    }
  }

  for (const path of ['/picture.svg', '/by-redirect.svg']) {
    expect(other.received.map((request) => request.path)).toContain(path);
  }
  expect(
    other.received.flatMap((request) => request.names).filter((name) => name.startsWith('signature')),
  ).toEqual([]);
});

test('the key is in none of the files a run writes', async () => {
  const store = await storeWith((await otherHost()).url);
  const journey = demoJourney({ baseUrl: store.url });
  const result = await runOnce(journey, journey.agents[0] as AgentRef, options({ signer }));
  for (const file of ['result.json', 'trace.json']) {
    const text = await readFile(join(outDir, result.run_id, file), 'utf8');
    expect(text).not.toContain(String(privateJwk.d));
  }
});

test('a check signs each of its runs', async () => {
  const store = await storeWith((await otherHost()).url);
  const journey = { ...demoJourney({ baseUrl: store.url }), runs: 2 };
  const { runs } = await runCheck(journey, options({ signer }));
  expect(runs.map((run) => run.status)).toEqual(['passed', 'passed']);
  const first = store.received.filter((request) => !request.hop);
  expect(first.filter((request) => request.path === '/f/none/').length).toBe(2);
  expect(reasons(first)).toEqual(['signature_valid']);
});

test('a signer that throws costs the run nothing but the signature', async () => {
  const store = await storeWith((await otherHost()).url);
  const journey = demoJourney({ baseUrl: store.url });
  const broken = {
    headersFor: () => {
      throw new Error('no key');
    },
  };
  const result = await runOnce(journey, journey.agents[0] as AgentRef, options({ signer: broken }));
  expect(result.status).toBe('passed');
  expect(reasons(store.received)).toEqual(['name_only']);
});
