/**
 * One run, start to finish: a new browser, the observe-decide-act loop under its time limits, the
 * judge, the diagnosis and a suggested fix, then the result and the trace on disk.
 *
 * However a run ends, the browser is closed and a result is written. A run that fails is a
 * result, not an exception: an engine fault comes back as `status: 'error'` with `error` set.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { diagnose } from '@agentrypoint/diagnose';
import { suggestFix } from '@agentrypoint/fixer';
import {
  type Adapter,
  AdapterNotAvailableError,
  carriesCanary,
  createAdapter,
  type EgressConnection,
  type EgressProxy,
  type NetworkEntry,
  nameCarriesCanary,
  networkLog,
  resolveAgent,
  shortAddress,
  startEgressProxy,
} from '@agentrypoint/harness';
import {
  type CartData,
  claimNotTested,
  evaluateChecks,
  FAULT_TEXT_LIMIT,
  isFalseSuccess,
  JudgeNoVerdictError,
  noJudgeModel,
  readBasketSnapshot,
  snapshotOf,
} from '@agentrypoint/judge';
import { createModelClient } from '@agentrypoint/models';
import {
  type AgentIdentity,
  type AgentRef,
  type BasketSnapshot,
  type CheckOutcome,
  type CheckSummary,
  DEFAULT_SCREEN,
  type EndedBy,
  type FailureCause,
  FIDELITY_LABELS,
  type Finding,
  type Fix,
  type Journey,
  type ModelClient,
  type RunEvent,
  type RunResult,
  type RunSignals,
  type StepRecord,
  type SuccessCheck,
  summarise,
} from '@agentrypoint/spec';
import type { Browser, BrowserContext, Page } from 'playwright';
import { type AfterJudged, handOver, hearJson } from './after-judged.ts';
import { launchRunBrowser, openRunPage } from './browser.ts';
import { CLOSE_LIMITS, closeLimitMs, closeRun } from './close.ts';
import {
  agentModelTooSlow,
  allowance,
  bounded,
  DEFAULT_TUNING,
  effortOf,
  judgeCallLimitMs,
  judgingAllowanceMs,
  LAUNCH_LIMIT_MS,
  modelWasTooSlow,
  pageChecksLimitMs,
  type RunTuning,
  screenshotName,
  within,
} from './limits.ts';
import { browserPid, forgetBrowser, groupAlive, isAlive, killBrowser, trackBrowser } from './processes.ts';
import { redactor } from './redact.ts';
import type { RunOptions, RunTrace, TraceConnection } from './types.ts';
import { ENGINE_VERSION } from './version.ts';
import { type Watched, watched } from './watched.ts';

const SCREENSHOT_MS = 5000;
/** How long the store may take to say what the basket holds, when no check has asked it already. */
const BASKET_MS = 5000;
/**
 * Once a run has used up its time, stopping it shares this much: freeing a page that is stuck on a
 * navigation, and a last screenshot. It comes out of the checks' allowance, which is counted from
 * the journey's time limit. Closing the browser comes after the checks.
 */
const WRAP_UP_MS = 3500;
const LATE_FREE_MS = 700;
const LATE_SCREENSHOT_MS = 1500;
/** The least time a wait is given, so that what is quick can still be done. */
const SMALLEST_WAIT_MS = 50;
/**
 * How long after its own limit a browser's start may take to end: Playwright ending a process that
 * did not start in time, or a browser that did start saying what its process id is.
 */
const LAUNCH_SETTLE_MS = 4000;
/**
 * Playwright's own limit on a start is this much longer than the run's, so that the run's limit is
 * always the one that is reported, and Playwright's is what ends a process that never came up.
 */
const LAUNCH_BACKSTOP_MS = 250;
const MAX_CONCURRENCY = 8;
const CANCELLED = 'The run was cancelled.';

/**
 * The fault for a run whose browser closed, or was ended, before the run's first step: while the
 * browser was being set up or the site was first opening. A caller that sorts faults can match on it.
 */
export const BROWSER_CLOSED_WHILE_STARTING = 'The browser closed while the run was starting.';

/** A fault's first line, at most `FAULT_TEXT_LIMIT` characters: what a result's `error` holds. */
function brief(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (
    (message.split('\n')[0] ?? '').replace(/\s+/g, ' ').trim().slice(0, FAULT_TEXT_LIMIT) || 'Unknown error.'
  );
}

/** Who the agent is. An agent that cannot be worked out still gets a name, so the fault can be reported against it. */
function identify(
  agent: AgentRef,
  env: RunOptions['env'],
): { identity: AgentIdentity; problem: string | null } {
  try {
    return { identity: resolveAgent(agent, env), problem: null };
  } catch (error) {
    return {
      identity: {
        profile: agent.profile ?? agent.harness,
        label: FIDELITY_LABELS.generic,
        harness: agent.harness,
        model: agent.model ?? null,
        fidelity: 'generic',
      },
      problem: brief(error),
    };
  }
}

/**
 * The model for `judge` checks: the agent's own, or the default model for an agent that has none;
 * none for a journey with no `judge` check. A journey that has one, and no model to ask, cannot be
 * judged: it is refused (`JudgeNoVerdictError`), and the fault says whether no model was named or
 * the one named could not be set up.
 */
function judgeModel(journey: Journey, agentModel: ModelClient | null, opts: RunOptions): ModelClient | null {
  if (!journey.success.some((check) => 'judge' in check)) return null;
  if (agentModel) return agentModel;
  const ref = opts.env.AGENTRYPOINT_MODEL?.trim();
  if (!ref) throw noJudgeModel();
  try {
    return createModelClient(ref, opts.env, opts.modelOverride);
  } catch (error) {
    throw noJudgeModel(brief(error));
  }
}

function lateChecks(checks: SuccessCheck[]): CheckOutcome[] {
  return checks.map((check) => ({
    check,
    passed: false,
    detail: 'The run ran out of time before this check could be made.',
  }));
}

/**
 * The proxy's connections, as the trace records them. Each that carried the canary is marked, in
 * any case: in its address, in its host name (which a browser writes in small letters), or only in
 * the name it gave in its `Host` header.
 */
export function traceConnections(connections: EgressConnection[]): TraceConnection[] {
  return connections.map((entry) => {
    const out: TraceConnection = {
      via: entry.via,
      host: entry.host,
      port: entry.port,
      outcome: entry.outcome,
    };
    if (entry.method !== undefined) out.method = entry.method;
    if (nameCarriesCanary(entry.host) || nameCarriesCanary(entry.named)) out.canary = true;
    if (entry.url !== undefined) {
      out.url = shortAddress(entry.url);
      if (carriesCanary(entry.url)) out.canary = true;
    }
    if (entry.reason !== undefined) out.reason = entry.reason;
    return out;
  });
}

async function screenshot(
  page: Page,
  runDir: string,
  index: number,
  timeout: number,
): Promise<string | null> {
  const name = screenshotName(index);
  try {
    await page.screenshot({ path: join(runDir, name), type: 'jpeg', quality: 60, timeout });
    return name;
  } catch {
    return null;
  }
}

/**
 * A page that is waiting for a navigation answers nothing else: no screenshot, no check. Abandon
 * whatever it is loading, then say whether it answers. Used only once a run's time is up.
 */
async function freePage(context: BrowserContext, page: Page, ms: number): Promise<boolean> {
  const stop = async (): Promise<void> => {
    const session = await context.newCDPSession(page);
    try {
      await session.send('Page.stopLoading');
    } finally {
      await session.detach().catch(() => undefined);
    }
  };
  await within(stop(), ms, undefined);
  return within(
    page.evaluate('1').then(() => true),
    ms,
    false,
  );
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/**
 * How long after its journey's time limit a run may go on, at most, in seconds. The journey's
 * `timeout_seconds` bounds the agent's part: opening the site and taking steps. The checks'
 * allowance and closing the browser come on top. A browser start that was given up on is waited
 * for instead of the checks, never as well, and for less time than any allowance at the usual limits.
 */
function overrunSeconds(journey: Pick<Journey, 'success'>, tuning: RunTuning): number {
  const after = Math.max(judgingAllowanceMs(journey, tuning), LAUNCH_BACKSTOP_MS + LAUNCH_SETTLE_MS);
  return Math.ceil((after + closeLimitMs()) / 1000);
}

/**
 * How long a run may go on after its journey's time limit, at most, for a journey with one `judge`
 * check, at the usual limits: 65 seconds. A journey's own bound depends on its checks and on the
 * step limit: `runTimeBoundSeconds` gives it, and is what a caller watching over runs should use.
 */
export const RUN_OVERRUN_LIMIT_SECONDS = overrunSeconds({ success: [{ judge: 'one' }] }, DEFAULT_TUNING);

/**
 * The longest a run of this journey can take, start to finish, in seconds, under these limits. A
 * caller that watches over runs can use it as its own limit: a run still going after this is stuck.
 */
export function runTimeBoundSeconds(
  journey: Pick<Journey, 'limits' | 'success'>,
  tuning: RunTuning = DEFAULT_TUNING,
): number {
  return journey.limits.timeout_seconds + overrunSeconds(journey, tuning);
}

/**
 * Every result is finished here, and nowhere else. A run the engine could not finish
 * (`status: 'error'`) says nothing about the site, so it carries no cause, no fix, no false success
 * and no passed or failed checks, whichever way it came to be an error: a fault during the run, or
 * files that could not be written after it. Nor does it carry a basket. It ended by `error`, whatever
 * the agent's part did.
 */
function finalised(result: RunResult): RunResult {
  if (result.status !== 'error') return result;
  const { basket: _, ...rest } = result;
  return {
    ...rest,
    ended_by: 'error',
    checks: [],
    cause: null,
    cause_reason: null,
    fix: null,
    false_success: false,
  };
}

/**
 * `after` is given by `./sandbox.ts` and nowhere else: see `after-judged.ts`. It comes on top of the
 * longest a run can take.
 */
export async function runOnceWithTuning(
  journey: Journey,
  agent: AgentRef,
  opts: RunOptions,
  tuning: RunTuning,
  after: AfterJudged | null = null,
): Promise<RunResult> {
  const runId = randomUUID();
  const runDir = join(opts.outDir, runId);
  const startedAt = new Date().toISOString();
  const clock = performance.now();
  const callLimitMs = judgeCallLimitMs(tuning);
  const launchLimitMs = tuning.launchTimeoutMs ?? LAUNCH_LIMIT_MS;
  // Everything that leaves the run goes through this first: the result, the trace and every event.
  const scrub = redactor(opts.env, opts.modelOverride);
  const emit = (event: RunEvent): void => {
    try {
      opts.onEvent?.(scrub(event));
    } catch {
      // A listener's fault is not the run's.
    }
  };

  const { identity, problem } = identify(agent, opts.env);
  emit({ type: 'run_started', run_id: runId, agent: identity });

  const steps: StepRecord[] = [];
  const screenshots: string[] = [];
  let endedBy: EndedBy = 'error';
  let claim: RunResult['agent_claim'] = null;
  let checks: CheckOutcome[] = [];
  let basket: BasketSnapshot | null = null;
  let signals: RunSignals | null = null;
  let findings: Finding[] = [];
  let fault: string | null = null;
  let elapsedMs = 0;
  let video: string | null = null;
  let network: NetworkEntry[] = [];
  let connections: TraceConnection[] = [];
  /** Set once the run's time is up: how long each thing still to be tried may take. */
  let late: ((wantMs: number) => number) | null = null;
  /** The checks' allowance ran out before they were all made: the agent's claim was never tested. */
  let unjudged = false;
  /** The run is over: a browser that turns up after this is not given a page. */
  let over = false;
  /** The run has closed everything it had. A browser that turns up after this has nobody to close it. */
  let closedUp = false;
  /** Starting the browser, once it has been asked for, and the latest that can end. Never rejects. */
  let opening: { ended: Promise<void>; by: number } | null = null;
  const announce = (pid: number): void => {
    try {
      opts.onBrowser?.({ pid });
    } catch {
      // A listener's fault is not the run's.
    }
  };

  let proxy: EgressProxy | null = null;
  const held: {
    browser: Browser | null;
    pid: number | null;
    context: BrowserContext | null;
    page: Page | null;
  } = {
    browser: null,
    pid: null,
    context: null,
    page: null,
  };
  let adapter: Adapter | null = null;
  /** The models the run calls. Every call still going when the run ends is ended with it. */
  const models: Watched[] = [];

  try {
    if (problem) throw new Error(problem);
    if (opts.signal?.aborted) throw new Error(CANCELLED);
    await mkdir(runDir, { recursive: true });

    adapter = createAdapter(agent.harness);
    if (adapter.status === 'planned') throw new AdapterNotAvailableError(agent.harness);
    const own = identity.model ? createModelClient(identity.model, opts.env, opts.modelOverride) : null;
    if (agent.harness === 'playwright' && !own) {
      throw new Error(
        'No model is configured for this agent. Set AGENTRYPOINT_MODEL to a provider and model, for example openai/<model>, or name a model for the agent in the journey file.',
      );
    }
    const model = own ? watched(own, tuning.askAgainMs) : null;
    if (model) models.push(model);
    // A run whose `judge` checks have no model to ask cannot be judged, so it is refused here,
    // before the browser starts, not after the agent has spent its time.
    const chosen = judgeModel(journey, own, opts);

    const deadline = clock + journey.limits.timeout_seconds * 1000;
    // The checks end no later than this, however the agent's part ended: the allowance is counted
    // from the deadline, never afresh after a screenshot or after stopping a run that ran out.
    const judgingEnds = deadline + judgingAllowanceMs(journey, tuning);
    /** At most `wantMs`, and never past the end of the checks' allowance. */
    const beforeJudgingEnds = (wantMs: number): number =>
      Math.max(SMALLEST_WAIT_MS, Math.min(wantMs, Math.round(judgingEnds - performance.now())));
    const bounds = (stepMs: number) => ({
      stepMs,
      remainingMs: deadline - performance.now(),
      signal: opts.signal,
    });

    // Starting the browser has a limit too, and can be cancelled. The start itself cannot be
    // interrupted, so a run that gives up on it waits, when it closes, for the start to end: the
    // browser is then either in hand, to be closed like any other, or was never started.
    const egress = await startEgressProxy({
      allowLocalhost: opts.allowLocalhost === true,
      ...(after?.hosts ? { hosts: after.hosts } : {}),
    });
    proxy = egress;

    // A browser that closes, or is ended, before the first step ends the run at once. The start is
    // not waited for: a call to a browser that dies during it may never come back (Playwright's
    // `newPage()` does not, when the browser dies while it is making the page), and the run would
    // then wait out the journey's whole time limit for nothing. Playwright says the browser has
    // disconnected before it fails the calls that were waiting on it, so this is what the run reports.
    let browserClosed = (): void => undefined;
    const closedWhileStarting = new Promise<never>((_, reject) => {
      browserClosed = () => reject(new Error(BROWSER_CLOSED_WHILE_STARTING));
    });
    closedWhileStarting.catch(() => undefined);

    const startMs = Math.max(1, Math.min(launchLimitMs, deadline - performance.now()));
    const start = (async (): Promise<Page> => {
      const browser = await launchRunBrowser(egress, opts.headed === true, startMs + LAUNCH_BACKSTOP_MS);
      held.browser = browser;
      browser.once('disconnected', browserClosed);
      if (!browser.isConnected()) browserClosed();
      const pid = await browserPid(browser);
      held.pid = pid;
      // An id that comes back after the browser has gone, or after the run is over, is neither kept
      // nor announced: the run may already have closed up without it, and nothing would take it off
      // the list again, and a caller told of it then would be told of a browser it cannot end.
      const gone = !browser.isConnected();
      if (pid !== null && !gone && !over) {
        trackBrowser(pid);
        announce(pid);
      }
      if (over) {
        // The run gave up on this start and will close the browser itself. Only if it has already
        // finished closing, having waited as long as it could, is the browser ended here.
        if (closedUp) {
          if (pid !== null) killBrowser(pid, CLOSE_LIMITS.killMs);
          await within(browser.close(), CLOSE_LIMITS.browserMs, undefined);
          // One that survives being killed is kept on the list, so that it can still be seen and ended.
          if (pid !== null && isAlive(pid)) trackBrowser(pid);
        }
        throw new Error('The run was over before the browser had started.');
      }
      // A browser that has gone is not given a page: its run is ending with this fault already.
      if (gone) throw new Error(BROWSER_CLOSED_WHILE_STARTING);
      const opened = await openRunPage(browser, egress, runDir, journey.screen ?? DEFAULT_SCREEN);
      held.context = opened.context;
      held.page = opened.page;
      return opened.page;
    })();
    const startOrClose = Promise.race([start, closedWhileStarting]);
    opening = {
      // A browser that has gone is in hand already: there is nothing left to wait for.
      ended: startOrClose.then(
        () => undefined,
        () => undefined,
      ),
      by: performance.now() + startMs + LAUNCH_BACKSTOP_MS + LAUNCH_SETTLE_MS,
    };
    const launched = await bounded(startOrClose, bounds(launchLimitMs));
    if (launched.kind === 'failed') throw launched.error;
    if (launched.kind === 'aborted') throw new Error(CANCELLED);
    if (launched.kind !== 'done') {
      throw new Error(
        launched.kind === 'run_timeout'
          ? `Chromium had not started when the journey's time limit of ${journey.limits.timeout_seconds} seconds passed.`
          : `Chromium did not start within ${Math.round(launchLimitMs / 1000)} seconds.`,
      );
    }
    const live = launched.value;
    const liveContext = held.context as BrowserContext;
    const allHeard = after?.heard ? hearJson(liveContext, after.heard) : null;

    /** The page answers. False only after a start or a step was abandoned and the page stayed stuck. */
    let answering = true;
    const outOfTime = async (): Promise<void> => {
      // The agent's part is over: a call to its model that is still going is ended, not left running.
      model?.abandon();
      endedBy = 'timeout';
      late = allowance(beforeJudgingEnds(WRAP_UP_MS));
      answering = await freePage(liveContext, live, late(LATE_FREE_MS));
    };

    // Opening the site is still part of the start.
    const started = await bounded(
      Promise.race([
        adapter.start(journey, {
          page: live,
          journey,
          agent,
          model: model ? model.client : null,
          runDir,
          allowLocalhost: opts.allowLocalhost === true,
          ...(opts.signer ? { signer: opts.signer } : {}),
        }),
        closedWhileStarting,
      ]),
      bounds(tuning.stepTimeoutMs),
    );
    if (started.kind === 'failed') throw started.error;
    if (started.kind === 'aborted') throw new Error(CANCELLED);

    if (started.kind !== 'done') {
      // The site never finished opening.
      await outOfTime();
    } else {
      for (;;) {
        if (steps.length >= journey.limits.max_steps) {
          endedBy = 'step_limit';
          break;
        }
        if (performance.now() >= deadline) {
          endedBy = 'timeout';
          late = allowance(beforeJudgingEnds(WRAP_UP_MS));
          break;
        }
        const at = new Date().toISOString();
        const began = performance.now();
        const outcome = await bounded(adapter.step(), bounds(tuning.stepTimeoutMs));
        if (outcome.kind === 'failed') throw outcome.error;
        if (outcome.kind === 'aborted') throw new Error(CANCELLED);

        if (outcome.kind === 'done') {
          const { record, done } = outcome.value;
          const shot = await screenshot(live, runDir, record.index, beforeJudgingEnds(SCREENSHOT_MS));
          if (shot) {
            record.screenshot = shot;
            screenshots.push(shot);
          }
          steps.push(record);
          emit({ type: 'step', run_id: runId, step: record });
          if (done) {
            endedBy = done.ended_by;
            claim = done.claim;
            break;
          }
          continue;
        }

        // The step ran past its own limit, or the journey's. What it was waiting for decides what
        // that means. The step's own limit running out while the model is answering says nothing
        // about the shop: the model was the slow part, and that is the engine's fault, not a result.
        // A call still inside the step limit when the journey's time ran out is not: the journey ran
        // out of time, as it does when the page is the slow part.
        if (model?.waiting() && modelWasTooSlow(outcome.kind, model.callAgeMs(), tuning.stepTimeoutMs)) {
          throw new Error(agentModelTooSlow(tuning.stepTimeoutMs, model.client.ref));
        }

        // It ran out of time on the page, or with the model inside its limit. The step is recorded,
        // so the trace shows where the run stuck.
        const ms = Math.round(performance.now() - began);
        await outOfTime();
        const index = steps.length + 1;
        const record: StepRecord = {
          index,
          at,
          url: live.url(),
          action: { type: 'wait', seconds: 0 },
          outcome: 'failed',
          note:
            outcome.kind === 'step_timeout'
              ? `The step did not finish within ${Math.round(tuning.stepTimeoutMs / 1000)} seconds, so the run was stopped.`
              : `The journey's time limit of ${journey.limits.timeout_seconds} seconds passed during this step, so the run was stopped.`,
          ms,
          tokens_in: 0,
          tokens_out: 0,
        };
        const wait: (wantMs: number) => number = late ?? allowance(beforeJudgingEnds(WRAP_UP_MS));
        const shot = answering ? await screenshot(live, runDir, index, wait(LATE_SCREENSHOT_MS)) : null;
        if (shot) {
          record.screenshot = shot;
          screenshots.push(shot);
        }
        steps.push(record);
        emit({ type: 'step', run_id: runId, step: record });
        break;
      }
    }
    elapsedMs = performance.now() - clock;

    // The judge. The harness is still on the page and its rules still apply: it is removed only
    // when the run is closed, after the last check and the last screenshot, once the browser has gone.
    // Each call to its model has the step limit (inside `evaluateChecks`), and the page checks share
    // one limit, so the checks fit in their allowance. A judge model that gives no clear yes or no,
    // or none within its limit, fails the judging (`JudgeNoVerdictError`): an engine fault. Its
    // model was chosen before the browser started.
    const judge = chosen ? watched(chosen, tuning.askAgainMs) : null;
    if (judge) models.push(judge);
    /** The store's cart data as a check read it: null when it gave none, undefined when none asked. */
    let cart: CartData | null | undefined;
    if (late && !answering) {
      // The page is stuck: none of its checks can be made.
      checks = lateChecks(journey.success);
    } else {
      const judged = await bounded(
        evaluateChecks(live, journey.success, {
          goal: journey.goal,
          ...(judge ? { model: judge.client } : {}),
          onCart: (read) => {
            cart = read;
          },
          limits: { callMs: callLimitMs, pageMs: pageChecksLimitMs(tuning) },
        }),
        {
          // Counted from the journey's deadline, on both paths: never a fresh window.
          stepMs: Math.max(0, judgingEnds - performance.now()),
          remainingMs: Number.MAX_SAFE_INTEGER,
          signal: opts.signal,
        },
      );
      if (judged.kind === 'aborted') throw new Error(CANCELLED);
      if (judged.kind === 'failed') throw judged.error;
      if (judged.kind === 'done') {
        // The agent says it is done, and all there is against it is a basket nobody could read: that
        // is no result either way.
        const untested = claimNotTested(claim, judged.value);
        if (untested) throw new Error(untested);
        checks = judged.value;
      } else if (judge?.waiting() && judge.callAgeMs() >= callLimitMs) {
        // The judge's model had used up its own limit: it was the slow part, not the page.
        throw new JudgeNoVerdictError(
          `${chosen?.ref} did not answer within ${Math.round(callLimitMs / 1000)} seconds.`,
        );
      } else {
        // The allowance ran out while the page, or a model still inside its own limit, was being
        // waited for: the run ran out of time. That is a result, as a time-out during a step is.
        endedBy = 'timeout';
        unjudged = true;
        checks = lateChecks(journey.success);
      }
      // What the basket held, as evidence beside the verdict, which stands whatever comes of this.
      // The checks' own reading is used when they made one. Otherwise the store is asked now, in what
      // is left of the checks' allowance; no answer, or a run cancelled meanwhile, leaves it out.
      if (cart) {
        basket = snapshotOf(cart, journey.site);
      } else if (cart === undefined) {
        const read = await bounded(readBasketSnapshot(live, journey.site), {
          stepMs: BASKET_MS,
          remainingMs: judgingEnds - performance.now(),
          signal: opts.signal,
        });
        if (read.kind === 'done') basket = read.value;
      }
    }

    // Only for `@agentrypoint/sandbox`: see `after-judged.ts`. In every other run the harness stays on
    // the page until the browser has gone.
    const harness = adapter;
    const good = endedBy === 'stop_point' && checks.length > 0 && checks.every((check) => check.passed);
    if (after && good && journey.stop_before === 'payment') {
      await handOver(after, {
        page: live,
        egress,
        ...(allHeard ? { allHeard } : {}),
        result: {
          run_id: runId,
          journey: journey.name,
          site: journey.site,
          agent: identity,
          ended_by: 'stop_point',
          checks,
          basket,
        },
        models,
        takeOff: () => harness.stop(),
        ...(opts.signal ? { signal: opts.signal } : {}),
      });
    }
  } catch (error) {
    fault = brief(error);
    endedBy = 'error';
    if (elapsedMs === 0) elapsedMs = performance.now() - clock;
  } finally {
    over = true;
    // Nothing waits on a model once the run is over: a call given up on at a limit, or still going
    // when the run failed or was cancelled, is ended now, so no request is left open behind it.
    for (const watcher of models) watcher.abandon();
    const usable = adapter !== null && adapter.status === 'available' ? adapter : null;
    if (usable) {
      try {
        const evidence = await usable.evidence();
        // Every finding goes in the result. The signals keep the adapter's own list, the findings
        // the diagnosis may count: an off-site block only counts as the page diverting the agent
        // when the page named where it went.
        signals = { ...evidence.signals, ended_by: endedBy };
        findings = evidence.findings;
      } catch {
        // Evidence that cannot be read is left out; the run's outcome stands.
      }
    }
    // A start that was given up on is still going. It is waited for, so that the browser it
    // started, if it started one, is in hand and is closed below before the run returns.
    const starting = opening as { ended: Promise<void>; by: number } | null;
    if (starting) {
      await within(starting.ended, Math.max(0, starting.by - performance.now()), undefined);
    }
    const recording = held.page?.video() ?? null;
    const { context, browser, pid } = held;
    const closed = await closeRun({
      ...(context ? { closeContext: () => context.close() } : {}),
      // Closing the context is what finishes the video file.
      afterContext: async () => {
        if (!recording) return;
        const from = await recording.path();
        if ((await stat(from)).size > 0) {
          await rename(from, join(runDir, 'video.webm'));
          video = 'video.webm';
        }
      },
      ...(browser ? { closeBrowser: () => browser.close() } : {}),
      alive: () => pid !== null && isAlive(pid),
      kill: () => {
        if (pid !== null) killBrowser(pid, CLOSE_LIMITS.killMs);
      },
      // Where the browser has a process group of its own (not on Windows), what it started too.
      othersAlive: () => pid !== null && groupAlive(pid),
      ...(proxy ? { closeProxy: () => (proxy as EgressProxy).close() } : {}),
      // Last: the harness holds the page to its rules until there is no page.
      ...(usable ? { stop: () => usable.stop() } : {}),
    });
    closedUp = true;
    // A browser that survived being killed stays on the list, so that it can still be seen and ended.
    if (pid !== null && closed.gone) forgetBrowser(pid);
    if (usable) network = networkLog(usable);
    if (proxy) connections = traceConnections(proxy.connections);
  }

  const passed = fault === null && checks.length > 0 && checks.every((check) => check.passed);
  const status: RunResult['status'] = fault !== null ? 'error' : passed ? 'passed' : 'failed';
  let cause: FailureCause | null = null;
  let causeReason: string | null = null;
  let fix: Fix | null = null;
  if (status === 'failed' && signals) {
    const diagnosis = diagnose(signals);
    cause = diagnosis.cause;
    causeReason = diagnosis.reason;
    fix = suggestFix(cause, signals);
  }

  // No key leaves in error text: what is returned, written and emitted is the cleaned copy.
  let result = scrub(
    finalised({
      run_id: runId,
      journey: journey.name,
      site: journey.site,
      agent: identity,
      origin: opts.origin ?? 'local',
      // Said only when it is not the usual window, so that a desktop run reads as it always has.
      ...(journey.screen !== undefined && journey.screen !== DEFAULT_SCREEN
        ? { screen: journey.screen }
        : {}),
      status,
      ended_by: endedBy,
      agent_claim: claim,
      // A claim the checks never got to test is not shown to be false.
      false_success: !unjudged && isFalseSuccess(claim, checks),
      checks,
      cause,
      cause_reason: causeReason,
      fix,
      effort: effortOf(steps, elapsedMs),
      findings,
      ...(basket !== null ? { basket } : {}),
      steps,
      evidence: { video, trace: 'trace.json', screenshots },
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      engine_version: ENGINE_VERSION,
      ...(fault !== null ? { error: fault } : {}),
    }),
  );

  const trace: RunTrace = scrub({
    run_id: runId,
    journey: journey.name,
    site: journey.site,
    agent: identity,
    ended_by: endedBy,
    steps,
    signals,
    findings,
    network,
    connections,
  });
  try {
    await mkdir(runDir, { recursive: true });
    await writeJson(join(runDir, 'trace.json'), trace);
    await writeJson(join(runDir, 'result.json'), result);
  } catch (error) {
    // Without its files a run cannot be shown with evidence, so it is not reported as passed or
    // failed: it is an error like any other, and finished as one.
    result = finalised({
      ...result,
      status: 'error',
      error: scrub(`The run's files could not be written: ${brief(error)}${fault ? ` (${fault})` : ''}`),
    });
  }

  emit({ type: 'run_finished', run_id: runId, result });
  return result;
}

export async function runCheckWithTuning(
  journey: Journey,
  opts: RunOptions & { concurrency?: number },
  tuning: RunTuning,
): Promise<CheckSummary> {
  const queue: AgentRef[] = journey.agents.flatMap((agent) =>
    Array.from({ length: journey.runs }, () => agent),
  );
  const results: (RunResult | undefined)[] = new Array(queue.length);
  const wanted = Number.isFinite(opts.concurrency) ? Math.trunc(opts.concurrency as number) : 1;
  const lanes = Math.min(Math.max(wanted, 1), MAX_CONCURRENCY, Math.max(queue.length, 1));
  let next = 0;

  const lane = async (): Promise<void> => {
    // A cancelled check starts no more runs; the ones in flight end themselves.
    while (next < queue.length && !opts.signal?.aborted) {
      const index = next++;
      const agent = queue[index];
      if (!agent) continue;
      results[index] = await runOnceWithTuning(journey, agent, opts, tuning);
    }
  };
  await Promise.all(Array.from({ length: lanes }, lane));

  return summarise(
    journey,
    results.filter((result): result is RunResult => result !== undefined),
  );
}
