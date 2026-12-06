import { FAILURE_CAUSE_ORDER } from './causes.ts';
import type { Journey } from './journey.ts';
import type { AgentSummary, CheckSummary, Effort, FailureCause, RunResult } from './result.ts';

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

/** Combine the runs of one journey into a pass rate per agent. A result is never a single pass or fail. */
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
    per_agent.push({
      agent: first.agent,
      passed: group.filter((r) => r.status === 'passed').length,
      total: group.length,
      median_effort: medianEffort(group),
      top_cause: topCause(group),
      false_successes: group.filter((r) => r.false_success).length,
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

/** "4 of 5 passed" */
export function passRateText(passed: number, total: number): string {
  return `${passed} of ${total} passed`;
}
