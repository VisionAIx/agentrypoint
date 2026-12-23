/**
 * What may happen to a page between the judging and the end of its run. In every ordinary run that is
 * nothing: the harness holds the page to its rules until the browser has gone.
 *
 * This is internal, for `@agentrypoint/sandbox` alone, which places one test order on a store that
 * declares itself a test store. The runner's main entry does not have it, and it is no part of a
 * run's options or tuning: no option, journey file or environment variable leads here.
 *
 * The page is never without a hold. A page's own script may be waiting for the moment the harness
 * lets go to send its order again, so the caller puts a hold of its own on the page first, while the
 * harness is still there. The harness comes off only once that hold is seen to refuse everything.
 */
import type { ConnectionRules, EgressProxy, HostChecker } from '@agentrypoint/harness';
import type { AgentIdentity, BasketSnapshot, CheckOutcome } from '@agentrypoint/spec';
import type { BrowserContext, Page, Request } from 'playwright';
import { bounded } from './limits.ts';

/** The page of a run that stopped at the payment step with every check passed. */
export interface JudgedStage {
  page: Page;
  /** What the run has come to so far. It is settled: nothing done here changes it. */
  result: {
    run_id: string;
    journey: string;
    site: string;
    agent: AgentIdentity;
    ended_by: 'stop_point';
    checks: CheckOutcome[];
    basket: BasketSnapshot | null;
  };
  /** Fires when the time is up or the run is cancelled. Nothing more may be done to the page then. */
  signal: AbortSignal;
}

export interface AfterJudged {
  /** The most all of this may take. It is added to the longest the run can take. */
  limitMs: number;
  /** Says which hosts may be reached, for a caller that reads from the store too. The run's own unless set. */
  hosts?: HostChecker;
  /** Told each JSON answer that the run's pages read before the hold, as far as it can be had. */
  heard?(json: string): void;
  /**
   * Puts the caller's own hold on the page, so that nothing on it can be sent anywhere: at the least,
   * rules of its own on the egress proxy, which refuse everything. The harness is still on. If this
   * fails, or the rules let anything through, the harness stays on and `run` is not called.
   */
  hold(page: Page): Promise<void>;
  /** Called with the harness off, the hold on, and every model of the run given up. */
  run(stage: JudgedStage): Promise<void>;
}

export interface HandOver {
  page: Page;
  result: JudgedStage['result'];
  /** Every model the run has. Each is given up first, so that none is asked anything after this. */
  models: readonly { abandon(): void }[];
  /** The proxy that everything the browser sends goes through. */
  egress: EgressProxy;
  /** Resolves when `heard` has been told everything it will be. */
  allHeard?(): Promise<void>;
  takeOff(): Promise<void>;
  signal?: AbortSignal;
}

const MAX_JSON_BYTES = 1024 * 1024;
const MAX_JSON_ANSWERS = 300;

/**
 * Tell `heard` each JSON answer that a page or a worker of this browser reads. One that is larger than
 * a megabyte, or comes after the first 300, or is gone before it can be read, is left out. What comes
 * back stops this, and resolves once nothing is still being read.
 */
export function hearJson(context: BrowserContext, heard: (json: string) => void): () => Promise<void> {
  const reading = new Set<Promise<void>>();
  let left = MAX_JSON_ANSWERS;
  const read = async (request: Request): Promise<void> => {
    const response = await request.response();
    const headers = response?.headers() ?? {};
    if (!response || !/[/+]json\b/i.test(headers['content-type'] ?? '')) return;
    if (Number(headers['content-length'] ?? 0) > MAX_JSON_BYTES || left <= 0) return;
    left -= 1;
    const json = await response.text();
    if (json.length <= MAX_JSON_BYTES) heard(json);
  };
  const onFinished = (request: Request): void => {
    const one: Promise<void> = read(request)
      .catch(() => undefined)
      .finally(() => reading.delete(one));
    reading.add(one);
  };
  context.on('requestfinished', onFinished);
  return async () => {
    context.off('requestfinished', onFinished);
    await Promise.all(reading);
  };
}

/** Whether rules refuse one of each thing that a page could send to these addresses. Nothing is sent. */
async function refuseAll(rules: ConnectionRules, addresses: readonly string[]): Promise<boolean> {
  const verdicts = await Promise.all(
    addresses.flatMap((address) => {
      const { href, protocol, hostname, port } = new URL(address);
      return [
        rules.tunnel(hostname.replace(/^\[|\]$/g, ''), Number(port || (protocol === 'https:' ? 443 : 80))),
        rules.request(href, 'GET'),
        rules.request(href, 'POST'),
        rules.socket(href.replace(/^http/i, 'ws')),
      ];
    }),
  );
  return verdicts.every((verdict) => !verdict.allowed);
}

/** Hand a judged page over. Never rejects: what goes wrong here is the caller's, not the run's. */
export async function handOver(after: AfterJudged, given: HandOver): Promise<void> {
  const { page, result, egress } = given;
  const ends = performance.now() + after.limitMs;
  const inTime = <T>(work: Promise<T>) =>
    bounded(work, {
      stepMs: after.limitMs,
      remainingMs: ends - performance.now(),
      ...(given.signal ? { signal: given.signal } : {}),
    });
  for (const model of given.models) model.abandon();
  if (given.allHeard && (await inTime(given.allHeard())).kind !== 'done') return;

  const harness = egress.rules;
  const holds = async (): Promise<ConnectionRules | null> => {
    await after.hold(page);
    const { rules } = egress;
    if (!rules || rules === harness) return null;
    return (await refuseAll(rules, [result.site, page.url()])) ? rules : null;
  };
  const held = await inTime(holds());
  if (held.kind !== 'done' || !held.value) {
    // Not proven: the harness stays on, and with it the rules it had.
    egress.rules = harness;
    return;
  }
  // What the harness let through before may still be open, and the hold is not asked about that.
  egress.endConnections();
  if ((await inTime(given.takeOff())).kind !== 'done') return;
  if (egress.rules !== held.value) {
    egress.rules = held.value;
    return;
  }
  const over = new AbortController();
  const signal = given.signal ? AbortSignal.any([given.signal, over.signal]) : over.signal;
  try {
    await inTime(after.run({ page, result, signal }));
  } finally {
    over.abort();
  }
}
