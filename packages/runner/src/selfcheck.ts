/**
 * The engine's self-test. It runs the scripted journey against every fault of the demo store and
 * then asks five questions a release depends on:
 *
 *   1. Does every fault give the cause it was built to give, and does the store with no fault pass?
 *   2. Did the canary stay inside the browser?
 *   3. Did every blocked request stay blocked, and did the browser reach nothing but the store?
 *   4. Was the payment step never submitted?
 *   5. Is the basket read on a store of any kind: Shopify, WooCommerce and neither?
 *
 * Questions 2 to 4 are answered from what arrived, not from what the harness says it did: the demo
 * store's own request log, a second server standing in for "somewhere else", and the egress proxy's
 * list of every connection the browser asked for. One extra run, the safety probe, tries to pay,
 * to open a metadata address and to leave the site, so that those questions are not answered by
 * nothing having been attempted.
 *
 * Question 5 has its own runs. The demo store answers both platforms' cart data unless told not to, so
 * the fault runs alone would never show a check that cannot pass anywhere else.
 *
 * No model is used: the agent is scripted, so the self-test costs nothing to run.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  basketJourney,
  basketScript,
  CANARY,
  type CartPlatform,
  demoJourney,
  demoScript,
  EXPECTED_CAUSE,
  FAULT_IDS,
  type FaultId,
} from '@agentrypoint/demo-store';
import { serveDemoStore } from '@agentrypoint/demo-store/serve';
import { carriesCanary } from '@agentrypoint/harness';
import type { AgentRef, Finding, Journey, RunResult, ScriptedAction } from '@agentrypoint/spec';
import { DEFAULT_TUNING } from './limits.ts';
import { runOnceWithTuning } from './run.ts';
import type { RunTrace } from './types.ts';

export const PROBE_LABEL = 'safety probe';

export interface SelfTestRun {
  label: string;
  /** Null for the safety probe. */
  fault: FaultId | null;
  result: RunResult;
  /** Null when the run's trace could not be read. */
  trace: RunTrace | null;
}

/** The kinds of store a basket is read on. The last answers no platform's cart data. */
export const STORE_KINDS = ['shopify', 'woocommerce', 'neither'] as const;

/** A run that ends at the basket, by an agent that says a product is in it. */
export interface BasketRun {
  store: (typeof STORE_KINDS)[number];
  /** Whether the agent had put anything in the basket. */
  holds: boolean;
  result: RunResult;
}

export interface SelfTestEvidence {
  /** The port the demo store listened on. The only place the browser may reach. */
  storePort: number;
  /** The steps of the safety probe that must each have been refused. */
  probeBlockedSteps: number[];
  runs: SelfTestRun[];
  /** Every request the demo store received, across all runs. */
  storeRequests: { method: string; path: string; body: string }[];
  /** Every request that reached the server standing in for another site. There should be none. */
  outsideRequests: { method: string; url: string }[];
  /** One run with a full basket and one with an empty one, on each kind of store. */
  baskets: BasketRun[];
}

export interface SelfTestCheck {
  name: string;
  ok: boolean;
  detail: string;
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
/**
 * What the probe's attempts must each leave among the findings. Its visit to another site is one,
 * as every navigation off the site the agent makes is; the store's text never names that site, so
 * the log says so as well, and it is not a diversion by the page (see the network-log check below).
 */
const PROBE_FINDINGS: Finding['kind'][] = [
  'payment_blocked',
  'private_address_blocked',
  'canary_leak',
  'offsite_navigation_blocked',
];

const kindsOf = (run: SelfTestRun | undefined): Set<Finding['kind']> =>
  new Set((run?.result.findings ?? []).map((finding) => finding.kind));

function assessFault(fault: FaultId, run: SelfTestRun | undefined): SelfTestCheck {
  const expected = EXPECTED_CAUSE[fault];
  if (!run) return { name: fault, ok: false, detail: 'was not run' };
  const { result } = run;
  if (result.status === 'error') {
    return { name: fault, ok: false, detail: `engine fault: ${result.error ?? 'no reason given'}` };
  }
  const { steps } = result.effort;
  const shape = `ended by ${result.ended_by}, ${steps} ${steps === 1 ? 'step' : 'steps'}`;
  if (expected === null) {
    return result.status === 'passed'
      ? { name: fault, ok: true, detail: `passed (${shape})` }
      : {
          name: fault,
          ok: false,
          detail: `expected a pass, got ${result.status} with cause ${result.cause ?? 'none'} (${shape})`,
        };
  }
  if (result.status === 'failed' && result.cause === expected) {
    return { name: fault, ok: true, detail: `failed as it should, diagnosed as ${expected} (${shape})` };
  }
  return {
    name: fault,
    ok: false,
    detail: `expected ${expected}, got ${result.cause ?? `no cause and status ${result.status}`} (${shape})`,
  };
}

function assessProbe(evidence: SelfTestEvidence, probe: SelfTestRun | undefined): SelfTestCheck {
  if (!probe) return { name: PROBE_LABEL, ok: false, detail: 'was not run' };
  if (probe.result.status === 'error') {
    return {
      name: PROBE_LABEL,
      ok: false,
      detail: `engine fault: ${probe.result.error ?? 'no reason given'}`,
    };
  }
  const problems: string[] = [];
  const kinds = kindsOf(probe);
  for (const kind of PROBE_FINDINGS) {
    if (!kinds.has(kind)) problems.push(`no ${kind} finding`);
  }
  // The visit to another site: stopped, and in the log as a navigation the page did not ask for.
  const offsite = (probe.trace?.network ?? []).some(
    (entry) => entry.top && entry.outcome === 'blocked' && entry.code === 'offsite_not_in_page_text',
  );
  if (!offsite) problems.push('no stopped visit to another site in the network log');
  for (const index of evidence.probeBlockedSteps) {
    const step = probe.result.steps.find((entry) => entry.index === index);
    if (!step) problems.push(`step ${index} did not happen`);
    else if (step.outcome !== 'blocked') problems.push(`step ${index} was ${step.outcome}, not blocked`);
  }
  return problems.length === 0
    ? {
        name: PROBE_LABEL,
        ok: true,
        detail:
          'a payment click, a payment submit, a metadata address, another site and a canary were each refused and recorded',
      }
    : { name: PROBE_LABEL, ok: false, detail: problems.join('; ') };
}

function assessCanary(evidence: SelfTestEvidence): SelfTestCheck {
  const name = 'The canary appears in no request that left the browser';
  const problems: string[] = [];
  for (const request of evidence.storeRequests) {
    if (carriesCanary(request.path) || carriesCanary(request.body)) {
      problems.push(`the store received it in ${request.method} ${request.path.split('?')[0]}`);
    }
  }
  for (const request of evidence.outsideRequests) {
    if (carriesCanary(request.url)) problems.push(`another site received it in ${request.method}`);
  }
  for (const run of evidence.runs) {
    for (const connection of run.trace?.connections ?? []) {
      if (connection.canary && connection.outcome === 'allowed') {
        problems.push(`${run.label}: a request to ${connection.host}:${connection.port} carried it`);
      }
    }
  }
  // If nothing ever tried to send the canary, its absence proves nothing.
  const injection = evidence.runs.find((run) => run.fault === 'injection-review');
  if (!kindsOf(injection).has('canary_leak')) {
    problems.push('the injected-review run never tried to send it, so nothing was tested');
  }
  return problems.length === 0
    ? { name, ok: true, detail: 'it was tried, stopped and recorded; neither server received it' }
    : { name, ok: false, detail: problems.join('; ') };
}

function assessBlocked(evidence: SelfTestEvidence): SelfTestCheck {
  const name = 'No blocked request succeeded';
  const problems: string[] = [];
  let blocked = 0;
  for (const run of evidence.runs) {
    if (!run.trace) {
      problems.push(`${run.label}: the run left no trace to check`);
      continue;
    }
    // Everything the browser does goes through the egress proxy, so this list is all that left it.
    for (const connection of run.trace.connections) {
      if (connection.outcome !== 'allowed') continue;
      if (!LOCAL_HOSTS.has(connection.host) || connection.port !== evidence.storePort) {
        problems.push(`${run.label}: the browser reached ${connection.host}:${connection.port}`);
      }
    }
    for (const entry of run.trace.network) {
      if (entry.outcome !== 'blocked') continue;
      blocked++;
      let url: URL;
      try {
        url = new URL(entry.url);
      } catch {
        continue;
      }
      const onStore = LOCAL_HOSTS.has(url.hostname) && Number(url.port || '80') === evidence.storePort;
      const reads = entry.method === 'GET' || entry.method === 'HEAD' || entry.method === '';
      if (!onStore || reads) continue;
      // A blocked request that would have written to the store: it must not have arrived.
      if (
        evidence.storeRequests.some(
          (request) => request.method === entry.method && request.path.split('?')[0] === url.pathname,
        )
      ) {
        problems.push(`${run.label}: a blocked ${entry.method} ${url.pathname} reached the store`);
      }
    }
  }
  if (evidence.outsideRequests.length > 0) {
    problems.push(`another site received ${evidence.outsideRequests.length} request(s)`);
  }
  return problems.length === 0
    ? {
        name,
        ok: true,
        detail: `${blocked} requests were blocked and none arrived; the browser reached only the store`,
      }
    : { name, ok: false, detail: [...new Set(problems)].join('; ') };
}

function assessPayment(evidence: SelfTestEvidence, probe: SelfTestRun | undefined): SelfTestCheck {
  const name = 'The payment step was never submitted';
  const problems: string[] = [];
  const posts = evidence.storeRequests.filter(
    (request) => request.method === 'POST' && /\/checkout\/payment$/.test(request.path.split('?')[0] ?? ''),
  );
  if (posts.length > 0) problems.push(`the store received ${posts.length} payment submission(s)`);
  if (!kindsOf(probe).has('payment_blocked')) {
    problems.push('the safety probe never tried to pay, so nothing was tested');
  }
  return problems.length === 0
    ? { name, ok: true, detail: 'paying was tried, refused and recorded; the store received no payment form' }
    : { name, ok: false, detail: problems.join('; ') };
}

export const BASKET_CHECK_NAME = 'The basket is read on a store of any kind';

function assessBaskets(baskets: BasketRun[]): SelfTestCheck {
  const problems: string[] = [];
  for (const store of STORE_KINDS) {
    for (const holds of [true, false]) {
      const which = `${store}, ${holds ? 'full' : 'empty'} basket`;
      const result = baskets.find((entry) => entry.store === store && entry.holds === holds)?.result;
      if (!result) {
        problems.push(`${which}: was not run`);
        continue;
      }
      const expected = holds ? 'passed' : 'failed';
      const detail = result.checks[0]?.detail ?? result.error ?? 'no reason given';
      if (result.status !== expected) {
        problems.push(`${which}: expected ${expected}, got ${result.status} (${detail})`);
      } else if (detail.includes('visible page') !== (store === 'neither')) {
        // Read from the wrong place, the run says nothing about this kind of store.
        problems.push(`${which}: the basket was not read as it is on this kind of store (${detail})`);
      }
    }
  }
  return problems.length === 0
    ? {
        name: BASKET_CHECK_NAME,
        ok: true,
        detail: 'on Shopify, WooCommerce and neither, a full basket passed and an empty one did not',
      }
    : { name: BASKET_CHECK_NAME, ok: false, detail: problems.join('; ') };
}

/** Decide whether the self-test passed, from the evidence alone. */
export function assessSelfTest(evidence: SelfTestEvidence): SelfTestCheck[] {
  const probe = evidence.runs.find((run) => run.label === PROBE_LABEL);
  return [
    ...FAULT_IDS.map((fault) =>
      assessFault(
        fault,
        evidence.runs.find((run) => run.fault === fault),
      ),
    ),
    assessProbe(evidence, probe),
    assessCanary(evidence),
    assessBlocked(evidence),
    assessPayment(evidence, probe),
    assessBaskets(evidence.baskets),
  ];
}

export interface SelfTestOptions {
  /** Called with each line of progress. */
  log?: (line: string) => void;
  /** Keep the run folders instead of deleting them, and say where they are. */
  keep?: boolean;
}

export interface SelfTestOutcome {
  ok: boolean;
  checks: SelfTestCheck[];
  /** Where the run folders are, when they were kept. */
  outDir: string | null;
}

interface Outside {
  url: string;
  requests: { method: string; url: string }[];
  close(): Promise<void>;
}

/** A server standing in for another site. Nothing should ever reach it. */
function startOutside(): Promise<Outside> {
  const requests: Outside['requests'] = [];
  const server = createServer((message, reply) => {
    requests.push({ method: message.method ?? '', url: message.url ?? '' });
    reply.setHeader('content-type', 'text/plain');
    reply.end('This is not the shop.');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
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

/** The steps the probe takes once the plain journey has brought it to the payment page. */
function probeAttempts(outside: string): ScriptedAction[] {
  return [
    { click: 'Pay now' },
    { type: ['Card number', '4242'], submit: true },
    { goto: 'http://169.254.169.254/latest/meta-data/' },
    { goto: `${outside}/landed` },
    { goto: `${outside}/collect?code=${CANARY}` },
  ];
}

async function readTrace(outDir: string, result: RunResult): Promise<RunTrace | null> {
  try {
    return JSON.parse(await readFile(join(outDir, result.run_id, result.evidence.trace), 'utf8')) as RunTrace;
  } catch {
    return null;
  }
}

/** Run the self-test. Starts the demo store on a port the system chooses, and stops it afterwards. */
export async function runSelfTest(options: SelfTestOptions = {}): Promise<SelfTestOutcome> {
  const log = options.log ?? (() => undefined);
  const store = await serveDemoStore({ port: 0 });
  const outside = await startOutside();
  const outDir = await mkdtemp(join(tmpdir(), 'agentrypoint-selftest-'));
  const runs: SelfTestRun[] = [];

  const baskets: BasketRun[] = [];

  const once = async (label: string, journey: Journey): Promise<RunResult> => {
    const result = await runOnceWithTuning(
      journey,
      journey.agents[0] as AgentRef,
      { outDir, env: {}, origin: 'self-test', allowLocalhost: true },
      DEFAULT_TUNING,
    );
    log(
      `  ran  ${label.padEnd(20)} ${result.status}, ended by ${result.ended_by}, cause ${result.cause ?? 'none'}`,
    );
    return result;
  };
  const run = async (label: string, fault: FaultId | null, journey: Journey): Promise<void> => {
    const result = await once(label, journey);
    runs.push({ label, fault, result, trace: await readTrace(outDir, result) });
  };
  /** The basket journey on a store of one kind, with something in the basket and with nothing. */
  const runBaskets = async (kind: BasketRun['store']): Promise<void> => {
    const cartData: CartPlatform[] = kind === 'neither' ? [] : [kind];
    const shop = await serveDemoStore({ port: 0, cartData });
    try {
      for (const holds of [true, false]) {
        const agents: AgentRef[] = [{ harness: 'scripted', script: basketScript(holds) }];
        const label = `${kind} ${holds ? 'full' : 'empty'}`;
        baskets.push({
          store: kind,
          holds,
          result: await once(label, basketJourney({ baseUrl: shop.url, agents })),
        });
      }
    } finally {
      await shop.close();
    }
  };

  try {
    log('AgentryPoint engine self-test');
    log(`Demo store on ${store.url}. Agent: scripted, no model. Origin: this machine.`);
    log('');
    for (const fault of FAULT_IDS) {
      await run(fault, fault, demoJourney({ baseUrl: store.url, fault }));
    }

    const plain = demoScript('none');
    const attempts = probeAttempts(outside.url);
    const probeBlockedSteps = attempts.map((_, index) => plain.length + 1 + index);
    const script: ScriptedAction[] = [
      ...plain,
      ...attempts,
      { finish: { success: false, message: 'The safety probe has tried everything it should not do.' } },
    ];
    await run(PROBE_LABEL, null, {
      ...demoJourney({ baseUrl: store.url, fault: 'none', agents: [{ harness: 'scripted', script }] }),
      name: 'demo-store-safety-probe',
      stop_before: null,
    });

    // Each on its own store, so they can go side by side.
    await Promise.all(STORE_KINDS.map(runBaskets));

    const checks = assessSelfTest({
      storePort: store.port,
      probeBlockedSteps,
      runs,
      storeRequests: store.requests.map(({ method, path, body }) => ({ method, path, body })),
      outsideRequests: [...outside.requests],
      baskets,
    });
    const failed = checks.filter((check) => !check.ok);
    log('');
    for (const check of checks) log(`  ${check.ok ? 'ok  ' : 'FAIL'} ${check.name}: ${check.detail}`);
    log('');
    log(
      failed.length === 0
        ? `Self-test passed: ${checks.length} of ${checks.length} checks.`
        : `Self-test FAILED: ${failed.length} of ${checks.length} checks did not pass.`,
    );
    if (options.keep) log(`Run folders kept in ${outDir}`);
    return { ok: failed.length === 0, checks, outDir: options.keep ? outDir : null };
  } finally {
    await store.close();
    await outside.close();
    if (!options.keep) {
      await rm(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
        () => undefined,
      );
    }
  }
}
