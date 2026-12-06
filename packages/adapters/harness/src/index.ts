import type {
  AgentIdentity,
  AgentRef,
  EndedBy,
  Fidelity,
  Finding,
  HarnessId,
  Journey,
  ModelClient,
  RunResult,
  RunSignals,
  StepRecord,
} from '@agentrypoint/spec';
import type { Page } from 'playwright';

export interface AdapterContext {
  page: Page;
  journey: Journey;
  agent: AgentRef;
  /** Null for adapters that use no model, such as the scripted adapter. */
  model: ModelClient | null;
  runDir: string;
  /** True only for the self-test, where the demo store runs on this machine. */
  allowLocalhost: boolean;
  onStep?: (step: StepRecord) => void;
}

export interface AdapterStep {
  record: StepRecord;
  /** Null while the run continues. */
  done: null | { ended_by: EndedBy; claim: RunResult['agent_claim'] };
}

export interface Adapter {
  readonly id: HarnessId;
  readonly fidelity: Fidelity;
  readonly status: 'available' | 'planned';
  start(journey: Journey, ctx: AdapterContext): Promise<void>;
  step(): Promise<AdapterStep>;
  stop(): Promise<void>;
  evidence(): Promise<{ signals: RunSignals; findings: Finding[] }>;
}

/** Thrown by `start` on an adapter whose status is `planned`. */
export class AdapterNotAvailableError extends Error {
  readonly harness: HarnessId;

  constructor(harness: HarnessId) {
    super(`The "${harness}" adapter is planned and not available yet.`);
    this.name = 'AdapterNotAvailableError';
    this.harness = harness;
  }
}

export interface AgentProfile {
  profile: string;
  label: string;
  harness: HarnessId;
  /** `provider/model`, or null to use the default model from the environment. */
  model: string | null;
  fidelity: Fidelity;
  /** Environment names that must be set for this profile to be offered. */
  requiresEnv: string[];
}

export const AGENT_PROFILES: AgentProfile[] = [];

export function createAdapter(_id: HarnessId): Adapter {
  throw new Error('not implemented');
}

export function resolveAgent(_ref: AgentRef, _env: Record<string, string | undefined>): AgentIdentity {
  throw new Error('not implemented');
}
