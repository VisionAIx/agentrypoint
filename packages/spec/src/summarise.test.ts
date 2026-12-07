import { describe, expect, test } from 'vitest';
import type { AgentIdentity, FailureCause, RunResult } from './result.ts';
import { passRateText, summarise } from './summarise.ts';

const JOURNEY = {
  name: 'buy-a-blue-tshirt',
  site: 'https://example-store.com',
  goal: 'Reach the payment page.',
};

const GLM: AgentIdentity = {
  profile: 'generic',
  label: 'Generic agent',
  harness: 'playwright',
  model: 'workers-ai/glm',
  fidelity: 'generic',
};
const QWEN: AgentIdentity = { ...GLM, model: 'workers-ai/qwen' };

let counter = 0;
function run(
  agent: AgentIdentity,
  status: RunResult['status'],
  options: {
    cause?: FailureCause;
    steps?: number;
    seconds?: number;
    tokens?: number;
    falseSuccess?: boolean;
  } = {},
): RunResult {
  counter += 1;
  return {
    run_id: `run-${counter}`,
    journey: JOURNEY.name,
    site: JOURNEY.site,
    agent,
    origin: 'local',
    status,
    ended_by: status === 'passed' ? 'stop_point' : 'gave_up',
    agent_claim: null,
    false_success: options.falseSuccess ?? false,
    checks: [],
    cause: status === 'passed' ? null : (options.cause ?? 'unknown'),
    cause_reason: null,
    fix: null,
    effort: { steps: options.steps ?? 10, seconds: options.seconds ?? 30, tokens: options.tokens ?? 1000 },
    findings: [],
    steps: [],
    evidence: { video: null, trace: 'trace.json', screenshots: [] },
    started_at: '2026-12-06T10:00:00.000Z',
    finished_at: '2026-12-06T10:00:30.000Z',
    engine_version: '0.0.0-test',
  };
}

describe('summarise', () => {
  test('reports four passed out of five, never a single pass or fail', () => {
    const runs = [
      run(GLM, 'passed'),
      run(GLM, 'passed'),
      run(GLM, 'failed', { cause: 'consent_banner' }),
      run(GLM, 'passed'),
      run(GLM, 'passed'),
    ];
    const summary = summarise(JOURNEY, runs);
    expect(summary.per_agent).toHaveLength(1);
    const agent = summary.per_agent[0];
    expect(agent?.passed).toBe(4);
    expect(agent?.total).toBe(5);
    expect(passRateText(agent?.passed ?? 0, agent?.total ?? 0)).toBe('4 of 5 passed');
    expect(agent?.top_cause).toBe('consent_banner');
    expect(summary.runs).toHaveLength(5);
    expect(summary.journey).toBe('buy-a-blue-tshirt');
  });

  test('picks the most frequent cause among the failures', () => {
    const summary = summarise(JOURNEY, [
      run(GLM, 'failed', { cause: 'login_wall' }),
      run(GLM, 'failed', { cause: 'consent_banner' }),
      run(GLM, 'failed', { cause: 'login_wall' }),
    ]);
    expect(summary.per_agent[0]?.top_cause).toBe('login_wall');
  });

  test('breaks a tie between causes by their fixed order', () => {
    const summary = summarise(JOURNEY, [
      run(GLM, 'failed', { cause: 'login_wall' }),
      run(GLM, 'failed', { cause: 'bot_protection' }),
    ]);
    expect(summary.per_agent[0]?.top_cause).toBe('bot_protection');
  });

  test('has no top cause when every run passed', () => {
    const summary = summarise(JOURNEY, [run(GLM, 'passed'), run(GLM, 'passed')]);
    expect(summary.per_agent[0]?.top_cause).toBeNull();
  });

  test('keeps agents apart, including two models under the same profile', () => {
    const summary = summarise(JOURNEY, [
      run(GLM, 'passed'),
      run(QWEN, 'failed'),
      run(GLM, 'failed'),
      run(QWEN, 'failed'),
    ]);
    expect(summary.per_agent.map((a) => [a.agent.model, a.passed, a.total])).toEqual([
      ['workers-ai/glm', 1, 2],
      ['workers-ai/qwen', 0, 2],
    ]);
  });

  test('reports the median effort, for odd and even run counts', () => {
    const odd = summarise(JOURNEY, [
      run(GLM, 'passed', { steps: 8, seconds: 20, tokens: 900 }),
      run(GLM, 'passed', { steps: 30, seconds: 200, tokens: 9000 }),
      run(GLM, 'passed', { steps: 10, seconds: 25, tokens: 1100 }),
    ]);
    expect(odd.per_agent[0]?.median_effort).toEqual({ steps: 10, seconds: 25, tokens: 1100 });

    const even = summarise(JOURNEY, [
      run(GLM, 'passed', { steps: 8, seconds: 20, tokens: 1000 }),
      run(GLM, 'passed', { steps: 12, seconds: 30, tokens: 2000 }),
    ]);
    expect(even.per_agent[0]?.median_effort).toEqual({ steps: 10, seconds: 25, tokens: 1500 });
  });

  test('counts runs where the agent claimed a success the page did not show', () => {
    const summary = summarise(JOURNEY, [
      run(GLM, 'failed', { falseSuccess: true }),
      run(GLM, 'failed'),
      run(GLM, 'passed'),
    ]);
    expect(summary.per_agent[0]?.false_successes).toBe(1);
  });

  test('returns an empty summary for no runs', () => {
    const summary = summarise(JOURNEY, []);
    expect(summary.per_agent).toEqual([]);
    expect(summary.runs).toEqual([]);
  });
});

describe('a pass rate is over the runs that finished with a verdict', () => {
  /** A run the engine could not finish: no verdict, no cause. */
  const fault = (agent: AgentIdentity): RunResult => ({
    ...run(agent, 'error', { steps: 0, seconds: 0.2, tokens: 0 }),
    ended_by: 'error',
    cause: null,
    error: 'The model did not answer in time.',
  });

  test('four passes and one engine fault are "4 of 4 passed", with one run not completed', () => {
    const summary = summarise(JOURNEY, [
      run(GLM, 'passed'),
      run(GLM, 'passed'),
      fault(GLM),
      run(GLM, 'passed'),
      run(GLM, 'passed'),
    ]);
    const agent = summary.per_agent[0];
    expect(agent).toMatchObject({ passed: 4, total: 4, not_completed: 1 });
    expect(passRateText(agent?.passed ?? 0, agent?.total ?? 0)).toBe('4 of 4 passed');
    // Every run is still in the summary, the one that was not completed included.
    expect(summary.runs).toHaveLength(5);
  });

  test('five engine faults give no rate at all, and five runs not completed', () => {
    const summary = summarise(JOURNEY, [fault(GLM), fault(GLM), fault(GLM), fault(GLM), fault(GLM)]);
    expect(summary.per_agent).toHaveLength(1);
    const agent = summary.per_agent[0];
    expect(agent).toMatchObject({
      passed: 0,
      total: 0,
      not_completed: 5,
      top_cause: null,
      false_successes: 0,
    });
    // "0 of 0 passed" would read as a result. There is none.
    expect(passRateText(agent?.passed ?? 0, agent?.total ?? 0)).toBe('No run completed');
    expect(passRateText(0, 0)).not.toMatch(/\d/);
  });

  test('a failed run is a verdict and counts; only a run the engine could not finish is left out', () => {
    const summary = summarise(JOURNEY, [
      run(GLM, 'passed'),
      run(GLM, 'failed', { cause: 'login_wall' }),
      fault(GLM),
      fault(GLM),
    ]);
    expect(summary.per_agent[0]).toMatchObject({
      passed: 1,
      total: 2,
      not_completed: 2,
      top_cause: 'login_wall',
    });
  });

  test('total is always passed plus failed, and every run is counted exactly once', () => {
    const runs = [
      run(GLM, 'passed'),
      run(GLM, 'failed'),
      run(GLM, 'failed'),
      fault(GLM),
      run(QWEN, 'passed'),
      fault(QWEN),
    ];
    const summary = summarise(JOURNEY, runs);
    for (const agent of summary.per_agent) {
      const own = runs.filter((entry) => entry.agent.model === agent.agent.model);
      expect(agent.total).toBe(own.filter((entry) => entry.status !== 'error').length);
      expect(agent.total + (agent.not_completed ?? 0)).toBe(own.length);
    }
  });

  test('the count is there, as zero, when every run was completed', () => {
    const summary = summarise(JOURNEY, [run(GLM, 'passed'), run(GLM, 'failed')]);
    expect(summary.per_agent[0]?.not_completed).toBe(0);
  });

  test('the median effort is that of the completed runs: a run that never got going does not pull it down', () => {
    const summary = summarise(JOURNEY, [
      run(GLM, 'passed', { steps: 10, seconds: 30, tokens: 1000 }),
      run(GLM, 'failed', { steps: 20, seconds: 50, tokens: 3000 }),
      fault(GLM),
      fault(GLM),
      fault(GLM),
    ]);
    expect(summary.per_agent[0]?.median_effort).toEqual({ steps: 15, seconds: 40, tokens: 2000 });
    // With nothing completed there is no effort to report.
    expect(summarise(JOURNEY, [fault(GLM)]).per_agent[0]?.median_effort).toEqual({
      steps: 0,
      seconds: 0,
      tokens: 0,
    });
  });

  test('two models under one profile stay apart, each with its own count of runs not completed', () => {
    const summary = summarise(JOURNEY, [
      run(GLM, 'passed'),
      fault(QWEN),
      run(GLM, 'passed'),
      fault(QWEN),
      fault(GLM),
    ]);
    expect(summary.per_agent.map((a) => [a.agent.model, a.passed, a.total, a.not_completed])).toEqual([
      ['workers-ai/glm', 2, 2, 1],
      ['workers-ai/qwen', 0, 0, 2],
    ]);
  });
});
