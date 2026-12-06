import type { FailureCause, RunSignals } from '@agentrypoint/spec';

/** Pick exactly one cause for a failed run, with a one-sentence reason a store owner can read. */
export function diagnose(_signals: RunSignals): { cause: FailureCause; reason: string } {
  throw new Error('not implemented');
}
