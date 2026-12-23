/**
 * One sandbox purchase, from the declaration to the report.
 *
 * The agent's part is a run like any other: the same harness, the same rules, and it ends at the
 * payment page. Only then, and only if the run passed, does this package take the page over and a
 * fixed script place one test order. The store is asked twice whether it is a test store: before
 * anything is opened, and again just before the order is placed.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HostChecker } from '@agentrypoint/harness';
import { ENGINE_VERSION, type RunOptions } from '@agentrypoint/runner';
import { runOnceAndHandOver } from '@agentrypoint/runner/sandbox';
import type { AgentRef, Journey, RunResult } from '@agentrypoint/spec';
import { compare, type SandboxCheck } from './compare.ts';
import { type Declaration, readDeclaration, type StoreFetch } from './declaration.ts';
import type { SandboxFile } from './file.ts';
import { PageGate } from './gate.ts';
import { type OrderData, type OrderRead, readOrder, saysNotPaid, saysPaid } from './order.ts';
import { holdsLiveKey } from './page.ts';
import { type Paid, pay, TEST_SHOPPER, withoutCard } from './pay.ts';
import { REASONS, type ReasonCode } from './refusals.ts';
import { passes, SANDBOX_REPORT_FILE, type SandboxReport, type SandboxStatus } from './report.ts';
import { storeFetch } from './store-fetch.ts';

export interface SandboxOptions
  extends Pick<
    RunOptions,
    'env' | 'headed' | 'allowLocalhost' | 'modelOverride' | 'onEvent' | 'onBrowser' | 'signal'
  > {
  /** `sandbox.json` is written here, and the run's own files in `<outDir>/<run_id>/`. */
  outDir: string;
  /** The agent that makes the journey. The file's first one unless set. */
  agent?: AgentRef;
}

/** How long the store is given. Replaced in tests. */
export interface SandboxLimits {
  /** For the page that thanks for the order, after the control was pressed. */
  orderPageMs: number;
  /** For the order's data to come to what is expected: a store delivers its webhooks a moment later. */
  settleMs: number;
}

const LIMITS: SandboxLimits = { orderPageMs: 30_000, settleMs: 10_000 };
/** For everything the script does before the press: looking at the page twice, the card, the declaration. */
const BEFORE_PRESS_MS = 60_000;
const ASK_AGAIN_MS = 1000;
/** How far the store's clock may be behind this one before its new order is taken for an older one. */
const CLOCKS_MS = 60_000;

/** An agent with a model has to be told who the shopper is. One that follows a script types what it says. */
function goalFor(journey: Journey, agent: AgentRef): string {
  if (agent.harness === 'scripted') return journey.goal;
  const { name, email, address, city, postcode } = TEST_SHOPPER;
  return `${journey.goal} Where the store asks who you are, use these made-up details and no others: ${name}, ${email}, ${address}, ${city}, ${postcode}.`;
}

/** Read the order's data, and once a second again while it has no payment yet, or not what the file expects. */
async function settled(
  read: () => Promise<OrderRead>,
  check: (order: OrderData | null) => SandboxCheck[],
  settleMs: number,
  signal: AbortSignal | undefined,
): Promise<{ state: OrderRead['state']; data: OrderData | null; checks: SandboxCheck[] }> {
  const ends = performance.now() + settleMs;
  for (;;) {
    const answer = await read();
    const data = answer.state === 'found' ? answer.order : null;
    const checks = check(data);
    const waiting =
      data === null ||
      !(saysPaid(data.status) || saysNotPaid(data.status)) ||
      checks.some((one) => one.against === 'file' && one.state !== 'matches');
    if (!waiting || signal?.aborted || performance.now() + ASK_AGAIN_MS > ends) {
      return { state: answer.state, data, checks };
    }
    await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS));
  }
}

interface Purchase {
  paid: Paid | null;
  pressed: boolean;
  /** When, by this machine's clock. */
  pressedAt: number;
  gate: PageGate | null;
}

/** What a run that placed nothing came to. */
function without(result: RunResult, { paid, pressed, gate }: Purchase): [SandboxStatus, ReasonCode] {
  if (paid && paid.status !== 'placed') return [paid.status, paid.reason];
  if (pressed) return ['failed', 'no_order_page'];
  if (result.status === 'error') return ['failed', 'run_failed'];
  if (result.ended_by !== 'stop_point') return ['not_reached', 'stopped_before_payment'];
  if (result.status !== 'passed') return ['not_reached', 'checks_failed'];
  return gate ? ['failed', 'script_failed'] : ['refused', 'page_not_held'];
}

export async function runSandboxWithLimits(
  file: SandboxFile,
  options: SandboxOptions,
  limits: SandboxLimits,
): Promise<SandboxReport> {
  const { journey, expect } = file;
  const agent = options.agent ?? journey.agents[0];
  // The file's own rules, for a caller that has made one by hand.
  if (journey.stop_before !== 'payment' || journey.mode !== 'standard' || !agent) {
    throw new Error('A sandbox purchase needs a standard journey that stops at the payment page.');
  }
  const startedAt = new Date().toISOString();
  const { origin } = new URL(journey.site);
  const allowLocalhost = options.allowLocalhost === true;
  // One for the browser and for what is read here, so that both reach the store at the same addresses.
  const hosts = new HostChecker({ allowLocalhost });
  const fetch: StoreFetch = storeFetch({ allowLocalhost, hosts });
  let declaration: Declaration | null = null;
  const declared = async () => {
    const read = await readDeclaration(origin, fetch);
    if (read.ok) declaration = read.declaration;
    return read;
  };

  const finish = async (
    status: SandboxStatus,
    reason: ReasonCode | null,
    over: Partial<SandboxReport> = {},
  ): Promise<SandboxReport> => {
    const checks = over.checks ?? [];
    const report: SandboxReport = {
      version: 1,
      journey: journey.name,
      site: journey.site,
      agent: null,
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      engine_version: ENGINE_VERSION,
      status,
      passed: passes(status, over.order?.data ?? null, checks),
      reason: reason && { code: reason, message: REASONS[reason] },
      declaration,
      pressed: false,
      run: null,
      order: null,
      checks,
      held_back: [],
      ...over,
    };
    // A page can put the card in an address and a store in its data. Neither gets it into the report.
    const text = JSON.stringify(
      report,
      (_, value: unknown) => (typeof value === 'string' ? withoutCard(value) : value),
      2,
    );
    await mkdir(options.outDir, { recursive: true });
    await writeFile(join(options.outDir, SANDBOX_REPORT_FILE), `${text}\n`, 'utf8');
    return JSON.parse(text) as SandboxReport;
  };

  const first = await declared();
  if (!first.ok) return finish('refused', first.refusal);

  const purchase: Purchase = { paid: null, pressed: false, pressedAt: 0, gate: null };
  let liveKeySeen = false;
  const { agent: _, ...forRun } = options;
  const result = await runOnceAndHandOver(
    { ...journey, runs: 1, goal: goalFor(journey, agent) },
    agent,
    forRun,
    {
      limitMs: BEFORE_PRESS_MS + limits.orderPageMs,
      hosts,
      heard: (json) => {
        liveKeySeen ||= holdsLiveKey(json);
      },
      hold: async (page) => {
        const gate = new PageGate(page, origin);
        await gate.install();
        purchase.gate = gate;
      },
      run: async ({ page, signal }) => {
        if (!purchase.gate) return;
        purchase.paid = await pay({
          page,
          gate: purchase.gate,
          origin,
          declared,
          liveKeySeen: () => liveKeySeen,
          orderPageMs: limits.orderPageMs,
          signal,
          onPress: () => {
            purchase.pressed = true;
            purchase.pressedAt = Date.now();
          },
        });
      },
    },
  );

  const { paid, pressed, pressedAt, gate } = purchase;
  const about = {
    agent: result.agent,
    run: { run_id: result.run_id, status: result.status, ended_by: result.ended_by, cause: result.cause },
    pressed,
    held_back: gate?.heldBack ?? [],
  };
  if (paid?.status !== 'placed') {
    const [status, reason] = without(result, purchase);
    return finish(status, reason, about);
  }

  const { number, shown, declined } = paid;
  const orderUrl = (declaration as Declaration | null)?.order_url ?? first.declaration.order_url;
  const { state, data, checks } = await settled(
    () => readOrder(origin, orderUrl, number, fetch),
    (order) => compare(order, shown, expect),
    limits.settleMs,
    options.signal,
  );
  // The store's own data decides, whatever its page said: whether there is such an order, whether it was
  // paid for, and whether it is the one that was just placed. A page may name an older one, as one that
  // shows the shopper's orders does when it has declined the card.
  const order = { number, data };
  if (state === 'none') return finish('failed', 'no_such_order', { ...about, order });
  const older = data?.placed_at != null && Date.parse(data.placed_at) < pressedAt - CLOCKS_MS;
  if (saysNotPaid(data?.status ?? null) || (declined && (data === null || older))) {
    return finish('failed', 'payment_declined', { ...about, order });
  }
  if (older) return finish('failed', 'older_order', { ...about, order });
  return finish('placed', null, { ...about, order, checks });
}

/**
 * Make one sandbox purchase: run the journey once with the chosen agent and, if it reached the
 * payment page and passed, place one test order on a store that declares itself a test store.
 * Writes `sandbox.json` and returns the same. Rejects only when that file cannot be written.
 */
export function runSandbox(file: SandboxFile, options: SandboxOptions): Promise<SandboxReport> {
  return runSandboxWithLimits(file, options, LIMITS);
}
