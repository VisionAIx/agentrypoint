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
  networkLog,
  resolveAgent,
  shortAddress,
  startEgressProxy,
} from '@agentrypoint/harness';
import { evaluateChecks, isFalseSuccess } from '@agentrypoint/judge';
import { createModelClient } from '@agentrypoint/models';
import {
  type AgentIdentity,
  type AgentRef,
  type CheckOutcome,
  type CheckSummary,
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
import { launchRunBrowser, openRunPage } from './browser.ts';
import { allowance, bounded, effortOf, type RunTuning, screenshotName, within } from './limits.ts';
import { redactor } from './redact.ts';
import type { RunOptions, RunTrace, TraceConnection } from './types.ts';
import { ENGINE_VERSION } from './version.ts';

const SCREENSHOT_MS = 5000;
const STOP_MS = 3000;
const CLOSE_MS = 10_000;
/**
 * Once a run has used up its time, everything still to be tried on the page shares this much: a
 * last screenshot, the checks and the adapter's own tidying. Closing the browser comes after it.
 */
const WRAP_UP_MS = 3500;
const LATE_FREE_MS = 700;
const LATE_SCREENSHOT_MS = 1500;
const LATE_JUDGE_MS = 2000;
const LATE_STOP_MS = 1000;
const MAX_CONCURRENCY = 8;
const CANCELLED = 'The run was cancelled.';

function brief(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message.split('\n')[0] ?? '').replace(/\s+/g, ' ').trim().slice(0, 400) || 'Unknown error.';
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

/** The model for `judge` checks: the agent's own, or the default model for an agent that has none. */
function judgeModel(journey: Journey, agentModel: ModelClient | null, opts: RunOptions): ModelClient | null {
  if (agentModel) return agentModel;
  if (!journey.success.some((check) => 'judge' in check)) return null;
  const ref = opts.env.AGENTRYPOINT_MODEL?.trim();
  if (!ref) return null;
  try {
    return createModelClient(ref, opts.env, opts.modelOverride);
  } catch {
    return null;
  }
}

function lateChecks(checks: SuccessCheck[]): CheckOutcome[] {
  return checks.map((check) => ({
    check,
    passed: false,
    detail: 'The run ran out of time before this check could be made.',
  }));
}

function traceConnections(connections: EgressConnection[]): TraceConnection[] {
  return connections.map((entry) => {
    const out: TraceConnection = {
      via: entry.via,
      host: entry.host,
      port: entry.port,
      outcome: entry.outcome,
    };
    if (entry.method !== undefined) out.method = entry.method;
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

export async function runOnceWithTuning(
  journey: Journey,
  agent: AgentRef,
  opts: RunOptions,
  tuning: RunTuning,
): Promise<RunResult> {
  const runId = randomUUID();
  const runDir = join(opts.outDir, runId);
  const startedAt = new Date().toISOString();
  const clock = performance.now();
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
  let signals: RunSignals | null = null;
  let findings: Finding[] = [];
  let fault: string | null = null;
  let elapsedMs = 0;
  let video: string | null = null;
  let network: NetworkEntry[] = [];
  let connections: TraceConnection[] = [];
  /** Set once the run's time is up: how long each thing still to be tried may take. */
  let late: ((wantMs: number) => number) | null = null;
  /** A start or a step was left running, so the page may be busy with it. */
  let abandoned = false;

  let proxy: EgressProxy | null = null;
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let page: Page | null = null;
  let adapter: Adapter | null = null;

  try {
    if (problem) throw new Error(problem);
    if (opts.signal?.aborted) throw new Error(CANCELLED);
    await mkdir(runDir, { recursive: true });

    adapter = createAdapter(agent.harness);
    if (adapter.status === 'planned') throw new AdapterNotAvailableError(agent.harness);
    const model = identity.model ? createModelClient(identity.model, opts.env, opts.modelOverride) : null;
    if (agent.harness === 'playwright' && !model) {
      throw new Error(
        'No model is configured for this agent. Set AGENTRYPOINT_MODEL to a provider and model, for example openai/<model>, or name a model for the agent in the journey file.',
      );
    }

    proxy = await startEgressProxy({ allowLocalhost: opts.allowLocalhost === true });
    browser = await launchRunBrowser(proxy, opts.headed === true);
    const opened = await openRunPage(browser, proxy, runDir);
    context = opened.context;
    page = opened.page;
    const live = opened.page;
    const liveContext = opened.context;

    const deadline = clock + journey.limits.timeout_seconds * 1000;
    const bounds = () => ({
      stepMs: tuning.stepTimeoutMs,
      remainingMs: deadline - performance.now(),
      signal: opts.signal,
    });
    /** The page answers. False only after a start or a step was abandoned and the page stayed stuck. */
    let answering = true;
    const outOfTime = async (): Promise<void> => {
      endedBy = 'timeout';
      abandoned = true;
      late = allowance(WRAP_UP_MS);
      answering = await freePage(liveContext, live, late(LATE_FREE_MS));
    };

    const started = await bounded(
      adapter.start(journey, {
        page: live,
        journey,
        agent,
        model,
        runDir,
        allowLocalhost: opts.allowLocalhost === true,
      }),
      bounds(),
    );
    if (started.kind === 'failed') throw started.error;
    if (started.kind === 'aborted') {
      abandoned = true;
      throw new Error(CANCELLED);
    }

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
          late = allowance(WRAP_UP_MS);
          break;
        }
        const at = new Date().toISOString();
        const began = performance.now();
        const outcome = await bounded(adapter.step(), bounds());
        if (outcome.kind === 'failed') throw outcome.error;
        if (outcome.kind === 'aborted') {
          abandoned = true;
          throw new Error(CANCELLED);
        }

        if (outcome.kind === 'done') {
          const { record, done } = outcome.value;
          const shot = await screenshot(live, runDir, record.index, SCREENSHOT_MS);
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

        // The step is still going and will not be waited for. It is recorded, so the trace shows where the run stuck.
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
        const wait: (wantMs: number) => number = late ?? allowance(WRAP_UP_MS);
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

    const judge = judgeModel(journey, model, opts);
    const judging = (): Promise<CheckOutcome[]> =>
      evaluateChecks(live, journey.success, {
        goal: journey.goal,
        ...(judge ? { model: judge } : {}),
      });
    const wait = late as ((wantMs: number) => number) | null;
    if (wait) {
      // Time is up. A page that still answers gets a moment for its checks, not their usual limits.
      checks = answering
        ? await within(judging(), wait(LATE_JUDGE_MS), lateChecks(journey.success))
        : lateChecks(journey.success);
    } else {
      const judged = await bounded(judging(), {
        stepMs: journey.success.length * 30_000 + 90_000,
        remainingMs: Number.MAX_SAFE_INTEGER,
        signal: opts.signal,
      });
      if (judged.kind === 'aborted') throw new Error(CANCELLED);
      checks = judged.kind === 'done' ? judged.value : lateChecks(journey.success);
    }
  } catch (error) {
    fault = brief(error);
    endedBy = 'error';
    if (elapsedMs === 0) elapsedMs = performance.now() - clock;
  } finally {
    if (adapter && adapter.status === 'available') {
      try {
        const evidence = await adapter.evidence();
        signals = { ...evidence.signals, ended_by: endedBy, findings: evidence.findings };
        findings = evidence.findings;
      } catch {
        // Evidence that cannot be read is left out; the run's outcome stands.
      }
      const wait = late as ((wantMs: number) => number) | null;
      await within(adapter.stop(), wait ? wait(LATE_STOP_MS) : abandoned ? LATE_STOP_MS : STOP_MS, undefined);
      network = networkLog(adapter);
    }
    const recording = page?.video() ?? null;
    // Closing the context is what finishes the video file.
    if (context) await within(context.close(), CLOSE_MS, undefined);
    if (recording) {
      const from = await within(recording.path(), STOP_MS, null);
      try {
        if (from && (await stat(from)).size > 0) {
          await rename(from, join(runDir, 'video.webm'));
          video = 'video.webm';
        }
      } catch {
        video = null;
      }
    }
    if (browser) await within(browser.close(), CLOSE_MS, undefined);
    if (proxy) {
      connections = traceConnections(proxy.connections);
      await within(proxy.close(), STOP_MS, undefined);
    }
  }

  const passed = fault === null && checks.length > 0 && checks.every((check) => check.passed);
  let cause: FailureCause | null = null;
  let causeReason: string | null = null;
  let fix: Fix | null = null;
  if (fault === null && !passed && signals) {
    const diagnosis = diagnose(signals);
    cause = diagnosis.cause;
    causeReason = diagnosis.reason;
    fix = suggestFix(cause, signals);
  }

  const whole: RunResult = {
    run_id: runId,
    journey: journey.name,
    site: journey.site,
    agent: identity,
    origin: opts.origin ?? 'local',
    status: fault !== null ? 'error' : passed ? 'passed' : 'failed',
    ended_by: endedBy,
    agent_claim: claim,
    false_success: fault === null && isFalseSuccess(claim, checks),
    checks: fault === null ? checks : [],
    cause,
    cause_reason: causeReason,
    fix,
    effort: effortOf(steps, elapsedMs),
    findings,
    steps,
    evidence: { video, trace: 'trace.json', screenshots },
    started_at: startedAt,
    finished_at: new Date().toISOString(),
    engine_version: ENGINE_VERSION,
  };
  if (fault !== null) whole.error = fault;
  // No key leaves in error text: what is returned, written and emitted is the cleaned copy.
  const result = scrub(whole);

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
    // Without its files a run cannot be shown with evidence, so it is not reported as passed or failed.
    result.status = 'error';
    result.error = scrub(
      `The run's files could not be written: ${brief(error)}${fault ? ` (${fault})` : ''}`,
    );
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
