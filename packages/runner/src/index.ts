import type { AgentRef, CheckSummary, Journey, RunResult } from '@agentrypoint/spec';
import { tuningFromEnv } from './limits.ts';
import { runCheckWithTuning, runOnceWithTuning } from './run.ts';
import type { RunOptions } from './types.ts';

/**
 * How a run's `error` opens, word for word, when a `judge` check's model gave no clear yes or no:
 * the model, not the site. A caller that sorts faults can match on it.
 */
/**
 * How a run's `error` opens, word for word, when the agent said it was done and the basket could not
 * be read: the engine's shortcoming, not the site's. A caller that sorts faults can match on it.
 */
export { BASKET_NOT_READ, JUDGE_NO_VERDICT } from '@agentrypoint/judge';
export { type BrowserStatus, browserStatus, VIDEO_SIZE, VIEWPORT } from './browser.ts';
export { agentUserAgent } from './identity.ts';
export {
  /**
   * How a run's `error` opens, word for word, when the agent's model did not answer within the
   * step limit: the model, not the site. A caller that sorts faults can match on it.
   */
  AGENT_MODEL_TOO_SLOW,
  DEFAULT_TUNING,
  JUDGE_CALL_LIMIT_MS,
  JUDGING_CAP_MS,
  judgeCallLimitMs,
  judgingAllowanceMs,
  PAGE_CHECKS_LIMIT_MS,
  type RunTuning,
  tuningFromEnv,
} from './limits.ts';
export { killRunBrowsers, liveBrowserPids } from './processes.ts';
export {
  /**
   * A run's `error`, word for word, when its browser closed or was ended before the run's first
   * step: the browser, not the site. A caller that sorts faults can match on it.
   */
  BROWSER_CLOSED_WHILE_STARTING,
  RUN_OVERRUN_LIMIT_SECONDS,
  runCheckWithTuning,
  runOnceWithTuning,
  runTimeBoundSeconds,
} from './run.ts';
export type { RunOptions, RunTrace, TraceConnection } from './types.ts';
export { ENGINE_VERSION } from './version.ts';

/**
 * Run a journey once with one agent. Never throws for a failed run: an engine fault comes back as
 * `status: 'error'` with `error` set. The browser is closed and the result written however the run ends.
 *
 * Two things hold for every run, however it ends, and they hold when `opts.signal` fires too:
 *
 * - **It settles inside a stated time.** The promise settles no later than
 *   `runTimeBoundSeconds(journey, tuning)` seconds after the call: the journey's `timeout_seconds`,
 *   plus the checks' allowance (`judgingAllowanceMs`: the step limit for each `judge` check and the
 *   page checks' limit, capped) and the time for closing the browser. `RUN_OVERRUN_LIMIT_SECONDS` is
 *   that overrun for one `judge` check at the usual limits. A caller that watches over runs can set
 *   its own limit from `runTimeBoundSeconds`: a run still going after it is stuck.
 * - **Its browser is gone by then.** When the promise settles, the run's own browser process no
 *   longer exists: it was closed, or killed, with every process it started, if it would not close.
 *   A run that was still starting its browser when the signal fired waits for that start to end,
 *   and closes what came of it, before it settles.
 *
 * `opts.onBrowser` is told the process id of the run's browser as soon as it is known, so that a
 * caller can end one stuck run's browser without touching any other run's. A run whose browser is
 * ended that way still settles, as an engine fault. One ended before the run's first step settles at
 * once, with `BROWSER_CLOSED_WHILE_STARTING`, however far its start had got.
 *
 * The limit of the second promise: the process id is asked of the browser itself, straight after it
 * starts. A browser that does not answer cannot be killed by id, and `onBrowser` is not called for
 * it; it is closed in the ordinary way only.
 */
export function runOnce(journey: Journey, agent: AgentRef, opts: RunOptions): Promise<RunResult> {
  return runOnceWithTuning(journey, agent, opts, tuningFromEnv(opts.env));
}

/**
 * Run a journey `journey.runs` times for each of its agents, `concurrency` at once (one by default).
 *
 * Each run in it keeps both promises that `runOnce` makes, and `opts.onBrowser` is called once for
 * each run that starts a browser. When `opts.signal` fires no further run is started, and the check
 * settles once the runs in flight have: each inside its own time bound, with its own browser gone.
 */
export function runCheck(
  journey: Journey,
  opts: RunOptions & { concurrency?: number },
): Promise<CheckSummary> {
  return runCheckWithTuning(journey, opts, tuningFromEnv(opts.env));
}
