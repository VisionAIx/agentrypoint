import { describe, expect, test } from 'vitest';
import type { AgentIdentity, FailureCause, RunResult } from './result.ts';
import { passRateText, summarise } from './summarise.ts';

const JOURNEY = { name: 'buy-a-blue-tshirt', site: 'https://example-store.com', goal: 'Reach the payment page.' };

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
  options: { cause?: FailureCause; steps?: number; seconds?: number; tokens?: number; falseSuccess?: boolean } = {},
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
    const summary = summarise(JOURNEY, [run(GLM, 'passed'), run(QWEN, 'failed'), run(GLM, 'failed'), run(QWEN, 'failed')]);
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
