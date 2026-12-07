/**
 * Time limits for a run. Pure: no browser.
 *
 * A store may never finish loading and a model may never answer, so nothing the runner waits for is
 * waited for without a limit. Each step has its own limit inside the journey's overall one, and the
 * caller's abort signal ends the wait at once.
 */
import type { Effort, StepRecord } from '@agentrypoint/spec';

export interface RunTuning {
  /** How long one step may take before the run is ended. */
  stepTimeoutMs: number;
  /** How long all the success checks together may take. Thirty seconds unless set. */
  judgeTimeoutMs?: number;
  /** How long Chromium may take to start. Thirty seconds unless set. */
  launchTimeoutMs?: number;
}

export const DEFAULT_TUNING: RunTuning = { stepTimeoutMs: 30_000 };

/** How long all the success checks of a run may take together. */
export const JUDGE_LIMIT_MS = 30_000;
/** How long Chromium may take to start and open its first page. */
export const LAUNCH_LIMIT_MS = 30_000;

const MIN_STEP_SECONDS = 5;
const MAX_STEP_SECONDS = 600;

/**
 * The step limit, from `AGENTRYPOINT_STEP_TIMEOUT_SECONDS` when it holds a number of seconds from 5
 * to 600. A slow model needs longer than the default; anything else is ignored.
 */
export function tuningFromEnv(env: Record<string, string | undefined>): RunTuning {
  const text = env.AGENTRYPOINT_STEP_TIMEOUT_SECONDS?.trim() ?? '';
  if (!/^\d+$/.test(text)) return DEFAULT_TUNING;
  const seconds = Number(text);
  if (seconds < MIN_STEP_SECONDS || seconds > MAX_STEP_SECONDS) return DEFAULT_TUNING;
  return { ...DEFAULT_TUNING, stepTimeoutMs: seconds * 1000 };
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
