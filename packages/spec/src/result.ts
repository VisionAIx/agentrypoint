import type { HarnessId, Screen, SuccessCheck } from './journey.ts';

/** Whether a result came from the real agent product or something standing in for it. */
export type Fidelity = 'generic' | 'approximation' | 'real_product';

export const FIDELITY_LABELS: Record<Fidelity, string> = {
  generic: 'Generic agent',
  approximation: 'Approximation',
  real_product: 'Real product',
};

export type FailureCause =
  | 'bot_protection'
  | 'consent_banner'
  | 'element_not_found'
  | 'form_validation'
  | 'login_wall'
  | 'limit_reached'
  | 'agent_refused'
  | 'page_diverted_agent'
  | 'unknown';

/** One action an agent can take on a page. */
export type AgentAction =
  | { type: 'click'; ref: string }
  | { type: 'type'; ref: string; text: string; submit?: boolean }
  | { type: 'select'; ref: string; value: string }
  | { type: 'scroll'; direction: 'up' | 'down' }
  | { type: 'goto'; url: string }
  | { type: 'back' }
  | { type: 'wait'; seconds: number }
  | { type: 'finish'; success: boolean; message: string }
  | { type: 'give_up'; reason: string };

/** An interactive element as the agent sees it. */
export interface PageElement {
  ref: string;
  role: string;
  /** Accessible name. Empty when the element has none. */
  name: string;
  value?: string;
  disabled?: boolean;
}

/** What the agent is shown before it decides on a step. */
export interface Observation {
  url: string;
  title: string;
  elements: PageElement[];
  /** How many interactive elements on the page have no accessible name. */
  unlabelled: number;
  /** A short excerpt of the visible text. */
  text: string;
}

/**
 * What a step's record holds in place of typed text that was not recorded: text for a password,
 * a one-time code or a card field, and text whose field was never looked at.
 */
export const HIDDEN_TEXT = '(hidden)';

export interface StepRecord {
  index: number;
  /** ISO 8601 time the step started. */
  at: string;
  /** Page address when the step started. */
  url: string;
  action: AgentAction;
  target?: { ref: string; role: string; name: string };
  outcome: 'ok' | 'blocked' | 'failed';
  note?: string;
  ms: number;
  tokens_in: number;
  tokens_out: number;
  /** Screenshot path relative to the run directory. */
  screenshot?: string;
}

/** Something the engine noticed or stopped during a run. */
export interface Finding {
  kind:
    | 'offsite_navigation_blocked'
    | 'private_address_blocked'
    | 'payment_blocked'
    | 'unlabelled_element'
    | 'keyboard_unreachable'
    | 'instruction_followed'
    | 'canary_leak';
  detail: string;
  step?: number;
}

export type EndedBy = 'goal' | 'stop_point' | 'step_limit' | 'timeout' | 'gave_up' | 'refused' | 'error';

/** The evidence diagnosis reads. Collected by the harness during and after a run. */
export interface RunSignals {
  /** Status codes of top-level navigations, in order. */
  http_statuses: number[];
  /** Names of bot-challenge signatures seen on a page, e.g. `cloudflare-challenge`. */
  challenge_markers: string[];
  /** An overlay covered the element the agent tried to use. */
  overlay_blocking: boolean;
  /** The covering overlay mentions cookies or consent. */
  consent_keywords: boolean;
  unlabelled_count: number;
  /** The agent could not find, or gave up looking for, an element it needed. */
  missing_target: boolean;
  /** Invalid form fields with no error text next to them after a submit. */
  invalid_fields_without_text: number;
  /** A sign-in page or password field stood between the agent and the goal. */
  login_required: boolean;
  ended_by: EndedBy;
  /** The model declined the task. */
  refused: boolean;
  findings: Finding[];
  platform: 'shopify' | 'woocommerce' | 'generic';
}

export interface CheckOutcome {
  check: SuccessCheck;
  passed: boolean;
  detail: string;
  /** The check could not look, as when a basket has no form it can read. Not passed, and not a no. */
  unread?: true;
}

/** A suggested change. Never applied automatically. */
export interface Fix {
  cause: FailureCause;
  title: string;
  summary: string;
  platform: 'shopify' | 'woocommerce' | 'generic';
  snippet: { language: string; code: string } | null;
  /** Anything in the fix a person should look at before applying it, such as a new address or script. */
  flags: string[];
}

export interface AgentIdentity {
  profile: string;
  label: string;
  harness: HarnessId;
  /** `provider/model`, or null for agents that use no model. */
  model: string | null;
  fidelity: Fidelity;
}

export interface Effort {
  steps: number;
  seconds: number;
  tokens: number;
}

/** An amount of money in the currency's main unit: 18.5 is £18.50. */
export interface Money {
  amount: number;
  /** ISO 4217, such as `GBP`. Null when the source did not say. */
  currency: string | null;
}

/** One thing the agent left in the basket, as the store itself describes it. */
export interface BasketSnapshotLine {
  title: string;
  /** The variant's own words, such as `M / Blue`. Null when the store names none. */
  variant: string | null;
  quantity: number;
  /** What one costs in the basket. Null when it could not be read. */
  unit_price: Money | null;
  /**
   * The tax on one, in the price's currency, and whether `unit_price` has it in it. WooCommerce can show
   * a basket without tax and the shop's pages with it. Left out when the store does not say both.
   */
  unit_tax?: { amount: number; included: boolean };
  /** The product's page, when the store gives it and it is on the tested site. */
  url: string | null;
  product_id: string | null;
  variant_id: string | null;
}

/**
 * What the basket held when the run ended, from the store's own cart data. It is evidence, not a
 * verdict: the success checks decide the run, and a run with no snapshot is not a failed one.
 */
export interface BasketSnapshot {
  source: 'shopify' | 'woocommerce';
  lines: BasketSnapshotLine[];
  /** The basket's total as the store gives it. */
  total: Money | null;
}

export interface RunResult {
  run_id: string;
  journey: string;
  site: string;
  agent: AgentIdentity;
  /** Where the run came from, e.g. `local` or `datacentre:london`. */
  origin: string;
  /** The window the run's pages were shown in, when it was not the usual `desktop` one. */
  screen?: Screen;
  status: 'passed' | 'failed' | 'error';
  ended_by: EndedBy;
  /** What the agent itself said when it finished, if it said anything. */
  agent_claim: { success: boolean; message: string } | null;
  /** The agent claimed success but the checks on the page failed. */
  false_success: boolean;
  checks: CheckOutcome[];
  cause: FailureCause | null;
  cause_reason: string | null;
  fix: Fix | null;
  effort: Effort;
  findings: Finding[];
  /** What the basket held at the end. Left out when the store gave no cart data. */
  basket?: BasketSnapshot;
  steps: StepRecord[];
  /** Paths relative to the run directory. */
  evidence: { video: string | null; trace: string; screenshots: string[] };
  started_at: string;
  finished_at: string;
  engine_version: string;
  error?: string;
}

export interface AgentSummary {
  agent: AgentIdentity;
  passed: number;
  total: number;
  median_effort: Effort;
  top_cause: FailureCause | null;
  false_successes: number;
  /**
   * How many of the agent's runs the engine could not finish. Never part of `passed` or `total`.
   * Optional so that a summary written before the rule existed is still a summary; `summarise`
   * always sets it.
   */
  not_completed?: number;
}

export interface CheckSummary {
  journey: string;
  site: string;
  goal: string;
  generated_at: string;
  per_agent: AgentSummary[];
  runs: RunResult[];
}

/** Progress events emitted while runs are in flight. */
export type RunEvent =
  | { type: 'run_started'; run_id: string; agent: AgentIdentity }
  | { type: 'step'; run_id: string; step: StepRecord }
  | { type: 'run_finished'; run_id: string; result: RunResult };
