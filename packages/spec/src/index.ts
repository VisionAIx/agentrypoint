export { FAILURE_CAUSE_ORDER, FAILURE_CAUSES } from './causes.ts';
export {
  type AgentRef,
  DEFAULT_SCREEN,
  HARNESS_IDS,
  type HarnessId,
  JOURNEY_DEFAULTS,
  type Journey,
  type JourneyIssue,
  type JourneyValidation,
  JourneyValidationError,
  journeyJsonSchema,
  journeySchema,
  parseJourney,
  SCREENS,
  type Screen,
  type ScriptedAction,
  type SuccessCheck,
  validateJourney,
} from './journey.ts';
export type { ModelClient, ModelMessage, ModelRequest, ModelResponse, ToolDef } from './model.ts';
export {
  type AgentAction,
  type AgentIdentity,
  type AgentSummary,
  type BasketSnapshot,
  type BasketSnapshotLine,
  type CheckOutcome,
  type CheckSummary,
  type Effort,
  type EndedBy,
  type FailureCause,
  FIDELITY_LABELS,
  type Fidelity,
  type Finding,
  type Fix,
  HIDDEN_TEXT,
  type Money,
  type Observation,
  type PageElement,
  type RunEvent,
  type RunResult,
  type RunSignals,
  type StepRecord,
} from './result.ts';
export { passRateText, summarise } from './summarise.ts';

/** The user-agent every engine browser and probe announces. */
export const USER_AGENT = 'AgentryPointBot/0.1 (+https://agentrypoint.com/bot)';
export { dropTrailing } from './text.ts';
