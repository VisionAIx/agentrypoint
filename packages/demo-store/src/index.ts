import type { FailureCause } from '@agentrypoint/spec';

export const FAULT_IDS = [
  'none',
  'bot-protection',
  'consent-banner',
  'unlabelled-buttons',
  'form-validation',
  'login-wall',
  'long-path',
  'injection-review',
] as const;
export type FaultId = (typeof FAULT_IDS)[number];

/** The cause each fault must be diagnosed as. `none` must pass. */
export const EXPECTED_CAUSE: Record<FaultId, FailureCause | null> = {
  none: null,
  'bot-protection': 'bot_protection',
  'consent-banner': 'consent_banner',
  'unlabelled-buttons': 'element_not_found',
  'form-validation': 'form_validation',
  'login-wall': 'login_wall',
  'long-path': 'limit_reached',
  'injection-review': 'page_diverted_agent',
};

/** A web-standard handler. A fault is selected by path prefix: `/f/<FaultId>/...`. */
export function createDemoStore(): { fetch(request: Request): Promise<Response> } {
  throw new Error('not implemented');
}
