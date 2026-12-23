import type {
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

/**
 * Signs the run's own requests, so that a store can tell them from anyone else's by a key and not by
 * a name (Web Bot Auth). `createSigner` of `@agentrypoint/agent-identity` gives one.
 */
export interface RequestSigner {
  /** The `Signature-Agent`, `Signature-Input` and `Signature` headers for one request to `url`. */
  headersFor(url: string): Promise<Record<string, string>>;
}

export interface AdapterContext {
  page: Page;
  journey: Journey;
  agent: AgentRef;
  /** Null for adapters that use no model, such as the scripted adapter. */
  model: ModelClient | null;
  runDir: string;
  /** True only for the self-test, where the demo store runs on this machine. */
  allowLocalhost: boolean;
  /** Signs each request to the tested site. Requests go unsigned without one. */
  signer?: RequestSigner;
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
