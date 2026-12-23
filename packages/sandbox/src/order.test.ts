import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { StoreFetch } from './declaration.ts';
import {
  orderFrom,
  orderNamedOn,
  orderNumberInAddress,
  orderNumbersIn,
  readOrder,
  saysNotPaid,
  saysPaid,
} from './order.ts';

const GIVEN = {
  order: 'T-1001',
  status: 'paid',
  placed_at: '2026-12-23T13:01:02+01:00',
  currency: 'GBP',
  discount_code: 'TEST10',
  lines: [{ title: 'Blue cotton t-shirt', quantity: 1 }],
  subtotal: 18,
  discount: '1.80',
  shipping: 3.95,
  tax: 3.36,
  total: 20.15,
  stock: [{ title: 'Blue cotton t-shirt, size M', before: 12, after: 11 }],
  webhooks: [{ topic: 'order.created', delivered: true }],
};

describe('orderFrom', () => {
  test('reads what the store gives', () => {
    expect(orderFrom(GIVEN)).toEqual({
      status: 'paid',
      placed_at: '2026-12-23T12:01:02.000Z',
      currency: 'GBP',
      discount_code: 'TEST10',
      lines: [{ title: 'Blue cotton t-shirt', quantity: 1 }],
      subtotal: 18,
      discount: 1.8,
      shipping: 3.95,
      tax: 3.36,
      total: 20.15,
      stock: [{ title: 'Blue cotton t-shirt, size M', before: 12, after: 11 }],
      webhooks: [{ topic: 'order.created', delivered: true }],
    });
  });

  test('what it does not give, or gives wrongly, is null and never a guess', () => {
    expect(
      orderFrom({
        status: 7,
        currency: 'pounds',
        total: 'about twenty',
        tax: Number.NaN,
        subtotal: -1,
        lines: 'one shirt',
        stock: [{ title: 'Shirt', before: 12 }],
        webhooks: [{ topic: 'order.created', delivered: 'yes' }],
      }),
    ).toEqual({
      status: null,
      placed_at: null,
      currency: null,
      discount_code: null,
      lines: null,
      subtotal: null,
      discount: null,
      shipping: null,
      tax: null,
      total: null,
      stock: null,
      webhooks: null,
    });
    expect(orderFrom(['an order'])).toBeNull();
    expect(orderFrom(null)).toBeNull();
  });

  test.each([
    ['2026-12-23T12:01:02Z', '2026-12-23T12:01:02.000Z'],
    ['2026-12-23T12:01:02.345Z', '2026-12-23T12:01:02.345Z'],
    ['2026-12-23T07:01:02-0500', '2026-12-23T12:01:02.000Z'],
    // Not the whole of a time: which moment it is would be a guess.
    ['2026-12-23T12:01:02', null],
    ['2026-12-23', null],
    ['23/12/2026 12:01', null],
    ['2026-13-45T12:01:02Z', null],
    [1_766_491_262, null],
  ])('the time %s is read as %s', (given, read) => {
    expect(orderFrom({ placed_at: given })?.placed_at).toBe(read);
  });

  test('cleans and cuts text, and cuts long lists', () => {
    const order = orderFrom({
      status: `paid\u0000\u202e\n${'x'.repeat(500)}`,
      lines: Array.from({ length: 200 }, (_, index) => ({ title: `Line ${index}`, quantity: 1 })),
    });
    expect(order?.status).toMatch(/^paid x+$/);
    expect(order?.status?.length).toBeLessThanOrEqual(200);
    expect(order?.lines).toHaveLength(50);
  });
});

describe('orderNumbersIn', () => {
  test.each([
    ['Thank you. Order number: T-1001. We have sent a receipt.', 'T-1001'],
    ['Order number:\n4821\nDate:\n23 December 2026', '4821'],
    ['Your order #1007 is confirmed', '1007'],
    ['Order no. 000123', '000123'],
    ['Order ID 9f8e7d', '9f8e7d'],
    ['Order reference: AB_12.3', 'AB_12.3'],
    ['Confirmation number is QX77Z', 'QX77Z'],
  ])('%j gives %s', (text, number) => {
    expect(orderNumbersIn(text)).toEqual([number]);
  });

  test.each([
    'Order summary\n1 x Blue cotton t-shirt',
    'Order number: pending',
    'Order 2 more and save',
    'Reorder #1007',
    `Order number: 1${'0'.repeat(400)}`,
    '',
  ])('%j gives none', (text) => {
    expect(orderNumbersIn(text)).toEqual([]);
  });

  test('gives every one, in order', () => {
    expect(orderNumbersIn('Your last order #1006 was sent.\nOrder number: 1007')).toEqual(['1006', '1007']);
  });
});

describe('orderNumberInAddress', () => {
  test.each([
    ['https://shop.example.com/checkout/order-received/4821/?key=abc', '4821'],
    ['https://shop.example.com/orders/T-1001', 'T-1001'],
    ['https://shop.example.com/order/T-1001/thanks', 'T-1001'],
    ['https://shop.example.com/orders/new', null],
    ['https://shop.example.com/checkout/payment', null],
    ['about:blank', null],
  ])('%s gives %s', (address, number) => {
    expect(orderNumberInAddress(address)).toBe(number);
  });
});

describe('readOrder', () => {
  const ORIGIN = 'https://shop.example.com';
  const PATH = '/test-orders/{order}?full=1';
  const asked: string[] = [];
  const answering =
    (answer: () => Response): StoreFetch =>
    async (url) => {
      asked.push(url);
      return answer();
    };

  test('asks the declared address for the one order', async () => {
    const order = await readOrder(
      ORIGIN,
      PATH,
      'T-1001',
      answering(() => Response.json(GIVEN)),
    );
    expect(asked).toEqual([`${ORIGIN}/test-orders/T-1001?full=1`]);
    expect(order).toMatchObject({ state: 'found', order: { total: 20.15 } });
  });

  test.each([404, 410])('an answer of %i says that there is no such order', async (status) => {
    const answer = answering(() => Response.json({}, { status }));
    expect(await readOrder(ORIGIN, PATH, 'T-1001', answer)).toEqual({ state: 'none' });
  });

  test.each<[string, () => Response]>([
    ['a redirect', () => new Response(null, { status: 302, headers: { location: '/' } })],
    ['a fault', () => Response.json(GIVEN, { status: 500 })],
    ['data that names no order', () => Response.json({ ...GIVEN, order: undefined })],
    ['a page', () => new Response('<h1>Order</h1>')],
    ['another order', () => Response.json({ ...GIVEN, order: 'T-1002' })],
    ['too much', () => new Response(JSON.stringify({ ...GIVEN, pad: 'x'.repeat(300_000) }))],
  ])('%s says nothing about the order', async (_, answer) => {
    expect(await readOrder(ORIGIN, PATH, 'T-1001', answering(answer))).toEqual({ state: 'unreadable' });
  });

  test('a number that could lead somewhere else is never asked about', async () => {
    asked.length = 0;
    for (const number of ['../admin', 'a/b', '..', '', 'x y', '%2e%2e']) {
      expect(
        await readOrder(
          ORIGIN,
          PATH,
          number,
          answering(() => Response.json(GIVEN)),
        ),
      ).toEqual({ state: 'unreadable' });
    }
    expect(asked).toEqual([]);
  });
});

describe('saysNotPaid', () => {
  test.each([
    'failed',
    'payment_failed',
    'Declined',
    'cancelled',
    'canceled',
    'voided',
    'not paid',
    'unpaid',
    'denied',
    'unsuccessful',
    'not_authorized',
    'requires_payment_method',
  ])('%s is no order', (status) => expect(saysNotPaid(status)).toBe(true));
  test.each(['paid', 'processing', 'on-hold', 'pending', 'completed', 'authorized', 'avoided', '', null])(
    '%s may be one',
    (status) => expect(saysNotPaid(status)).toBe(false),
  );
});

describe('saysPaid', () => {
  test('takes each word that the documentation gives for an order that was paid for', () => {
    const page = readFileSync(new URL('../../../docs/sandbox.md', import.meta.url), 'utf8');
    const said = /- `status` must say that the order was paid for: ([\s\S]*?)\n- `placed_at`/.exec(page)?.[1];
    const words = [...(said ?? '').matchAll(/`(\w+)`/g)].map((match) => match[1] ?? '');
    expect(words).toHaveLength(9);
    for (const word of words) expect([word, saysPaid(word)]).toEqual([word, true]);
  });

  test.each(['paid', 'Paid', 'authorized', 'authorised', 'captured', 'succeeded', 'completed', 'processing'])(
    '%s is paid for',
    (status) => {
      expect(saysPaid(status)).toBe(true);
      expect(saysNotPaid(status)).toBe(false);
    },
  );
  test.each([
    'pending',
    'on-hold',
    'awaiting payment',
    'partially_paid',
    'not paid',
    'unpaid',
    'payment processing',
    'refunded',
    'new',
    '',
    null,
  ])('%s does not say so', (status) => expect(saysPaid(status)).toBe(false));
});

describe('orderNamedOn', () => {
  const on = (text: string, address = 'https://shop.example.com/thanks', before: string[] = []) =>
    orderNamedOn(text, address, new Set(before));

  test('one number, said more than once and in the address too, is one', () => {
    expect(on('Order #1001. Order number: 1001', 'https://shop.example.com/orders/1001')).toEqual(['1001']);
  });

  test('gives every number that is called an order, and then nothing else', () => {
    expect(on('Order #1001, order #1002, confirmation #AB12', 'https://shop.example.com/orders/77')).toEqual([
      '1001',
      '1002',
    ]);
  });

  test('takes a confirmation, and then the address, where nothing is called an order', () => {
    const address = 'https://shop.example.com/orders/77';
    expect(on('Confirmation #AB12', address)).toEqual(['AB12']);
    expect(on('Thank you', address)).toEqual(['77']);
    expect(on('Thank you')).toEqual([]);
  });

  test('leaves out what was there before', () => {
    const address = 'https://shop.example.com/orders/77';
    expect(on('Order #1001, order #1002', address, ['1001', '77'])).toEqual(['1002']);
    expect(on('Order #1001', address, ['1001'])).toEqual(['77']);
  });
});
