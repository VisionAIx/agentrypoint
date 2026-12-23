import { readFileSync } from 'node:fs';
import { actionOf, TRAFFIC_ACTIONS } from '@agentrypoint/traffic';
import { describe, expect, test } from 'vitest';
import {
  ACTIONS,
  type Action,
  classifyAction,
  DECISIONS,
  DEFAULT_POLICY,
  decide,
  IDENTITY_STATUSES,
  type IdentityStatus,
  type Policy,
  parsePolicy,
} from './index.ts';

/** Requests as a server gets them, and what each is for. */
const REQUESTS: Record<Action, string[]> = {
  discovery: [
    'GET /',
    'HEAD /',
    'get /products/tea',
    'GET /products/tea.js',
    'GET /products/cart',
    'GET /collections/all?sort_by=price',
    'GET /wp-json/wc/store/v1/products?slug=tea',
    'GET /search?q=checkout',
    'GET /blogs/news/checkout',
    'GET /pages/payment',
    'GET /cart-covers',
    'GET /robots.txt',
    'GET /.well-known/ucp',
    'GET https://shop.example/en-gb/products/tea',
    'GET https://shop.example',
  ],
  basket: [
    'GET /cart',
    'GET /cart.js',
    'POST /cart/add.js',
    'POST /en-gb/cart/change.js',
    'GET /cart.php?action=add&product_id=4',
    'POST /wp-json/wc/store/v1/cart/add-item',
    'POST /?wc-ajax=add_to_cart',
    'GET /shop/tea/?add-to-cart=12',
    'GET /checkout/cart/',
    'POST /checkout/cart/add/uenc/aHR0cA,,/product/12/',
    'POST /rest/V1/carts/mine/items',
    'GET /index.php?route=checkout/cart',
    'GET /de/warenkorb',
    'GET /cs/ko%C5%A1%C3%ADk',
    'GET /bag',
    'GET //cart//',
  ],
  checkout: [
    'GET /checkout',
    'GET /en/checkout/',
    'GET /checkouts/cn/abc123/information',
    'POST /checkout/payment',
    'GET /cart/checkout',
    'GET /customer/checkout',
    'GET /checkout/login',
    'POST /wp-json/wc/store/v1/checkout',
    'POST /?wc-ajax=checkout',
    'GET /my-account/order-pay/512',
    'POST /checkout_sessions/cs_1/complete',
    'PUT /rest/V1/carts/mine/order',
    'POST /api/orders',
    'GET /index.php?route=checkout/checkout',
    'GET /fr/paiement',
    'GET /pl/zam%C3%B3wienie',
    // Written so as not to be recognised.
    'GET /%63heckout',
    'GET /CHECKOUT',
    'GET //checkout',
    'GET /checkout;v=1',
    'GET /products/../checkout',
    'GET /shop%2Fcheckout',
    'GET /%E0%A4%A/checkout',
  ],
  account: [
    'GET /account',
    'POST /account/login',
    'GET /my-account/payment-methods/',
    'GET /customers/me',
    'POST /wp-login.php',
    'GET /login?return_to=/checkout',
    'GET /orders/10442',
    'GET /fr/connexion',
    'POST /account/orders/12/return',
  ],
  other: [
    'GET /assets/theme.css',
    'GET /assets/checkout.js',
    'GET /favicon.ico',
    'POST /contact',
    'POST /graphql',
    'DELETE /reviews/4',
    'OPTIONS /checkout',
    'GET *',
    'GET ',
    ' /',
  ],
};

const parts = (request: string): [string, string] => {
  const [method = '', path = ''] = request.split(' ');
  return [method, path];
};

describe('what a request sets out to do', () => {
  test.each(ACTIONS)('%s', (action) => {
    for (const request of REQUESTS[action]) {
      expect(classifyAction(...parts(request)), request).toBe(action);
    }
  });

  test('an address that was made to be slow is answered all the same', () => {
    const began = Date.now();
    for (const path of [`/${'a/'.repeat(8000)}`, `/${'%'.repeat(16_000)}`, `/?${'&'.repeat(16_000)}`]) {
      classifyAction('GET', path);
    }
    expect(Date.now() - began).toBeLessThan(500);
  });
});

/**
 * `@agentrypoint/traffic` sorts the lines of an access log with the same rules. This package has no
 * dependencies, so it holds a copy. A shop that reads its log and then sets a policy from it must not
 * find the same request under two names.
 */
describe('the copy of the rules that a log is read with', () => {
  test('has the same five names', () => {
    expect(ACTIONS).toEqual(TRAFFIC_ACTIONS);
  });

  test('gives the same answer for the same addresses', () => {
    for (const request of Object.values(REQUESTS).flat()) {
      expect(classifyAction(...parts(request)), request).toBe(actionOf(...parts(request)));
    }
  });

  test('is the same text, line for line, below its first comment', () => {
    /** The rules of a file: all that stands under the comment, the types and the names of the two. */
    const rulesOf = (file: string): string => {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
      return source
        .slice(source.indexOf('\nconst lettersOf'))
        .replace(/export function \w+\((.*)\): \w+ \{/, 'export function ($1) {');
    };
    expect(rulesOf('./action.ts').length).toBeGreaterThan(10_000);
    expect(rulesOf('./action.ts')).toBe(rulesOf('../../traffic/src/action.ts'));
  });
});

describe('the starting policy', () => {
  const of = (status: IdentityStatus, action: Action) => decide(DEFAULT_POLICY, status, action);

  test('refuses an order to who proves nothing, however its address is written', () => {
    for (const request of [
      'POST /?wc-ajax=%63heckout',
      'POST /?wc%2Dajax=checkout',
      'POST /shop/index.php?route=checkout/confirm',
      'POST /shop/index.php?controller=order',
      'POST /?rest_route=/wc/store/v1/checkout',
      'POST /c/checkout',
      'POST /pages/checkout',
      'GET /module/ps_cashondelivery/validation',
      'POST /?wc-ajax=add_to_cart&wc-ajax=checkout',
      'POST /checkout/..;/products/tea',
      'GET /checkout/placeOrder;x.css',
      'POST /?pagename=checkout',
      'POST /?page_id=7&order-pay=512',
    ]) {
      expect(of('unverified', classifyAction(...parts(request))), request).toBe('deny');
    }
  });

  test('lets everyone read and fill a basket, whoever they are', () => {
    for (const status of IDENTITY_STATUSES) {
      expect(of(status, 'discovery')).toBe('allow');
      expect(of(status, 'basket')).toBe('allow');
      expect(of(status, 'other')).toBe('allow');
    }
  });

  test('asks before an account is changed, by a sender that is known as well', () => {
    for (const status of IDENTITY_STATUSES) expect(of(status, 'account')).toBe('ask');
  });

  test('refuses a checkout by an unknown sender, and asks about one that is known', () => {
    expect(of('verified', 'checkout')).toBe('ask');
    expect(of('likely_agent', 'checkout')).toBe('deny');
    expect(of('unverified', 'checkout')).toBe('deny');
  });
});

describe('a decision', () => {
  test('is what the policy says for this sender and this action, and nothing else', () => {
    const policy = structuredClone(DEFAULT_POLICY);
    policy.likely_agent.basket = 'deny';
    expect(decide(policy, 'likely_agent', 'basket')).toBe('deny');
    expect(decide(policy, 'verified', 'basket')).toBe('allow');
    expect(decide(policy, 'likely_agent', 'discovery')).toBe('allow');
  });

  test('is a refusal where the policy says nothing, which only an unchecked policy can', () => {
    expect(decide({} as Policy, 'verified', 'discovery')).toBe('deny');
    expect(decide({ verified: {} } as Policy, 'verified', 'discovery')).toBe('deny');
    expect(decide(DEFAULT_POLICY, 'constructor' as IdentityStatus, 'name' as Action)).toBe('deny');
    const odd = { ...DEFAULT_POLICY, verified: { ...DEFAULT_POLICY.verified, basket: 'yes' } };
    expect(decide(odd as unknown as Policy, 'verified', 'basket')).toBe('deny');
  });
});

describe('a policy that was saved or pasted', () => {
  const pasted = (): Record<string, Record<string, unknown>> => JSON.parse(JSON.stringify(DEFAULT_POLICY));

  test('is read back as it was, in an object of its own', () => {
    const value = pasted();
    const policy = parsePolicy(value);
    expect(policy).toEqual(DEFAULT_POLICY);
    (value.verified as Record<string, unknown>).basket = 'deny';
    expect(policy?.verified.basket).toBe('allow');
  });

  test('may use each of the three answers anywhere', () => {
    for (const decision of DECISIONS) {
      const value = Object.fromEntries(
        IDENTITY_STATUSES.map((status) => [
          status,
          Object.fromEntries(ACTIONS.map((action) => [action, decision])),
        ]),
      );
      expect(parsePolicy(value)).toEqual(value);
    }
  });

  test('is refused when a part is missing, wrong or not known, so no rule is dropped unseen', () => {
    const without = (change: (value: ReturnType<typeof pasted>) => void) => {
      const value = pasted();
      change(value);
      return parsePolicy(value);
    };
    expect(without((value) => delete value.unverified)).toBeNull();
    expect(without((value) => delete value.verified?.checkout)).toBeNull();
    expect(without((value) => Object.assign(value.verified ?? {}, { checkout: 'Deny' }))).toBeNull();
    expect(without((value) => Object.assign(value.verified ?? {}, { checkout: null }))).toBeNull();
    expect(without((value) => Object.assign(value.verified ?? {}, { refund: 'deny' }))).toBeNull();
    expect(without((value) => Object.assign(value, { partner: value.verified }))).toBeNull();
    expect(
      without((value) => Object.assign(value, { verified: Object.values(value.verified ?? {}) })),
    ).toBeNull();
  });

  test.each([[null], [undefined], ['{}'], [7], [[]], [{}], [() => DEFAULT_POLICY]])('is not %s', (value) => {
    expect(parsePolicy(value)).toBeNull();
  });

  test('has its parts itself, and does not inherit them', () => {
    expect(parsePolicy(Object.create(DEFAULT_POLICY))).toBeNull();
  });
});
