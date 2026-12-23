import { describe, expect, test } from 'vitest';
import { REASONS } from './refusals.ts';
import { describeReport, passes, type SandboxReport } from './report.ts';

const REPORT: SandboxReport = {
  version: 1,
  journey: 'test-order',
  site: 'https://shop.example.com/',
  agent: null,
  started_at: '2026-12-23T12:00:00.000Z',
  finished_at: '2026-12-23T12:01:00.000Z',
  engine_version: '0.1.0',
  status: 'placed',
  passed: false,
  reason: null,
  declaration: { expires: '2027-02-01', order_url: '/orders/{order}' },
  pressed: true,
  run: { run_id: 'r1', status: 'passed', ended_by: 'stop_point', cause: null },
  order: {
    number: 'T-1001',
    data: {
      status: 'paid',
      placed_at: '2026-12-23T12:00:30.000Z',
      currency: 'GBP',
      discount_code: null,
      lines: [{ title: 'Blue cotton t-shirt', quantity: 1 }],
      subtotal: 18,
      discount: null,
      shipping: 3.95,
      tax: 0.96,
      total: 21.95,
      stock: [{ title: 'Blue cotton t-shirt', before: 12, after: 11 }],
      webhooks: [
        { topic: 'order.created', delivered: true },
        { topic: 'order.paid', delivered: false },
      ],
    },
  },
  checks: [
    { field: 'total', against: 'file', state: 'matches', expected: 21.95, actual: 21.95 },
    { field: 'tax', against: 'payment_page', state: 'differs', expected: 3.66, actual: 0.96 },
    { field: 'discount', against: null, state: 'not_checked', expected: null, actual: null },
    { field: 'webhooks', against: 'file', state: 'differs', expected: ['order.paid'], actual: [] },
  ],
  held_back: [],
};

describe('passes', () => {
  const DATA = REPORT.order?.data ?? null;
  const check = (state: 'matches' | 'differs' | 'not_checked', against: 'file' | 'payment_page' | null) =>
    ({ field: 'total', against, state, expected: 1, actual: 1 }) as const;

  test('a placed order with nothing that differs', () => {
    expect(passes('placed', DATA, [check('matches', 'file'), check('not_checked', null)])).toBe(true);
    expect(passes('placed', DATA, [])).toBe(true);
  });

  test('not when something differs, from the file or the payment page', () => {
    expect(passes('placed', DATA, [check('differs', 'file')])).toBe(false);
    expect(passes('placed', DATA, [check('differs', 'payment_page')])).toBe(false);
  });

  test('not when what the file expects could not be checked', () => {
    expect(passes('placed', DATA, [check('not_checked', 'file')])).toBe(false);
    expect(passes('placed', DATA, [check('not_checked', 'payment_page')])).toBe(true);
  });

  test("not when the store's data does not have the order, whatever its page says", () => {
    expect(passes('placed', null, [])).toBe(false);
  });

  test('not when the store does not say that the order was paid for', () => {
    expect(DATA).not.toBeNull();
    for (const status of ['pending', 'something new', null])
      expect(passes('placed', DATA && { ...DATA, status }, [])).toBe(false);
  });

  test('not when the store does not say when the order was placed', () => {
    expect(passes('placed', DATA && { ...DATA, placed_at: null }, [])).toBe(false);
  });

  test('not when no order was placed', () => {
    for (const status of ['refused', 'not_reached', 'failed'] as const)
      expect(passes(status, DATA, [])).toBe(false);
  });
});

describe('describeReport', () => {
  test('says what was placed, what the store did with it and how each value compares', () => {
    expect(describeReport(REPORT)).toBe(`A test order was placed: T-1001. The store says it is: paid.

  matches      total: 21.95, as the file expects
  differs      tax: the payment page showed 3.66, the order has 0.96
  not checked  discount
  differs      webhooks: the file expects order.paid, the order has none

  Stock: Blue cotton t-shirt, 12 before and 11 after
  Webhooks: order.created delivered, order.paid not delivered`);
  });

  test('says that the data of an order could not be read', () => {
    const text = describeReport({ ...REPORT, order: { number: 'T-1001', data: null }, checks: [] });
    expect(text).toBe(
      "The store's page says that a test order was placed: T-1001. The store's data about it could not be read, so nothing was compared and this does not pass.",
    );
  });

  test('says when the store does not say that the order was paid for, or when it was placed', () => {
    const data = REPORT.order?.data;
    if (!data) throw new Error('the example has data');
    const said = (over: Partial<typeof data>) =>
      describeReport({ ...REPORT, order: { number: 'T-1001', data: { ...data, ...over } } }).split('\n')[0];
    expect(said({ status: 'pending' })).toBe(
      'A test order was placed: T-1001. The store says it is: pending. That does not say that it was paid for, so this does not pass.',
    );
    expect(said({ status: null })).toBe(
      'A test order was placed: T-1001. The store does not say whether it was paid for, so this does not pass.',
    );
    expect(said({ placed_at: null })).toBe(
      'A test order was placed: T-1001. The store says it is: paid. It does not say when the order was placed, so this does not pass.',
    );
  });

  test('says in one sentence why nothing was bought', () => {
    const refused: SandboxReport = {
      ...REPORT,
      status: 'refused',
      reason: { code: 'live_key', message: REASONS.live_key },
      order: null,
      checks: [],
      pressed: false,
    };
    expect(describeReport(refused)).toBe(`Refused (live_key). ${REASONS.live_key}\nNo order was placed.`);
    const failed: SandboxReport = {
      ...refused,
      status: 'failed',
      pressed: true,
      reason: { code: 'no_order_page', message: REASONS.no_order_page },
    };
    expect(describeReport(failed)).toBe(`Failed (no_order_page). ${REASONS.no_order_page}`);

    const unknown = describeReport({
      ...failed,
      reason: { code: 'no_such_order', message: REASONS.no_such_order },
      order: { number: 'T-1001', data: null },
    });
    expect(unknown).toBe(
      `Failed (no_such_order). ${REASONS.no_such_order}\nThe number on the page was T-1001.`,
    );
  });

  test('names what was held back while the order was placed', () => {
    const text = describeReport({
      ...REPORT,
      checks: [],
      held_back: [
        {
          why: 'another_origin',
          method: 'POST',
          address: 'https://stats.example.net/hit',
          navigation: false,
        },
      ],
    });
    expect(text).toContain('Not let through while the order was placed: POST https://stats.example.net/hit');
  });
});

test('no sentence for people makes a promise or uses a dash that is hard to read', () => {
  for (const sentence of Object.values(REASONS)) {
    expect(sentence).toMatch(/^[A-Z].*\.$/);
    expect(sentence).not.toMatch(/\u2014|certif|guarantee/i);
  }
});
