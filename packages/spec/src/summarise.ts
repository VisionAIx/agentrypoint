import { FAILURE_CAUSE_ORDER } from './causes.ts';
import type { Journey } from './journey.ts';
import type { AgentSummary, CheckSummary, Effort, FailureCause, RunResult } from './result.ts';

/**
 * A pass rate is over the runs that finished with a verdict: passed or failed. A run the engine
 * could not finish (`status: 'error'`) says nothing about the site, so it is in neither number of
 * "N of M passed". It is counted on its own, here, and shown beside the rate.
 *
 * The field is declared in this file, as an addition to `AgentSummary`, because it belongs to the
 * rule this file implements. It is optional in the type so that a summary written before the rule
 * existed is still a summary; `summarise` always sets it.
 */
declare module './result.ts' {
  interface AgentSummary {
    /** How many of the agent's runs the engine could not finish. Never part of `passed` or `total`. */
    not_completed?: number;
  }
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  if (sorted.length % 2 === 1) return upper;
  return ((sorted[middle - 1] ?? 0) + upper) / 2;
}

function medianEffort(runs: RunResult[]): Effort {
  return {
    steps: median(runs.map((r) => r.effort.steps)),
    seconds: median(runs.map((r) => r.effort.seconds)),
    tokens: median(runs.map((r) => r.effort.tokens)),
  };
}

/** The most frequent cause among failed runs. Ties go to the cause listed first in FAILURE_CAUSES. */
function topCause(runs: RunResult[]): FailureCause | null {
  const counts = new Map<FailureCause, number>();
  for (const run of runs) {
    if (run.status !== 'passed' && run.cause) counts.set(run.cause, (counts.get(run.cause) ?? 0) + 1);
  }
  let best: FailureCause | null = null;
  let bestCount = 0;
  for (const cause of FAILURE_CAUSE_ORDER) {
    const count = counts.get(cause) ?? 0;
    if (count > bestCount) {
      best = cause;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Combine the runs of one journey into a pass rate per agent. A result is never a single pass or fail.
 *
 * For each agent, `total` is the runs that passed plus the runs that failed, and `not_completed`
 * is the runs the engine could not finish. With no completed run `total` is 0 and there is no rate.
 * The median effort is that of the completed runs.
 */
export function summarise(journey: Pick<Journey, 'name' | 'site' | 'goal'>, runs: RunResult[]): CheckSummary {
  const byAgent = new Map<string, RunResult[]>();
  for (const run of runs) {
    const key = `${run.agent.profile}\u0000${run.agent.model ?? ''}`;
    const group = byAgent.get(key);
    if (group) group.push(run);
    else byAgent.set(key, [run]);
  }

  const per_agent: AgentSummary[] = [];
  for (const group of byAgent.values()) {
    const first = group[0];
    if (!first) continue;
    const completed = group.filter((r) => r.status !== 'error');
    per_agent.push({
      agent: first.agent,
      passed: completed.filter((r) => r.status === 'passed').length,
      total: completed.length,
      not_completed: group.length - completed.length,
      median_effort: medianEffort(completed),
      top_cause: topCause(completed),
      false_successes: completed.filter((r) => r.false_success).length,
    });
  }

  return {
    journey: journey.name,
    site: journey.site,
    goal: journey.goal,
    generated_at: new Date().toISOString(),
    per_agent,
    runs,
  };
}

/** "4 of 5 passed", over the runs that were completed. With none, "No run completed": there is no rate. */
export function passRateText(passed: number, total: number): string {
  if (total <= 0) return 'No run completed';
  return `${passed} of ${total} passed`;
}
