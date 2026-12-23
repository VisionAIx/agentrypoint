/**
 * Time limits for a run. Pure: no browser.
 *
 * A store may never finish loading and a model may never answer, so nothing the runner waits for is
 * waited for without a limit. Each step has its own limit inside the journey's overall one, and the
 * caller's abort signal ends the wait at once.
 */
import { JUDGE_CALL_LIMIT_MS, PAGE_CHECKS_LIMIT_MS } from '@agentrypoint/judge';
import type { Effort, Journey, StepRecord } from '@agentrypoint/spec';

export interface RunTuning {
  /**
   * How long one step may take before the run is ended. One call to a `judge` check's model has
   * the same limit, unless `judgeCallTimeoutMs` says otherwise.
   */
  stepTimeoutMs: number;
  /** How long one call to a `judge` check's model may take. The step limit unless set. */
  judgeCallTimeoutMs?: number;
  /** How long the success checks may spend on the page, all of them together. Twenty seconds unless set. */
  pageChecksTimeoutMs?: number;
  /** The most the checks' allowance can be, however many there are. Fifteen minutes unless set. */
  judgingCapMs?: number;
  /** How long Chromium may take to start. Thirty seconds unless set. */
  launchTimeoutMs?: number;
  /** After how long without an answer a model is asked the same thing again. Never unless set. */
  askAgainMs?: number;
}

export const DEFAULT_TUNING: RunTuning = { stepTimeoutMs: 30_000 };

export { JUDGE_CALL_LIMIT_MS, PAGE_CHECKS_LIMIT_MS };

/**
 * The most a run's checks may take after its time limit, however many `judge` checks it has:
 * fifteen minutes. One call at the longest step limit the engine accepts (600 seconds) still fits,
 * with the page checks, so no setting makes a single `judge` check impossible; and no journey can
 * hold a browser, or a worker's place, for more than that past its own limit for its checks. At the
 * usual step limit it is room for 29 `judge` checks, far more than a journey should need.
 */
export const JUDGING_CAP_MS = 900_000;
/** How long Chromium may take to start and open its first page. */
export const LAUNCH_LIMIT_MS = 30_000;

/** How long one call to a `judge` check's model may take: the step limit, so raising one raises the other. */
export function judgeCallLimitMs(tuning: RunTuning = DEFAULT_TUNING): number {
  return tuning.judgeCallTimeoutMs ?? tuning.stepTimeoutMs;
}

/** How long the success checks may spend on the page, all of them together. */
export function pageChecksLimitMs(tuning: RunTuning = DEFAULT_TUNING): number {
  return tuning.pageChecksTimeoutMs ?? PAGE_CHECKS_LIMIT_MS;
}

/**
 * The checks' allowance: how long after the journey's time limit the success checks may go on.
 * One call limit for each `judge` check, plus the page checks' limit, and never more than the cap.
 * Judging ends at the journey's deadline plus this, whether the agent finished early or ran out of
 * time, so the time taken to stop a run that ran out comes out of it too.
 */
export function judgingAllowanceMs(
  journey: Pick<Journey, 'success'>,
  tuning: RunTuning = DEFAULT_TUNING,
): number {
  const calls = journey.success.filter((check) => 'judge' in check).length;
  const wanted = judgeCallLimitMs(tuning) * calls + pageChecksLimitMs(tuning);
  return Math.min(tuning.judgingCapMs ?? JUDGING_CAP_MS, wanted);
}

const MIN_STEP_SECONDS = 5;
const MAX_STEP_SECONDS = 600;
const MIN_ASK_AGAIN_SECONDS = 1;
const MAX_ASK_AGAIN_SECONDS = 60;

/** A setting that is a whole number of seconds in its range, in milliseconds. Anything else is ignored. */
function secondsSetting(value: string | undefined, low: number, high: number): number | undefined {
  const text = value?.trim() ?? '';
  const seconds = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  return seconds >= low && seconds <= high ? seconds * 1000 : undefined;
}

/**
 * The settings a run takes from the environment. `AGENTRYPOINT_STEP_TIMEOUT_SECONDS`, from 5 to 600,
 * is the step limit: a slow model needs longer than the default.
 * `AGENTRYPOINT_MODEL_ASK_AGAIN_SECONDS`, from 1 to 60, is after how long a model that has not
 * answered is asked again.
 */
export function tuningFromEnv(env: Record<string, string | undefined>): RunTuning {
  const stepTimeoutMs = secondsSetting(
    env.AGENTRYPOINT_STEP_TIMEOUT_SECONDS,
    MIN_STEP_SECONDS,
    MAX_STEP_SECONDS,
  );
  const askAgainMs = secondsSetting(
    env.AGENTRYPOINT_MODEL_ASK_AGAIN_SECONDS,
    MIN_ASK_AGAIN_SECONDS,
    MAX_ASK_AGAIN_SECONDS,
  );
  return {
    ...DEFAULT_TUNING,
    ...(stepTimeoutMs === undefined ? {} : { stepTimeoutMs }),
    ...(askAgainMs === undefined ? {} : { askAgainMs }),
  };
}

/**
 * A step that ran out of time while the agent's model was answering: was the model the slow part?
 * The step limit is the measure of a model that is too slow, so it was when the step's own limit ran
 * out, however long the call itself had taken (the look at the page before it shares the step's
 * time). It was too when the journey's time ran out on a call as long as the step limit, which the
 * step limit itself normally ends first. A call still inside the step limit when the journey's own
 * time ran out was not: the journey ran out of time, which is a result.
 */
export function modelWasTooSlow(
  ended: 'step_timeout' | 'run_timeout',
  callAgeMs: number,
  stepTimeoutMs: number,
): boolean {
  return ended === 'step_timeout' || callAgeMs >= stepTimeoutMs;
}

/**
 * How a run's `error` opens, word for word, when the agent's model did not answer within the step
 * limit: the model was the slow part, not the site. A caller that sorts faults can match on it, as
 * on `JUDGE_NO_VERDICT`.
 */
export const AGENT_MODEL_TOO_SLOW = "The agent's model did not answer within the step limit.";

/**
 * The fault for an agent's model that was too slow. What is fixed comes first and the model's name
 * last, so a fault cut short loses only the end of the name.
 */
export function agentModelTooSlow(stepTimeoutMs: number, ref: string): string {
  return `${AGENT_MODEL_TOO_SLOW} This is not a result about the site. A slower model needs a longer limit: set AGENTRYPOINT_STEP_TIMEOUT_SECONDS. The run was stopped after ${Math.round(stepTimeoutMs / 1000)} seconds waiting for ${ref}.`;
}

export type Bounded<T> =
  | { kind: 'done'; value: T }
  | { kind: 'failed'; error: unknown }
  /** The step's own limit passed. */
  | { kind: 'step_timeout' }
  /** The journey's overall limit passed. */
  | { kind: 'run_timeout' }
  | { kind: 'aborted' };

export interface Bounds {
  stepMs: number;
  /** What is left of the journey's overall limit. Zero or less ends the wait at once. */
  remainingMs: number;
  signal?: AbortSignal;
}

/**
 * Wait for `work`, but no longer than the step limit, the time the journey has left, or the abort
 * signal allow. Never rejects, and work that fails after the wait is over is not left unhandled.
 */
export function bounded<T>(work: Promise<T>, bounds: Bounds): Promise<Bounded<T>> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const onAbort = (): void => finish({ kind: 'aborted' });
    const finish = (result: Bounded<T>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      bounds.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    work.then(
      (value) => finish({ kind: 'done', value }),
      (error: unknown) => finish({ kind: 'failed', error }),
    );
    if (bounds.signal?.aborted) {
      finish({ kind: 'aborted' });
      return;
    }
    bounds.signal?.addEventListener('abort', onAbort, { once: true });
    const runFirst = bounds.remainingMs <= bounds.stepMs;
    const wait = Math.max(0, Math.min(bounds.stepMs, bounds.remainingMs));
    timer = setTimeout(() => finish({ kind: runFirst ? 'run_timeout' : 'step_timeout' }), wait);
  });
}

/** Wait for `work` for at most `ms`. Late or failed work yields the fallback. Never rejects. */
export function within<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

const SMALLEST_WAIT_MS = 50;

/**
 * One total to spend across several waits. Each call returns how long the next wait may be: what
 * was asked for, or what is left of the total if that is less. A run that has used up its time
 * wraps up within the total, however many things it still has to try.
 */
export function allowance(totalMs: number): (wantMs: number) => number {
  const ends = performance.now() + totalMs;
  return (wantMs) => Math.max(SMALLEST_WAIT_MS, Math.min(wantMs, Math.round(ends - performance.now())));
}

/** `step-001.jpg` */
export function screenshotName(index: number): string {
  return `step-${String(index).padStart(3, '0')}.jpg`;
}

/** The effort score of a run: steps taken, seconds spent and tokens used. */
export function effortOf(steps: Pick<StepRecord, 'tokens_in' | 'tokens_out'>[], elapsedMs: number): Effort {
  return {
    steps: steps.length,
    seconds: Math.round(elapsedMs / 100) / 10,
    tokens: steps.reduce((sum, step) => sum + step.tokens_in + step.tokens_out, 0),
  };
}
