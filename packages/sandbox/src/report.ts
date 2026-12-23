/**
 * What a sandbox purchase came to: `sandbox.json`, and the same in words. It holds no card, and no
 * person but the made-up shopper every test order is from.
 */
import type { AgentIdentity, EndedBy, FailureCause, RunResult } from '@agentrypoint/spec';
import type { CheckValue, SandboxCheck } from './compare.ts';
import type { Declaration } from './declaration.ts';
import type { HeldBack } from './gate.ts';
import { type OrderData, saysPaid } from './order.ts';
import type { ReasonCode } from './refusals.ts';

/** The file's name in the output folder, beside the folder of the run. */
export const SANDBOX_REPORT_FILE = 'sandbox.json';

/**
 * `placed`: the store's page gave a new order number, and its data does not say otherwise. `refused`: a rule stopped the purchase. `not_reached`: the
 * agent did not get as far as a payment. `failed`: something went wrong, and when `pressed` is true
 * the store may hold a test order.
 */
export type SandboxStatus = 'placed' | 'refused' | 'not_reached' | 'failed';

export interface SandboxReport {
  version: 1;
  journey: string;
  site: string;
  /** Null when the purchase was refused before an agent was started. */
  agent: AgentIdentity | null;
  started_at: string;
  finished_at: string;
  engine_version: string;
  status: SandboxStatus;
  /** The store's data has the order as new and paid for, nothing about it differs, and all that the file expects was checked. */
  passed: boolean;
  /** Null for `placed`. */
  reason: { code: ReasonCode; message: string } | null;
  declaration: Declaration | null;
  /** The control that places the order was pressed. It is never pressed twice. */
  pressed: boolean;
  /** The agent's part, whose own files are in the folder named after `run_id`. */
  run: { run_id: string; status: RunResult['status']; ended_by: EndedBy; cause: FailureCause | null } | null;
  /**
   * The number that the store's page gave, and what the store's data says of it. `data` is null when
   * that could not be read, and when the store has no such order: `reason` says which.
   */
  order: { number: string; data: OrderData | null } | null;
  checks: SandboxCheck[];
  /** What the page tried to send while the order was placed, and was not let. */
  held_back: HeldBack[];
}

/**
 * The store's data must have the order, and say that it was paid for and when it was placed: a page can
 * say that there is an order when there is none, or name another. What the file expects must have been
 * checked. What only the payment page showed must not differ.
 */
export function passes(
  status: SandboxStatus,
  data: OrderData | null,
  checks: readonly SandboxCheck[],
): boolean {
  return (
    status === 'placed' &&
    data !== null &&
    saysPaid(data.status) &&
    data.placed_at !== null &&
    checks.every(
      ({ state, against }) => state === 'matches' || (state === 'not_checked' && against !== 'file'),
    )
  );
}

const TITLES: Record<Exclude<SandboxStatus, 'placed'>, string> = {
  refused: 'Refused',
  not_reached: 'Not reached',
  failed: 'Failed',
};

function said(value: CheckValue): string {
  if (Array.isArray(value)) return value.length > 0 ? value.join(', ') : 'none';
  return value === null ? 'nothing' : String(value);
}

function checkLine({ field, against, state, expected, actual }: SandboxCheck): string {
  const name = field.replace('_', ' ');
  const head = (word: string): string => `  ${word.padEnd(13)}${name}`;
  const source = against === 'file' ? 'the file expects' : 'the payment page showed';
  if (state === 'matches') {
    const as = against === 'file' ? 'as the file expects' : 'as the payment page showed';
    return `${head('matches')}: ${said(actual)}, ${as}`;
  }
  if (state === 'differs') {
    return `${head('differs')}: ${source} ${said(expected)}, the order has ${said(actual)}`;
  }
  return against === null
    ? head('not checked')
    : `${head('not checked')}: ${source} ${said(expected)}, the order's data does not say`;
}

/** What the store says of the order, after the sentence that names it. */
function storeSays({ status, placed_at }: OrderData): string {
  if (status === null) return ' The store does not say whether it was paid for, so this does not pass.';
  const says = ` The store says it is: ${status}.`;
  if (!saysPaid(status)) return `${says} That does not say that it was paid for, so this does not pass.`;
  return placed_at === null
    ? `${says} It does not say when the order was placed, so this does not pass.`
    : says;
}

/** The report in words, for a terminal. */
export function describeReport(report: SandboxReport): string {
  const parts: string[] = [];
  if (report.status === 'placed' && report.order) {
    const { number, data } = report.order;
    parts.push(
      data === null
        ? `The store's page says that a test order was placed: ${number}. The store's data about it could not be read, so nothing was compared and this does not pass.`
        : `A test order was placed: ${number}.${storeSays(data)}`,
    );
    if (report.checks.length > 0 && data !== null) parts.push(report.checks.map(checkLine).join('\n'));
    const facts: string[] = [];
    if (data?.stock?.length) {
      const lines = data.stock.map(
        ({ title, before, after }) => `${title}, ${before} before and ${after} after`,
      );
      facts.push(`  Stock: ${lines.join('; ')}`);
    }
    if (data?.webhooks?.length) {
      const lines = data.webhooks.map(
        ({ topic, delivered }) => `${topic} ${delivered ? '' : 'not '}delivered`,
      );
      facts.push(`  Webhooks: ${lines.join(', ')}`);
    }
    if (facts.length > 0) parts.push(facts.join('\n'));
  } else if (report.status !== 'placed' && report.reason) {
    const { code, message } = report.reason;
    const none = report.pressed ? '' : '\nNo order was placed.';
    const given = report.order ? `\nThe number on the page was ${report.order.number}.` : '';
    parts.push(`${TITLES[report.status]} (${code}). ${message}${given}${none}`);
  }
  if (report.held_back.length > 0) {
    const held = report.held_back.map(({ method, address }) => `${method} ${address}`);
    parts.push(`Not let through while the order was placed: ${[...new Set(held)].join(', ')}`);
  }
  return parts.join('\n\n');
}
