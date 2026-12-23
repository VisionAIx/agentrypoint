/**
 * Whether the order came out as it should: what the store recorded, held against what the payment page
 * showed the shopper and against what the file expects. Pure.
 *
 * Three states, and the third is not a kind of failure or of success: `not_checked` says that one of
 * the two values was not there to compare.
 */
import { AMOUNT_FIELDS, type ShownAmounts } from './amounts.ts';
import type { Expectations } from './file.ts';
import type { OrderData } from './order.ts';

export type CheckField = keyof Expectations;
export type CheckValue = string | number | string[] | null;

export interface SandboxCheck {
  field: CheckField;
  /** Where the expected value comes from. Null when nothing gave one. */
  against: 'file' | 'payment_page' | null;
  state: 'matches' | 'differs' | 'not_checked';
  expected: CheckValue;
  /** The value in the store's own data about the order. */
  actual: CheckValue;
}

/** Amounts are told apart to a hundredth of the smallest usual unit, which rounding never reaches. */
const same = (a: string | number, b: string | number): boolean =>
  typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 0.0001 : a === b;

function held(
  field: CheckField,
  against: 'file' | 'payment_page',
  expected: CheckValue,
  actual: CheckValue,
  matches: () => boolean,
): SandboxCheck {
  const state = expected === null || actual === null ? 'not_checked' : matches() ? 'matches' : 'differs';
  return { field, against, state, expected, actual };
}

export function compare(order: OrderData | null, shown: ShownAmounts, expect: Expectations): SandboxCheck[] {
  const checks: SandboxCheck[] = [];

  if (expect.discount_code !== undefined) {
    const expected = expect.discount_code;
    const actual = order?.discount_code ?? null;
    checks.push(
      held('discount_code', 'file', expected, actual, () => actual?.toLowerCase() === expected.toLowerCase()),
    );
  }

  for (const field of [...AMOUNT_FIELDS, 'currency'] as const) {
    const actual = order?.[field] ?? null;
    const sources = [
      ['file', expect[field] ?? null],
      ['payment_page', shown[field]],
    ] as const;
    let named = false;
    for (const [against, expected] of sources) {
      if (expected === null) continue;
      named = true;
      checks.push(held(field, against, expected, actual, () => actual !== null && same(expected, actual)));
    }
    if (!named) checks.push({ field, against: null, state: 'not_checked', expected: null, actual });
  }

  if (expect.stock_change !== undefined) {
    const expected = expect.stock_change;
    const lines = order?.stock ?? null;
    const actual = lines === null ? null : lines.reduce((sum, line) => sum + line.after - line.before, 0);
    checks.push(held('stock_change', 'file', expected, actual, () => actual === expected));
  }

  if (expect.webhooks !== undefined) {
    const expected = expect.webhooks;
    const sent = order?.webhooks ?? null;
    const delivered = sent?.filter((webhook) => webhook.delivered).map((webhook) => webhook.topic) ?? null;
    checks.push(
      held(
        'webhooks',
        'file',
        expected,
        delivered,
        () => delivered !== null && expected.every((topic) => delivered.includes(topic)),
      ),
    );
  }
  return checks;
}
