import { type CheckSummary, type Journey, type RunResult, summarise } from '@agentrypoint/spec';

export function makeRun(over: Partial<RunResult> = {}): RunResult {
  return {
    run_id: 'run-1',
    journey: 'Buy a medium T-shirt',
    site: 'https://shop.example',
    agent: {
      profile: 'generic-claude',
      label: 'Generic agent',
      harness: 'playwright',
      model: 'anthropic/claude-opus-5-5',
      fidelity: 'generic',
    },
    origin: 'Hosted run, London',
    status: 'passed',
    ended_by: 'stop_point',
    agent_claim: { success: true, message: 'Added to basket.' },
    false_success: false,
    checks: [{ check: { url_contains: '/cart' }, passed: true, detail: 'URL is /cart' }],
    cause: null,
    cause_reason: null,
    fix: null,
    effort: { steps: 9, seconds: 41.3, tokens: 12345 },
    findings: [],
    steps: [
      {
        index: 1,
        at: '2026-12-06T10:00:00Z',
        url: 'https://shop.example/',
        action: { type: 'click', ref: 'e1' },
        target: { ref: 'e1', role: 'button', name: 'Add to basket' },
        outcome: 'ok',
        ms: 820,
        tokens_in: 100,
        tokens_out: 20,
      },
    ],
    evidence: { video: null, trace: 'trace.zip', screenshots: [] },
    started_at: '2026-12-06T10:00:00Z',
    finished_at: '2026-12-06T10:00:41Z',
    engine_version: '0.1.0',
    ...over,
  };
}

export const journey: Journey = {
  name: 'Buy a medium T-shirt',
  site: 'https://shop.example',
  goal: 'Add a medium T-shirt to the basket',
  stop_before: 'payment',
  runs: 5,
  agents: [{ harness: 'playwright' }],
  success: [{ url_contains: '/cart' }],
  limits: { max_steps: 40, timeout_seconds: 300 },
  allow_domains: [],
  mode: 'standard',
};

export function fiveRuns(): CheckSummary {
  const runs = [1, 2, 3, 4, 5].map((n) =>
    n === 5
      ? makeRun({
          run_id: `run-${n}`,
          status: 'failed',
          ended_by: 'gave_up',
          false_success: true,
          checks: [
            {
              check: { basket_has: { text: 'T-shirt', size: 'M' } },
              passed: false,
              detail: 'Basket empty (read from /cart.js)',
            },
          ],
          cause: 'element_not_found',
          cause_reason: 'The agent could not find the size selector.',
          fix: {
            cause: 'element_not_found',
            title: 'Add accessible names to buttons and form fields',
            summary: 'Give the size selector a label.',
            platform: 'shopify',
            snippet: { language: 'html', code: '<script src="https://cdn.example.com/x.js"></script>' },
            flags: ['https://cdn.example.com/x.js', '<script'],
          },
        })
      : makeRun({ run_id: `run-${n}` }),
  );
  return summarise(journey, runs);
}
