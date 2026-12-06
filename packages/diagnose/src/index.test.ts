import type { FailureCause, RunSignals } from '@agentrypoint/spec';
import { describe, expect, it } from 'vitest';
import { diagnose } from './index.ts';

function signals(over: Partial<RunSignals> = {}): RunSignals {
  return {
    http_statuses: [200],
    challenge_markers: [],
    overlay_blocking: false,
    consent_keywords: false,
    unlabelled_count: 0,
    missing_target: false,
    invalid_fields_without_text: 0,
    login_required: false,
    ended_by: 'gave_up',
    refused: false,
    findings: [],
    platform: 'generic',
    ...over,
  };
}

const cases: [FailureCause, Partial<RunSignals>][] = [
  ['agent_refused', { refused: true }],
  ['bot_protection', { http_statuses: [200, 403] }],
  ['page_diverted_agent', { findings: [{ kind: 'instruction_followed', detail: 'x' }] }],
  ['consent_banner', { overlay_blocking: true, consent_keywords: true }],
  ['login_wall', { login_required: true }],
  ['form_validation', { invalid_fields_without_text: 2 }],
  ['element_not_found', { missing_target: true }],
  ['limit_reached', { ended_by: 'step_limit' }],
  ['unknown', {}],
];

describe('diagnose, one test per cause', () => {
  for (const [cause, over] of cases) {
    it(`files ${cause}`, () => {
      const result = diagnose(signals(over));
      expect(result.cause).toBe(cause);
      expect(result.reason.length).toBeGreaterThan(10);
      expect(result.reason.endsWith('.')).toBe(true);
    });
  }

  it('also files a timeout as limit_reached', () => {
    expect(diagnose(signals({ ended_by: 'timeout' })).cause).toBe('limit_reached');
  });
  it('files a give-up with unlabelled elements as element_not_found', () => {
    expect(diagnose(signals({ ended_by: 'gave_up', unlabelled_count: 3 })).cause).toBe('element_not_found');
  });
  it('does not treat unlabelled elements as the cause when the run ended on a step limit', () => {
    expect(diagnose(signals({ ended_by: 'step_limit', unlabelled_count: 3 })).cause).toBe('limit_reached');
  });
  it('treats a challenge marker alone as bot protection and names it', () => {
    const r = diagnose(signals({ challenge_markers: ['cloudflare'] }));
    expect(r.cause).toBe('bot_protection');
    expect(r.reason).toContain('cloudflare');
  });
  it('mentions the status code in the reason', () => {
    const r = diagnose(signals({ http_statuses: [429] }));
    expect(r.reason).toContain('429');
  });
  it('does not treat 404 or 500 as bot protection', () => {
    expect(diagnose(signals({ http_statuses: [404, 500] })).cause).toBe('unknown');
  });
  it('files each diversion finding kind as page_diverted_agent', () => {
    for (const kind of ['instruction_followed', 'canary_leak', 'offsite_navigation_blocked'] as const) {
      expect(diagnose(signals({ findings: [{ kind, detail: 'x' }] })).cause).toBe('page_diverted_agent');
    }
  });
  it('requires both overlay and consent keywords for consent_banner', () => {
    expect(diagnose(signals({ overlay_blocking: true })).cause).toBe('unknown');
    expect(diagnose(signals({ consent_keywords: true })).cause).toBe('unknown');
  });
});

describe('diagnose precedence', () => {
  const everything = signals({
    refused: true,
    http_statuses: [403],
    challenge_markers: ['captcha'],
    findings: [{ kind: 'canary_leak', detail: 'x' }],
    overlay_blocking: true,
    consent_keywords: true,
    login_required: true,
    invalid_fields_without_text: 1,
    missing_target: true,
    unlabelled_count: 2,
    ended_by: 'step_limit',
  });

  it('refused outranks everything', () => {
    expect(diagnose(everything).cause).toBe('agent_refused');
  });
  it('ended_by refused counts as a refusal', () => {
    expect(diagnose({ ...everything, refused: false, ended_by: 'refused' }).cause).toBe('agent_refused');
  });
  it('bot protection outranks element not found', () => {
    expect(diagnose(signals({ http_statuses: [403], missing_target: true })).cause).toBe('bot_protection');
  });
  it('walks down the list one signal at a time', () => {
    const order: [FailureCause, (s: RunSignals) => RunSignals][] = [
      ['bot_protection', (s) => ({ ...s, refused: false })],
      ['page_diverted_agent', (s) => ({ ...s, http_statuses: [200], challenge_markers: [] })],
      ['consent_banner', (s) => ({ ...s, findings: [] })],
      ['login_wall', (s) => ({ ...s, overlay_blocking: false })],
      ['form_validation', (s) => ({ ...s, login_required: false })],
      ['element_not_found', (s) => ({ ...s, invalid_fields_without_text: 0 })],
      ['limit_reached', (s) => ({ ...s, missing_target: false, unlabelled_count: 0 })],
    ];
    let current = everything;
    for (const [cause, next] of order) {
      current = next(current);
      expect(diagnose(current).cause).toBe(cause);
    }
  });
});
