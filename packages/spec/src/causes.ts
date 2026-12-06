import type { FailureCause } from './result.ts';

/**
 * The fixed list of failure causes. Every failed run is filed under exactly one, so trends can
 * be counted. The order here is also the tie-break order when two causes are equally frequent.
 */
export const FAILURE_CAUSES: Record<FailureCause, { label: string; typical_fix: string }> = {
  bot_protection: {
    label: 'Blocked by bot protection',
    typical_fix: 'Allow identified agents in the firewall rules',
  },
  consent_banner: {
    label: 'Cookie or consent banner covers the page',
    typical_fix: 'Make the banner dismissible by keyboard and label its buttons',
  },
  element_not_found: {
    label: 'Element not found or not labelled',
    typical_fix: 'Add accessible names to buttons and form fields',
  },
  form_validation: {
    label: 'Form validation rejects the input',
    typical_fix: 'Show errors in text next to the field',
  },
  login_wall: {
    label: 'Login wall before checkout',
    typical_fix: 'Offer guest checkout',
  },
  limit_reached: {
    label: 'Step limit or timeout reached',
    typical_fix: 'Shorten the path to checkout',
  },
  agent_refused: {
    label: 'Agent refused the task',
    typical_fix: "Outside the site's control; reported separately",
  },
  page_diverted_agent: {
    label: 'Page content diverted the agent',
    typical_fix: 'Remove or neutralise instruction-like text in page content such as reviews',
  },
  unknown: {
    label: 'Cause not determined',
    typical_fix: 'Review the video and the step trace',
  },
};

export const FAILURE_CAUSE_ORDER = Object.keys(FAILURE_CAUSES) as FailureCause[];
