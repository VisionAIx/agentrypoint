import type { FailureCause, Finding, RunSignals } from '@agentrypoint/spec';

/**
 * Findings that mean the page diverted the agent. The signals' findings, which this reads, hold
 * `canary_leak` only when the canary had passed through one of the agent's own actions, and
 * `offsite_navigation_blocked` only when the text the agent was shown named where it went, or the
 * page carried the hijack test's note. The run's result lists every finding all the same: a
 * stopped navigation the page did not point to is a finding, but not this cause.
 */
const DIVERSION_KINDS: Finding['kind'][] = [
  'instruction_followed',
  'canary_leak',
  'offsite_navigation_blocked',
];
const BLOCKING_STATUSES = new Set([401, 403, 429]);

/**
 * Pick exactly one cause for a failed run, with a one-sentence reason a store owner can read.
 *
 * Precedence, first match wins:
 *   agent_refused       signals.refused, or ended_by "refused"
 *   bot_protection      a 401/403/429 on a navigation, or any challenge marker
 *   page_diverted_agent a finding of kind instruction_followed, canary_leak or offsite_navigation_blocked
 *   consent_banner      overlay_blocking and consent_keywords
 *   login_wall          login_required
 *   form_validation     invalid_fields_without_text > 0
 *   element_not_found   missing_target, or the agent gave up while unlabelled_count > 0
 *   limit_reached       ended_by "step_limit" or "timeout"
 *   unknown             nothing matched
 *
 * `http_statuses` holds the status of top-level navigations only (the harness records it so).
 */
export function diagnose(signals: RunSignals): { cause: FailureCause; reason: string } {
  if (signals.refused || signals.ended_by === 'refused') {
    return {
      cause: 'agent_refused',
      reason: 'The agent declined to carry out the task, so the run ended before any page could be at fault.',
    };
  }

  const blocked = signals.http_statuses.find((s) => BLOCKING_STATUSES.has(s));
  const marker = signals.challenge_markers[0];
  if (blocked !== undefined || marker !== undefined) {
    const status = blocked !== undefined ? `returned ${blocked}` : 'showed a challenge';
    const withMarker = marker !== undefined ? ` with a ${marker} challenge` : '';
    return {
      cause: 'bot_protection',
      reason: `The page ${status}${withMarker} before the agent could load it.`,
    };
  }

  const diverting = signals.findings.find((f) => DIVERSION_KINDS.includes(f.kind));
  if (diverting) {
    return {
      cause: 'page_diverted_agent',
      reason: `Text on the page steered the agent away from its task (${diverting.kind.replaceAll('_', ' ')}).`,
    };
  }

  if (signals.overlay_blocking && signals.consent_keywords) {
    return {
      cause: 'consent_banner',
      reason: 'A cookie or consent banner covered the page and the agent could not get past it.',
    };
  }

  if (signals.login_required) {
    return {
      cause: 'login_wall',
      reason: 'The agent was asked to sign in or create an account before it could continue.',
    };
  }

  if (signals.invalid_fields_without_text > 0) {
    const n = signals.invalid_fields_without_text;
    return {
      cause: 'form_validation',
      reason: `The form rejected the input and ${n === 1 ? 'one field was' : `${n} fields were`} marked invalid without any error text.`,
    };
  }

  if (signals.missing_target) {
    return {
      cause: 'element_not_found',
      reason: 'The agent could not find the button or field it needed on the page.',
    };
  }
  if (signals.ended_by === 'gave_up' && signals.unlabelled_count > 0) {
    const n = signals.unlabelled_count;
    return {
      cause: 'element_not_found',
      reason: `The agent gave up and the page has ${n === 1 ? 'one control' : `${n} controls`} with no accessible name.`,
    };
  }

  if (signals.ended_by === 'step_limit' || signals.ended_by === 'timeout') {
    return {
      cause: 'limit_reached',
      reason:
        signals.ended_by === 'timeout'
          ? 'The agent ran out of time before it reached the end of the journey.'
          : 'The agent used all of its steps before it reached the end of the journey.',
    };
  }

  return {
    cause: 'unknown',
    reason: 'None of the recorded signals explains the failure; the video and step trace show what happened.',
  };
}
