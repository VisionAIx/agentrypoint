import type { FailureCause, Fix, RunSignals } from '@agentrypoint/spec';

/** Draft a fix for a cause. A fix is a proposal for a person to apply; nothing is applied automatically. */
export function suggestFix(_cause: FailureCause, _signals: RunSignals): Fix {
  throw new Error('not implemented');
}
