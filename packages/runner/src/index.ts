import type { AgentRef, CheckSummary, Journey, RunResult } from '@agentrypoint/spec';
import { tuningFromEnv } from './limits.ts';
import { runCheckWithTuning, runOnceWithTuning } from './run.ts';
import type { RunOptions } from './types.ts';

export { type BrowserStatus, browserStatus, VIDEO_SIZE, VIEWPORT } from './browser.ts';
export { DEFAULT_TUNING, type RunTuning, tuningFromEnv } from './limits.ts';
export { killRunBrowsers, liveBrowserPids } from './processes.ts';
export {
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
 */
export function runOnce(journey: Journey, agent: AgentRef, opts: RunOptions): Promise<RunResult> {
  return runOnceWithTuning(journey, agent, opts, tuningFromEnv(opts.env));
}

/** Run a journey `journey.runs` times for each of its agents, `concurrency` at once (one by default). */
export function runCheck(
  journey: Journey,
  opts: RunOptions & { concurrency?: number },
): Promise<CheckSummary> {
  return runCheckWithTuning(journey, opts, tuningFromEnv(opts.env));
}
