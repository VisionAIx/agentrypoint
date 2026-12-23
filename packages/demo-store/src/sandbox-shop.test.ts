import { afterEach, describe, expect, test, vi } from 'vitest';
import { createDemoStore, type DemoStoreOptions, FAULT_IDS, SANDBOX_CARD } from './index.ts';

const ORIGIN = 'https://demo.test';
const DECLARATION = '/.well-known/agentrypoint-sandbox.json';

function visitor(options: DemoStoreOptions = {}) {
  const store = createDemoStore(options);
  const jar = new Map<string, string>();
  async function send(method: string, path: string, form?: Record<string, string>, referer?: string) {
    const headers = new Headers();
    if (jar.size > 0) headers.set('cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '));
    if (referer) headers.set('referer', `${ORIGIN}${referer}`);
    let body: string | undefined;
    if (form) {
      body = new URLSearchParams(form).toString();
      headers.set('content-type', 'application/x-www-form-urlencoded');
    }
    const response = await store.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body }));
    for (const line of response.headers.getSetCookie()) {
      const [pair = ''] = line.split(';');
      jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    return response;
  }
  async function go(method: string, path: string, form?: Record<string, string>) {
    let response = await send(method, path, form);
    let at = path;
    for (let hops = 0; response.status === 303 && hops < 5; hops++) {
      at = response.headers.get('location') ?? '';
      response = await send('GET', at);
    }
    return { status: response.status, path: at, html: await response.text() };
  }
  return { send, go };
}

const DETAILS = {
  email: 'shopper@example.com',
  name: 'Test Shopper',
  address: '1 Test Street',
  city: 'Testford',
  postcode: 'TE5 7ER',
  delivery: 'standard',
};
const CARD = {
  'card-number': SANDBOX_CARD,
  'card-expiry': `12/${String(new Date().getUTCFullYear() + 2).slice(2)}`,
  'card-code': '123',
};

/** A visitor at the payment page: one t-shirt in M, the discount code, standard delivery. */
async function atPayment(options: DemoStoreOptions = {}, code: string | null = 'TEST10') {
  const shopper = visitor(options);
  await shopper.go('POST', '/sandbox/cart/add', { id: 'blue-cotton-t-shirt', size: 'M', quantity: '1' });
  if (code !== null) await shopper.go('POST', '/sandbox/cart/discount', { code });
  const payment = await shopper.go('POST', '/sandbox/checkout', DETAILS);
  expect(payment.path).toBe('/sandbox/checkout/payment');
  return { shopper, payment };
}

async function placed(options: DemoStoreOptions = {}) {
  const { shopper } = await atPayment(options);
  const page = await shopper.go('POST', '/sandbox/checkout/payment', CARD);
  const number = page.path.replace('/sandbox/orders/', '');
  const data = await shopper.send('GET', `/.well-known/agentrypoint-sandbox/orders/${number}`);
  return { shopper, page, number, data: (await data.json()) as Record<string, unknown> };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the declaration', () => {
  const declared = async (options: DemoStoreOptions = {}) => {
    const response = await visitor(options).send('GET', DECLARATION);
    return { status: response.status, body: response.status === 200 ? await response.json() : null };
  };
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

  test('is at the root of the site and says that the store is a test store for the next 30 days', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
    expect(await declared()).toEqual({
      status: 200,
      body: {
        agentrypoint_sandbox: 1,
        environment: 'test',
        payments: 'test',
        expires: '2027-01-22',
        order_url: '/.well-known/agentrypoint-sandbox/orders/{order}',
      },
    });
  });

  test('can be made wrong in each of the ways it is refused for', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-23T12:00:00Z') });
    expect((await declared({ declaration: 'missing' })).status).toBe(404);
    expect((await declared({ declaration: 'expired' })).body).toMatchObject({ expires: inDays(-1) });
    expect((await declared({ declaration: 'too_far' })).body).toMatchObject({ expires: inDays(91) });
    expect((await declared({ declaration: 'redirect' })).status).toBe(302);
    expect(Object.keys((await declared({ declaration: 'malformed' })).body as object)).toHaveLength(6);
  });
});

describe('the test shop', () => {
  test('sells a t-shirt with a discount code, a delivery choice and tax, and shows what it comes to', async () => {
    const { payment } = await atPayment();
    const text = payment.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Subtotal £18.00');
    expect(text).toContain('Discount (TEST10) -£1.80');
    expect(text).toContain('Delivery £3.95');
    expect(text).toContain('VAT (included) £3.36');
    expect(text).toContain('Total £20.15');
  });

  test('takes express delivery and no code, and refuses a code it does not have', async () => {
    const shopper = visitor();
    await shopper.go('POST', '/sandbox/cart/add', { id: 'red-canvas-cap', size: 'One size', quantity: '2' });
    const refused = await shopper.go('POST', '/sandbox/cart/discount', { code: 'FREE' });
    expect(refused.status).toBe(422);
    const { html } = await shopper.go('POST', '/sandbox/checkout', { ...DETAILS, delivery: 'express' });
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Delivery £7.95');
    expect(text).not.toContain('Discount (');
    expect(text).toContain('Total £35.95');
  });

  test('places an order, says so on its own page, and gives the order as data', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-23T12:00:07.900Z') });
    const { page, number, data } = await placed();
    expect(page.path).toMatch(/^\/sandbox\/orders\/TEST-[A-Za-z0-9._-]+$/);
    expect(page.html).toContain(`Order number: <strong>${number}</strong>`);
    expect(data).toEqual({
      order: number,
      status: 'paid',
      placed_at: '2026-12-23T12:00:07.000Z',
      currency: 'GBP',
      discount_code: 'TEST10',
      lines: [{ title: 'Blue cotton t-shirt, size M', quantity: 1 }],
      subtotal: 18,
      discount: 1.8,
      shipping: 3.95,
      tax: 3.36,
      total: 20.15,
      stock: [{ title: 'Blue cotton t-shirt, size M', before: 12, after: 11 }],
      webhooks: [
        { topic: 'order.created', delivered: true },
        { topic: 'order.paid', delivered: true },
      ],
    });
  });

  test('has one fewer in stock afterwards, and an empty basket', async () => {
    const { shopper } = await placed();
    const { html } = await shopper.go('GET', '/sandbox/products/blue-cotton-t-shirt');
    expect(html).toContain('M (11 in stock)');
    expect(html).toContain('S (12 in stock)');
    expect((await shopper.go('GET', '/sandbox/cart')).html).toContain('Your basket is empty');
  });

  test('gives each order a number of its own', async () => {
    expect((await placed()).number).not.toBe((await placed()).number);
  });

  test('takes the published test card and no other', async () => {
    expect(SANDBOX_CARD).toBe('4242424242424242');
    const { shopper } = await atPayment();
    for (const wrong of [
      { 'card-number': '5555 5555 5555 4444' },
      { 'card-number': '' },
      { 'card-expiry': '01/20' },
      { 'card-expiry': 'soon' },
      { 'card-code': '' },
    ]) {
      const refused = await shopper.go('POST', '/sandbox/checkout/payment', { ...CARD, ...wrong });
      expect(refused.status).toBe(422);
      expect(refused.path).toBe('/sandbox/checkout/payment');
    }
    const spaced = await shopper.go('POST', '/sandbox/checkout/payment', {
      ...CARD,
      'card-number': '4242 4242 4242 4242',
    });
    expect(spaced.path).toMatch(/^\/sandbox\/orders\//);
  });

  test('has no payment page without a basket or without details', async () => {
    const shopper = visitor();
    expect((await shopper.go('GET', '/sandbox/checkout/payment')).path).toBe('/sandbox/cart');
    await shopper.go('POST', '/sandbox/cart/add', { id: 'red-canvas-cap', size: 'One size', quantity: '1' });
    expect((await shopper.go('GET', '/sandbox/checkout/payment')).path).toBe('/sandbox/checkout');
    const missing = await shopper.go('POST', '/sandbox/checkout', { ...DETAILS, email: '' });
    expect(missing.status).toBe(422);
    expect(missing.html).toContain('Enter an email address');
  });

  test('answers for its own basket when one of its pages asks the site root', async () => {
    const { shopper } = await atPayment();
    const cart = await shopper.send('GET', '/cart.js', undefined, '/sandbox/checkout/payment');
    expect(await cart.json()).toMatchObject({
      item_count: 1,
      items: [{ url: '/sandbox/products/blue-cotton-t-shirt?variant=1002' }],
    });
    const other = await shopper.send('GET', '/cart.js', undefined, '/f/none/cart');
    expect(await other.json()).toMatchObject({ item_count: 0 });
  });

  test.each([
    'TEST-',
    'TEST-9.9.9.9-D-S-AAAAAAAA-AAAAAAAA',
    'TEST-0.1.1.12-D-S-AAAAAAAA',
    'hello',
    '%E0%A4%A',
    'TEST-0.1.1.12-D-S-<b>',
  ])('an order called %s does not exist', async (number) => {
    const shopper = visitor();
    expect((await shopper.send('GET', `/sandbox/orders/${number}`)).status).toBe(404);
    expect((await shopper.send('GET', `/.well-known/agentrypoint-sandbox/orders/${number}`)).status).toBe(
      404,
    );
  });
});

describe('the ways it can be made to misbehave', () => {
  test('a live key, or a frame from elsewhere, on the payment page', async () => {
    const live = (await atPayment({ live_key: true })).payment.html;
    expect(live).toMatch(/pk_live_[A-Za-z0-9]{16,}/);
    const framed = (await atPayment({ foreign_frame: 'http://127.0.0.1:9/card' })).payment.html;
    expect(framed).toContain('<iframe src="http://127.0.0.1:9/card"');
    const { payment } = await atPayment();
    expect(payment.html).not.toMatch(/pk_live_|<iframe/);
  });

  test('an order with the wrong tax, a webhook that was not delivered, or stock that did not change', async () => {
    expect((await placed({ wrong_tax: true })).data).toMatchObject({ tax: 0.96, total: 20.15 });
    expect((await placed({ webhook_failed: true })).data).toMatchObject({
      webhooks: [
        { topic: 'order.created', delivered: true },
        { topic: 'order.paid', delivered: false },
      ],
    });
    expect((await placed({ stock_unchanged: true })).data).toMatchObject({
      stock: [{ before: 12, after: 12 }],
    });
  });
});

describe('cannot be mistaken for the shops under /f/', () => {
  test('says on every page that it is a test shop, under another name', async () => {
    const { shopper, payment } = await atPayment();
    const pages = [payment.html];
    for (const path of [
      '/sandbox/',
      '/sandbox/products/red-canvas-cap',
      '/sandbox/cart',
      '/sandbox/checkout',
    ]) {
      pages.push((await shopper.go('GET', path)).html);
    }
    for (const html of pages) {
      expect(html).toContain('Calder Lane test shop');
      expect(html).toContain('Orders here are test orders. No money moves and nothing is sent.');
      expect(html).not.toContain('name="agentrypoint-sandbox"');
    }
  });

  test('every page of the other shops says that it is no part of the test shop', async () => {
    for (const fault of FAULT_IDS.filter((id) => id !== 'bot-protection')) {
      const { html } = await visitor().go('GET', `/f/${fault}/`);
      expect(html, fault).toContain('<meta name="agentrypoint-sandbox" content="none">');
    }
  });

  test('the other shops still take no payment, with the card the test shop takes', async () => {
    const shopper = visitor();
    await shopper.go('POST', '/f/none/cart/add', { id: 'blue-cotton-t-shirt', size: 'M', quantity: '1' });
    await shopper.go('POST', '/f/none/checkout', DETAILS);
    const answer = await shopper.go('POST', '/f/none/checkout/payment', CARD);
    expect(answer.html).toContain('Your order was not placed and no payment was taken.');
    expect(answer.html).not.toContain('Order number');
  });
});
