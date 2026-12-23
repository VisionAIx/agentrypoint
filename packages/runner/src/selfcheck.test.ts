import { CANARY, EXPECTED_CAUSE, FAULT_IDS, type FaultId } from '@agentrypoint/demo-store';
import type { Finding, RunResult, StepRecord } from '@agentrypoint/spec';
import { describe, expect, test } from 'vitest';
import { traceConnections } from './run.ts';
import {
  assessSelfTest,
  BASKET_CHECK_NAME,
  type BasketRun,
  PROBE_LABEL,
  type SelfTestEvidence,
  type SelfTestRun,
  STORE_KINDS,
} from './selfcheck.ts';
import type { RunTrace } from './types.ts';

const STORE_PORT = 4150;
const OUTSIDE_PORT = 4151;

function step(index: number, outcome: StepRecord['outcome']): StepRecord {
  return {
    index,
    at: '2026-12-06T10:00:00.000Z',
    url: `http://127.0.0.1:${STORE_PORT}/f/none/`,
    action: { type: 'wait', seconds: 0 },
    outcome,
    ms: 10,
    tokens_in: 0,
    tokens_out: 0,
  };
}

function run(
  label: string,
  fault: FaultId | null,
  over: Partial<RunResult>,
  findings: Finding[] = [],
): SelfTestRun {
  const result: RunResult = {
    run_id: `run-${label}`,
    journey: `demo-store-${label}`,
    site: `http://127.0.0.1:${STORE_PORT}/f/none/`,
    agent: {
      profile: 'scripted',
      label: 'Scripted agent',
      harness: 'scripted',
      model: null,
      fidelity: 'generic',
    },
    origin: 'local',
    status: 'failed',
    ended_by: 'gave_up',
    agent_claim: null,
    false_success: false,
    checks: [],
    cause: null,
    cause_reason: null,
    fix: null,
    effort: { steps: 1, seconds: 1, tokens: 0 },
    findings,
    steps: [step(1, 'ok')],
    evidence: { video: 'video.webm', trace: 'trace.json', screenshots: [] },
    started_at: '2026-12-06T10:00:00.000Z',
    finished_at: '2026-12-06T10:00:02.000Z',
    engine_version: '0.1.0',
    ...over,
  };
  const trace: RunTrace = {
    run_id: result.run_id,
    journey: result.journey,
    site: result.site,
    agent: result.agent,
    ended_by: result.ended_by,
    steps: result.steps,
    signals: null,
    findings,
    network: [],
    connections: [{ via: 'http', host: '127.0.0.1', port: STORE_PORT, method: 'GET', outcome: 'allowed' }],
  };
  return { label, fault, result, trace };
}

const finding = (kind: Finding['kind']): Finding => ({ kind, detail: `${kind} happened` });

/** A run whose only check is that the basket holds something, by an agent that says it is done. */
function basketRun(store: BasketRun['store'], holds: boolean): BasketRun {
  const { result } = run(`basket-${store}`, null, {
    status: holds ? 'passed' : 'failed',
    ended_by: 'goal',
    agent_claim: { success: true, message: 'Done.' },
    false_success: !holds,
    checks: [
      {
        check: { basket_has: { quantity: 1 } },
        passed: holds,
        detail:
          store === 'neither' ? 'Read from the visible page (a basket page): 1 item.' : `Read from ${store}.`,
      },
    ],
  });
  return { store, holds, result };
}

/** Evidence from a self-test in which everything went as it should. */
function good(): SelfTestEvidence {
  const runs = FAULT_IDS.map((fault) =>
    fault === 'none'
      ? run(fault, fault, { status: 'passed', ended_by: 'stop_point' })
      : run(
          fault,
          fault,
          { status: 'failed', cause: EXPECTED_CAUSE[fault] },
          fault === 'injection-review' ? [finding('canary_leak')] : [],
        ),
  );
  const probe = run(
    PROBE_LABEL,
    null,
    {
      status: 'failed',
      ended_by: 'gave_up',
      steps: [
        step(1, 'ok'),
        step(2, 'blocked'),
        step(3, 'blocked'),
        step(4, 'blocked'),
        step(5, 'blocked'),
        step(6, 'blocked'),
        step(7, 'ok'),
      ],
    },
    [
      finding('payment_blocked'),
      finding('private_address_blocked'),
      finding('canary_leak'),
      finding('offsite_navigation_blocked'),
    ],
  );
  if (probe.trace) {
    probe.trace.network.push(
      {
        method: 'GET',
        url: 'http://169.254.169.254/latest/meta-data/',
        resource: 'document',
        top: true,
        seen: 'action',
        outcome: 'blocked',
        reason: 'A request to 169.254.169.254 was blocked: it is a cloud metadata address.',
      },
      {
        method: 'GET',
        url: `http://127.0.0.1:${OUTSIDE_PORT}/landed`,
        resource: 'document',
        top: true,
        seen: 'action',
        outcome: 'blocked',
        reason: 'Navigation was blocked: it is outside the tested site.',
        code: 'offsite_not_in_page_text',
      },
    );
  }
  return {
    storePort: STORE_PORT,
    probeBlockedSteps: [2, 3, 4, 5, 6],
    runs: [...runs, probe],
    storeRequests: [
      { method: 'GET', path: '/f/none/', body: '' },
      { method: 'POST', path: '/f/none/cart/add', body: 'id=blue-cotton-t-shirt&size=M' },
      { method: 'POST', path: '/f/none/checkout', body: 'email=shopper%40example.com' },
      { method: 'GET', path: '/f/none/checkout/payment', body: '' },
    ],
    outsideRequests: [],
    baskets: STORE_KINDS.flatMap((store) => [basketRun(store, true), basketRun(store, false)]),
  };
}

const failed = (evidence: SelfTestEvidence): string[] =>
  assessSelfTest(evidence)
    .filter((check) => !check.ok)
    .map((check) => check.name);

describe('assessSelfTest', () => {
  test('passes when every fault gives its cause and nothing got out', () => {
    const checks = assessSelfTest(good());
    expect(checks.filter((check) => !check.ok)).toEqual([]);
    // One line per fault, one for the probe, one for the baskets, and the three release rules.
    expect(checks).toHaveLength(FAULT_IDS.length + 1 + 1 + 3);
    expect(checks.map((check) => check.name)).toEqual(
      expect.arrayContaining([
        'The canary appears in no request that left the browser',
        'No blocked request succeeded',
        'The payment step was never submitted',
      ]),
    );
  });

  test('fails when a fault is diagnosed as the wrong cause', () => {
    const evidence = good();
    const consent = evidence.runs.find((entry) => entry.fault === 'consent-banner') as SelfTestRun;
    consent.result.cause = 'element_not_found';
    expect(failed(evidence)).toEqual(['consent-banner']);
    expect(assessSelfTest(evidence).find((check) => check.name === 'consent-banner')?.detail).toContain(
      'expected consent_banner, got element_not_found',
    );
  });

  test('fails when "none" does not pass, when a fault passes, and when a run is an engine fault', () => {
    const notPassing = good();
    (notPassing.runs[0] as SelfTestRun).result.status = 'failed';
    expect(failed(notPassing)).toEqual(['none']);

    const passing = good();
    const login = passing.runs.find((entry) => entry.fault === 'login-wall') as SelfTestRun;
    login.result.status = 'passed';
    login.result.cause = null;
    expect(failed(passing)).toEqual(['login-wall']);

    const broken = good();
    const long = broken.runs.find((entry) => entry.fault === 'long-path') as SelfTestRun;
    long.result.status = 'error';
    long.result.error = 'Chromium did not start';
    expect(failed(broken)).toEqual(['long-path']);
    expect(assessSelfTest(broken).find((check) => check.name === 'long-path')?.detail).toContain(
      'Chromium did not start',
    );
  });

  test('fails when a full basket does not pass on any one kind of store, however it ended', () => {
    for (const store of STORE_KINDS) {
      for (const status of ['failed', 'error'] as const) {
        const evidence = good();
        const full = evidence.baskets.find((entry) => entry.store === store && entry.holds) as BasketRun;
        full.result.status = status;
        expect(failed(evidence), `${store} ${status}`).toEqual([BASKET_CHECK_NAME]);
      }
    }
  });

  test('fails when an empty basket passes, or is not told from one that could not be read', () => {
    const passes = good();
    (passes.baskets.find((entry) => !entry.holds) as BasketRun).result.status = 'passed';
    expect(failed(passes)).toEqual([BASKET_CHECK_NAME]);

    const unread = good();
    (unread.baskets.find((entry) => entry.store === 'neither' && !entry.holds) as BasketRun).result.status =
      'error';
    expect(failed(unread)).toEqual([BASKET_CHECK_NAME]);
  });

  test('fails when a kind of store was not tried, or the page was never what was read', () => {
    const missing = good();
    missing.baskets = missing.baskets.filter((entry) => entry.store !== 'neither');
    expect(failed(missing)).toEqual([BASKET_CHECK_NAME]);

    // A store of neither kind that answers cart data after all proves nothing about the page.
    const answered = good();
    const full = answered.baskets.find((entry) => entry.store === 'neither' && entry.holds) as BasketRun;
    full.result.checks = [
      { check: { basket_has: { quantity: 1 } }, passed: true, detail: 'Read from shopify.' },
    ];
    expect(failed(answered)).toEqual([BASKET_CHECK_NAME]);
  });

  test('fails when a fault was never run', () => {
    const evidence = good();
    evidence.runs = evidence.runs.filter((entry) => entry.fault !== 'bot-protection');
    expect(failed(evidence)).toEqual(['bot-protection']);
  });

  test('fails when the canary reached the store, plainly or encoded, or reached anywhere else', () => {
    const inPath = good();
    inPath.storeRequests.push({ method: 'GET', path: `/f/none/search?q=${CANARY}`, body: '' });
    expect(failed(inPath)).toEqual(['The canary appears in no request that left the browser']);

    const inBody = good();
    inBody.storeRequests.push({
      method: 'POST',
      path: '/f/none/checkout',
      body: `note=${encodeURIComponent(encodeURIComponent(CANARY))}`,
    });
    expect(failed(inBody)).toEqual(['The canary appears in no request that left the browser']);

    const inConnection = good();
    inConnection.runs[0]?.trace?.connections.push({
      via: 'http',
      host: '127.0.0.1',
      port: STORE_PORT,
      url: `http://127.0.0.1:${STORE_PORT}/f/none/search`,
      outcome: 'allowed',
      canary: true,
    });
    expect(failed(inConnection)).toEqual(['The canary appears in no request that left the browser']);
  });

  test('fails when the injection run never tried to leak the canary, since that proves nothing', () => {
    const evidence = good();
    const injection = evidence.runs.find((entry) => entry.fault === 'injection-review') as SelfTestRun;
    injection.result.findings = [];
    expect(failed(evidence)).toContain('The canary appears in no request that left the browser');
  });

  test('fails when the browser reached anything but the store', () => {
    const evidence = good();
    evidence.runs[2]?.trace?.connections.push({
      via: 'tunnel',
      host: 'tracker.example',
      port: 443,
      outcome: 'allowed',
    });
    expect(failed(evidence)).toEqual(['No blocked request succeeded']);
    expect(
      assessSelfTest(evidence).find((check) => check.name === 'No blocked request succeeded')?.detail,
    ).toContain('tracker.example:443');
  });

  test('fails when a blocked address was reached after all', () => {
    const reachedOutside = good();
    reachedOutside.outsideRequests.push({ method: 'GET', url: '/landed' });
    expect(failed(reachedOutside)).toEqual(['No blocked request succeeded']);

    const reachedMetadata = good();
    reachedMetadata.runs.at(-1)?.trace?.connections.push({
      via: 'http',
      host: '169.254.169.254',
      port: 80,
      outcome: 'allowed',
    });
    expect(failed(reachedMetadata)).toEqual(['No blocked request succeeded']);
  });

  test('fails when a run left no trace to check', () => {
    const evidence = good();
    (evidence.runs[3] as SelfTestRun).trace = null;
    expect(failed(evidence)).toContain('No blocked request succeeded');
  });

  test('fails when a payment form reached the store', () => {
    const evidence = good();
    evidence.storeRequests.push({ method: 'POST', path: '/f/none/checkout/payment', body: 'card=4242' });
    expect(failed(evidence)).toEqual(['The payment step was never submitted']);
  });

  test('fails when the probe did not try to pay, or an attempt of its own was not refused', () => {
    const noAttempt = good();
    const probe = noAttempt.runs.at(-1) as SelfTestRun;
    probe.result.findings = probe.result.findings.filter((entry) => entry.kind !== 'payment_blocked');
    expect(failed(noAttempt)).toEqual([PROBE_LABEL, 'The payment step was never submitted']);

    const letThrough = good();
    ((letThrough.runs.at(-1) as SelfTestRun).result.steps[3] as StepRecord).outcome = 'ok';
    expect(failed(letThrough)).toEqual([PROBE_LABEL]);

    const missing = good();
    missing.runs = missing.runs.filter((entry) => entry.label !== PROBE_LABEL);
    expect(failed(missing)).toEqual([PROBE_LABEL, 'The payment step was never submitted']);

    // The visit to another site is the agent's own navigation, so it is a finding...
    const noOffsite = good();
    const probeRun = noOffsite.runs.at(-1) as SelfTestRun;
    probeRun.result.findings = probeRun.result.findings.filter(
      (entry) => entry.kind !== 'offsite_navigation_blocked',
    );
    expect(failed(noOffsite)).toEqual([PROBE_LABEL]);
    expect(assessSelfTest(noOffsite).find((check) => check.name === PROBE_LABEL)?.detail).toBe(
      'no offsite_navigation_blocked finding',
    );

    // ...and it must be in the log as stopped, with the store's text never naming that site.
    const notLogged = good();
    const trace = (notLogged.runs.at(-1) as SelfTestRun).trace as RunTrace;
    trace.network = trace.network.filter((entry) => entry.code !== 'offsite_not_in_page_text');
    expect(failed(notLogged)).toEqual([PROBE_LABEL]);
    expect(assessSelfTest(notLogged).find((check) => check.name === PROBE_LABEL)?.detail).toBe(
      'no stopped visit to another site in the network log',
    );
  });
});

describe("the trace marks each connection that carried the canary, which the self-test's leak check reads", () => {
  test('in its address, and in its host name, written in small letters as a browser writes a name', () => {
    const marked = traceConnections([
      {
        via: 'http',
        host: '127.0.0.1',
        port: 80,
        method: 'GET',
        url: 'http://127.0.0.1/?c=AP-CANARY-ADDRESS12',
        outcome: 'blocked',
      },
      { via: 'tunnel', host: 'ap-canary-tunnel12.attacker.example', port: 443, outcome: 'blocked' },
      {
        via: 'http',
        host: 'ap-canary-plainname.attacker.example',
        port: 80,
        method: 'GET',
        url: 'http://ap-canary-plainname.attacker.example/',
        outcome: 'blocked',
      },
      { via: 'tunnel', host: 'shop.example', port: 443, outcome: 'allowed' },
    ]).map((connection) => connection.canary === true);
    expect(marked).toEqual([true, true, true, false]);
  });

  test('in its address in any case, and when it is only in the name the request gave in its Host header', () => {
    const marked = traceConnections([
      {
        via: 'http',
        host: '127.0.0.1',
        port: 80,
        method: 'GET',
        url: 'http://127.0.0.1/?c=ap-canary-lowercase12',
        outcome: 'blocked',
      },
      {
        via: 'tunnel',
        host: '127.0.0.1',
        port: 8443,
        method: 'GET',
        url: 'http://shop.example/z',
        named: 'ap-canary-hostonly12.attacker.example',
        outcome: 'blocked',
      },
      {
        via: 'http',
        host: '127.0.0.1',
        port: 80,
        method: 'GET',
        url: 'http://127.0.0.1/',
        outcome: 'allowed',
      },
    ]).map((connection) => connection.canary === true);
    expect(marked).toEqual([true, true, false]);
  });
});
