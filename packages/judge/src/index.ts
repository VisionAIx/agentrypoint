import type { CheckOutcome, ModelClient, RunResult, SuccessCheck } from '@agentrypoint/spec';
import type { Page } from 'playwright';

/** Evaluate every success check against the live page. A model is used only for `judge` checks. */
export function evaluateChecks(
  _page: Page,
  _checks: SuccessCheck[],
  _ctx: { model?: ModelClient; goal: string },
): Promise<CheckOutcome[]> {
  throw new Error('not implemented');
}

/** True only when the agent claimed success and at least one check failed. */
export function isFalseSuccess(_claim: RunResult['agent_claim'], _outcomes: CheckOutcome[]): boolean {
  throw new Error('not implemented');
}
