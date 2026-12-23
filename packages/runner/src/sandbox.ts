/**
 * The runner's second entry, for `@agentrypoint/sandbox` and for nothing else: a run that may hand its
 * page over once it has been judged. See `after-judged.ts`. It is not in the main entry, so that
 * nothing that only runs journeys can come upon it.
 */
import type { AgentRef, Journey, RunResult } from '@agentrypoint/spec';
import type { AfterJudged } from './after-judged.ts';
import { tuningFromEnv } from './limits.ts';
import { runOnceWithTuning } from './run.ts';
import type { RunOptions } from './types.ts';

export type { AfterJudged, JudgedStage } from './after-judged.ts';

/** `runOnce`, and then `after`, if the run passed and stopped at the payment step. */
export function runOnceAndHandOver(
  journey: Journey,
  agent: AgentRef,
  opts: RunOptions,
  after: AfterJudged,
): Promise<RunResult> {
  return runOnceWithTuning(journey, agent, opts, tuningFromEnv(opts.env), after);
}
