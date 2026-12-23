import { describe, expect, test } from 'vitest';
import type { ShownAmounts } from './amounts.ts';
import { compare } from './compare.ts';
import type { OrderData } from './order.ts';

const ORDER: OrderData = {
  status: 'paid',
  placed_at: '2026-12-23T12:00:30.000Z',
  currency: 'GBP',
  discount_code: 'TEST10',
  lines: [{ title: 'Blue cotton t-shirt', quantity: 1 }],
  subtotal: 18,
  discount: 1.8,
  shipping: 3.95,
  tax: 3.36,
  total: 20.15,
  stock: [
    { title: 'Blue cotton t-shirt', before: 12, after: 11 },
    { title: 'Red canvas cap', before: 5, after: 3 },
  ],
  webhooks: [
    { topic: 'order.created', delivered: true },
    { topic: 'order.paid', delivered: false },
  ],
};
const NOTHING: ShownAmounts = {
  subtotal: null,
  discount: null,
  shipping: null,
  tax: null,
  total: null,
  currency: null,
};
const SHOWN: ShownAmounts = {
  subtotal: 18,
  discount: 1.8,
  shipping: 3.95,
  tax: 3.36,
  total: 20.15,
  currency: 'GBP',
};

describe('compare', () => {
  test('holds the order to what the payment page showed', () => {
    const checks = compare(ORDER, { ...SHOWN, total: 19.15 }, {});
    expect(checks).toContainEqual({
      field: 'total',
      against: 'payment_page',
      state: 'differs',
      expected: 19.15,
      actual: 20.15,
    });
    expect(checks.filter((check) => check.state === 'matches').map((check) => check.field)).toEqual([
      'subtotal',
      'discount',
      'shipping',
      'tax',
      'currency',
    ]);
  });

  test('holds the order to what the file expects, beside the payment page', () => {
    const checks = compare(ORDER, SHOWN, { total: 20.15, tax: 3 });
    expect(checks.filter((check) => check.field === 'total').map((check) => check.against)).toEqual([
      'file',
      'payment_page',
    ]);
    expect(checks).toContainEqual({
      field: 'tax',
      against: 'file',
      state: 'differs',
      expected: 3,
      actual: 3.36,
    });
  });

  test('what neither names is said not to have been checked', () => {
    expect(compare(ORDER, NOTHING, {})).toEqual(
      ['subtotal', 'discount', 'shipping', 'tax', 'total', 'currency'].map((field) => ({
        field,
        against: null,
        state: 'not_checked',
        expected: null,
        actual: ORDER[field as 'total'],
      })),
    );
  });

  test('an order that was not read checks nothing', () => {
    const checks = compare(null, SHOWN, { total: 20.15, webhooks: ['order.paid'] });
    expect(new Set(checks.map((check) => check.state))).toEqual(new Set(['not_checked']));
    expect(checks.every((check) => check.actual === null)).toBe(true);
    expect(checks.find((check) => check.against === 'file' && check.field === 'total')?.expected).toBe(20.15);
  });

  test('a discount code is compared as a shop would, in either case of letters', () => {
    const code = (expected: string) =>
      compare(ORDER, NOTHING, { discount_code: expected }).find((check) => check.field === 'discount_code')
        ?.state;
    expect(code('test10')).toBe('matches');
    expect(code('TEST20')).toBe('differs');
  });

  test('the stock change is that of every line together', () => {
    const [change] = compare(ORDER, NOTHING, { stock_change: -3 }).filter(
      (check) => check.field === 'stock_change',
    );
    expect(change).toMatchObject({ state: 'matches', expected: -3, actual: -3 });
    const unknown = compare({ ...ORDER, stock: null }, NOTHING, { stock_change: -3 });
    expect(unknown.find((check) => check.field === 'stock_change')).toMatchObject({
      state: 'not_checked',
      actual: null,
    });
  });

  test('a webhook matches only when it was delivered', () => {
    const webhooks = (expected: string[], order: OrderData = ORDER) =>
      compare(order, NOTHING, { webhooks: expected }).find((check) => check.field === 'webhooks');
    expect(webhooks(['order.created'])).toMatchObject({ state: 'matches' });
    expect(webhooks(['order.created', 'order.paid'])).toMatchObject({
      state: 'differs',
      expected: ['order.created', 'order.paid'],
      actual: ['order.created'],
    });
    expect(webhooks(['order.refunded'])).toMatchObject({ state: 'differs' });
    expect(webhooks(['order.created'], { ...ORDER, webhooks: null })).toMatchObject({ state: 'not_checked' });
  });

  test('a fraction of a penny is not a difference', () => {
    const checks = compare({ ...ORDER, total: 0.1 + 0.2 }, NOTHING, { total: 0.3 });
    expect(checks.find((check) => check.field === 'total')?.state).toBe('matches');
  });
});
