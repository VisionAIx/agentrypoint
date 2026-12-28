import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';
import {
  ORDER_ENDPOINTS,
  orderCreatingEndpoint,
  orderEndpoint,
} from '../../adapters/harness/src/order-endpoints.ts';
import { actionOf, TRAFFIC_ACTIONS, type TrafficAction } from './index.ts';

/** Each request as a log has it, and what it is for. */
function expectAll(action: TrafficAction, requests: string[]): void {
  for (const request of requests) {
    const [method = '', path = ''] = request.split(' ');
    expect(actionOf(method, path), request).toBe(action);
  }
}

describe('what a request is for', () => {
  test('there are five answers', () => {
    expect(TRAFFIC_ACTIONS).toEqual(['discovery', 'basket', 'account', 'checkout', 'other']);
  });

  test('discovery: reading pages, product data and what a site says of itself', () => {
    expectAll('discovery', [
      'GET /',
      'HEAD /',
      'get /products/tea',
      'GET /products/tea.js',
      'GET /products/tea.json',
      'GET /wp-json/wc/store/v1/products?slug=tea',
      'GET /collections/all?sort_by=price',
      'GET /search?q=checkout',
      'GET /robots.txt',
      'GET /sitemap.xml',
      'GET /llms.txt',
      'GET /.well-known/ucp',
      'GET https://shop.example/en-gb/products/tea',
      'GET https://shop.example',
    ]);
  });

  test('basket: looking at it and changing it, however the platform asks', () => {
    expectAll('basket', [
      'GET /cart',
      'GET /cart.js',
      'POST /cart/add',
      'POST /cart/add.js',
      'POST /en-gb/cart/change.js',
      'GET /cart.php?action=add&product_id=4',
      'GET /wp-json/wc/store/v1/cart',
      'POST /wp-json/wc/store/v1/cart/add-item',
      'POST /?wc-ajax=add_to_cart',
      'GET /shop/tea/?add-to-cart=12',
      'GET /checkout/cart/',
      'POST /checkout/cart/add/uenc/aHR0cA,,/product/12/',
      'POST /rest/V1/carts/mine/items',
      'GET /index.php?route=checkout/cart',
      'GET /bag',
      'GET /en-gb/bag',
      'GET /view_cart',
      'GET https://shop.example/basket?x=1#top',
    ]);
  });

  test('checkout: the steps to an order, paying for one and placing one', () => {
    expectAll('checkout', [
      'GET /checkout',
      'GET /en/checkout/',
      'GET /checkouts/cn/abc123/information',
      'POST /checkout/payment',
      'GET /cart/checkout',
      'GET /customer/checkout',
      'GET /checkout/login',
      'POST /wp-json/wc/store/v1/checkout',
      'POST /?wc-ajax=checkout',
      'GET /checkout/order-pay/512/?pay_for_order=true',
      'GET /my-account/order-pay/512',
      'POST /checkout_sessions',
      'POST /checkout_sessions/cs_1/complete',
      'POST /rest/V1/carts/mine/payment-information',
      'PUT /rest/V1/carts/mine/order',
      'POST /api/orders',
      'GET /index.php?route=checkout/checkout',
      'GET /order',
      'GET /fr/order',
      'GET /product/12/checkout',
      'GET /%63heckout',
    ]);
  });

  test('account: signing in, a customer’s own pages and the orders already placed', () => {
    expectAll('account', [
      'GET /account',
      'POST /account/login',
      'GET /my-account/orders/',
      'GET /my-account/payment-methods/',
      'GET /customer/account/create',
      'GET /customers/me',
      'POST /wp-login.php',
      'GET /login?return_to=/checkout',
      'GET /orders/10442',
      'GET /order/10442',
      'GET /bestellung/2026-10442',
      'GET /index.php?route=account/login',
      'POST /account/orders/12/return',
    ]);
  });

  test('other: the files a page loads, and sending something that is none of these', () => {
    expectAll('other', [
      'GET /assets/theme.css',
      'GET /cdn/shop/files/tea.jpg?v=1',
      'GET /assets/checkout.js',
      'GET /favicon.ico',
      'POST /contact',
      'POST /graphql',
      'POST /api/ucp/mcp',
      'DELETE /reviews/4',
      'OPTIONS /products/tea',
      'OPTIONS /checkout',
      'GET /cdn/shop/t/4/assets/cart.js?v=2',
      ' /',
      'GET *',
      'GET ',
    ]);
  });

  test('a word for a basket or a checkout that names something to read is only read', () => {
    expectAll('discovery', [
      'GET /products/cart',
      'GET /collections/basket',
      'GET /product-category/garden/trolley/',
      'GET /collections/bag',
      'GET /blogs/news/checkout',
      'GET /blog/checkout',
      'GET /pages/payment',
      'GET /cart-covers',
      'GET /about/history',
      'GET /customer-service',
      'GET /comprar/camisas',
      'GET /help/payment',
      'GET /products/order-book',
      'GET /api/products?orderby=price',
      'GET /?rest_route=/wc/store/v1/products',
      'GET /module/ps_emailsubscription/subscription',
      'GET /checkout-counters',
    ]);
  });

  test('nor is a pattern called stripe, a module in a name, or a post by its date', () => {
    expectAll('discovery', [
      'GET /collections/shirts/stripe',
      'GET /wallpaper/stripe',
      'GET /men/shirts/stripe.html',
      'GET /products/led-module-validation-kit',
      'GET /blog/python-modules-and-input-validation',
      'GET /electronics/modules/validation-board',
      'GET /products/module/form-validation',
      'GET /blog/2024/05/payment',
      'GET /blog/2024/05/14/checkout',
      'GET /2024/05/14/one-page-checkout/',
      'GET /news/2024/order',
    ]);
    // A year does not hide what is in front of it, and nothing that is sent is a post.
    expectAll('checkout', [
      'GET /checkout/2024/05/payment',
      // A year is one of a post only below a word for reading, or with its month at the top of the site.
      'GET /orders/2024/pay',
      'GET /invoice/2024/pay',
      'GET /orders/2024/05/pay',
      'GET /2024/checkouts/ab',
      'POST /blog/2024/05/payment',
      'POST /stripe/charge',
    ]);
  });

  test('an address that is broken is answered all the same', () => {
    expect(actionOf('GET', '/%E0%A4%A/checkout')).toBe('checkout');
    expect(actionOf('GET', '//cart//')).toBe('basket');
  });
});

/** Anyone can send any address, and a log has one on every line. */
describe('an address that is made to be slow', () => {
  const marks = '\u0327\u0301';
  const shapes: [string, (size: number) => string][] = [
    ['brackets, then a line break', (size) => `/?a[${']'.repeat(size)}%0ax`],
    ['encoded brackets, then a line break', (size) => `/?a%5B${'%5D'.repeat(size / 3)}%0Ax`],
    ['brackets, then a line separator', (size) => `/?a[${']'.repeat(size)}%E2%80%A8x`],
    ['marks that go on a letter', (size) => `/a${marks.repeat(size / 2)}`],
    ['the same, encoded', (size) => `/a${'%CC%A7%CC%81'.repeat(size / 12)}`],
    ['the same, in a setting', (size) => `/?wc-ajax=a${marks.repeat(size / 2)}`],
    ['marks of another script', (size) => `/a${'\u05b0\u05bc'.repeat(size / 2)}`],
    ['parts of a path', (size) => `/${'a/'.repeat(size / 2)}`],
    ['steps back', (size) => `/${'a/..;/'.repeat(size / 6)}`],
    ['backslashes', (size) => `/${'a\\'.repeat(size / 2)}`],
    ['signs of a percent', (size) => `/${'%'.repeat(size)}`],
    ['letters encoded twice', (size) => `/${'%2541/'.repeat(size / 6)}`],
    ['settings', (size) => `/?${'a=1&'.repeat(size / 4)}`],
    ['settings that name a page', (size) => `/?${'route=a&'.repeat(size / 8)}`],
    ['one setting in many pieces', (size) => `/?route=${';a'.repeat(size / 2)}`],
  ];

  // Four times the length may take four times as long, or a little more. Twice over, it would be sixteen.
  test.each(shapes)('takes longer only as it is longer: %s', (_what, shape) => {
    const least = (size: number): number => {
      const address = shape(size);
      const times = Array.from({ length: 7 }, () => {
        const began = performance.now();
        actionOf('GET', address);
        return performance.now() - began;
      });
      return Math.min(...times);
    };
    least(500);
    const [short, long] = [least(2000), least(8000)];
    // What takes no time to speak of is only noise when it is compared.
    if (long > 3) expect(long / short).toBeLessThan(9);
  });

  test('is not read at all when it has more than 8192 characters', () => {
    const matches = vi.spyOn(RegExp.prototype, 'exec');
    const forms = vi.spyOn(String.prototype, 'normalize');
    const splits = vi.spyOn(String.prototype, 'split');
    try {
      const long = `/products/${'a'.repeat(8183)}`;
      const answers = ['GET', 'POST', 'OPTIONS'].map((method) => actionOf(method, long));
      const work = [matches, forms, splits].map((spy) => spy.mock.calls.length);
      expect(work).toEqual([0, 0, 0]);
      // What it is cannot be told, so it is taken for the most that it could be. Some orders are placed by a read.
      expect(answers).toEqual(['checkout', 'checkout', 'checkout']);
    } finally {
      for (const spy of [matches, forms, splits]) spy.mockRestore();
    }
    expect(actionOf('GET', `/products/${'a'.repeat(8182)}`)).toBe('discovery');
    expect(actionOf('POST', `/products/${'a'.repeat(8182)}`)).toBe('other');
  });
});

describe('the words of other languages', () => {
  test('count with a locale in front and with their accents', () => {
    expectAll('basket', [
      'GET /de/warenkorb',
      'GET /panier',
      'GET /es-es/carrito',
      'GET /cs/ko%C5%A1%C3%ADk',
    ]);
    expectAll('checkout', ['GET /de/kasse', 'GET /fr/paiement', 'GET /it/cassa', 'GET /pl/zam%C3%B3wienie']);
    expectAll('account', ['GET /de/mein-konto', 'GET /fr/connexion', 'GET /nl/inloggen']);
  });

  /**
   * The engine's own lists, which decide where a run stops, are the longest there are. A word added
   * there and not here would be counted as reading.
   */
  test('every word the engine knows a step by is known here', () => {
    const source = readFileSync(new URL('../../adapters/harness/src/steps.ts', import.meta.url), 'utf8');
    const wordsOf = (name: string): string[] => {
      const list = new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\)`).exec(source)?.[1] ?? '';
      return [...list.matchAll(/'([^']+)'/g)].map((match) => match[1] ?? '');
    };
    for (const [name, action] of [
      ['BASKET_SEGMENTS', 'basket'],
      ['CHECKOUT_SEGMENTS', 'checkout'],
      ['PAYMENT_SEGMENTS', 'checkout'],
      ['ACCOUNT_SEGMENTS', 'account'],
    ] as const) {
      const words = wordsOf(name);
      expect(words.length, name).toBeGreaterThan(10);
      for (const word of words) {
        expect(actionOf('GET', `/${word}`), word).toBe(action);
        expect(actionOf('GET', `/en-gb/${word}/`), word).toBe(action);
      }
    }
  });
});

/**
 * A wrong "checkout" costs a question. A wrong "discovery" lets an order through. So however an
 * address is written, the way to an order is not taken for something milder.
 */
describe('a purchase is not taken for something milder', () => {
  test('when a platform asks for its checkout by a setting, wherever the shop is', () => {
    expectAll('checkout', [
      'POST /?wc-ajax=%63heckout',
      'POST /?wc%2Dajax=checkout',
      'POST /shop/?wc-ajax=complete_order',
      'POST /shop/index.php?route=checkout/confirm',
      'GET /shop/index.php?route=checkout/checkout',
      'POST /index.php?%72oute=checkout/confirm',
      'POST /index.php?route=extension/opencart/payment/cod.confirm',
      'POST /index.php?route=extension/opencart/payment/cod|confirm',
      'POST /shop/index.php?controller=order',
      'GET /shop/index.php?controller=order-opc',
      'GET /index.php?controller=order-confirmation&id_order=5',
      'GET /en/3-clothes?controller=order',
      'GET /shop/index.php?fc=module&module=ps_cashondelivery&controller=validation',
      'POST /?rest_route=/wc/store/v1/checkout',
      'POST /index.php?rest_route=/wc/store/v1/checkout',
      'POST /blog/a-post?rest_route=%2Fwc%2Fstore%2Fv1%2Fcheckout',
      'GET /index.php?main_page=checkout_shipping',
      'POST /index.php?dispatch=checkout.place_order',
      'POST /index.php?dispatch[checkout.place_order]=1',
      'POST /cart.php?target=checkout',
      'GET /index.php?option=com_virtuemart&view=cart&task=checkout',
      'POST /wp-admin/admin-ajax.php?action=woocommerce_checkout',
    ]);
  });

  test('when a setting is given twice, or is written so that a server alone can read it', () => {
    expectAll('checkout', [
      'POST /?wc-ajax=add_to_cart&wc-ajax=checkout',
      'POST /?wc-ajax=checkout&wc-ajax=add_to_cart',
      'POST /?wc-ajax[]=checkout',
      'POST /?wc-ajax=%2563heckout',
      'POST /?WC-AJAX=CheckOut',
      'POST /?+wc-ajax=checkout',
      'POST /?wc-ajax=check%00out',
      'POST /?wc-ajax=check%2541out',
      'POST /?wc-ajax=<b>x</b>',
      'POST /?rest.route=/wc/store/v1/checkout',
      'POST /?rest_route=/wc;/store/v1/checkout',
      'POST /index.php?route=checkout%2Fconfirm',
      'POST /index.php?controller=ord%2565r',
      'GET /index.php?lang=de&amp;route=checkout/checkout',
      // PHP makes one mark of a bracket that is not closed, and takes what follows it into the name.
      'POST /?rest[route=/wc/store/v1/checkout',
      'GET /?rest[route=/wc/store/v1/checkout',
      'POST /?rest%5Broute=/wc/store/v1/checkout',
      'POST /shop/tea?a=1&REST%255Broute=/wc/store/v1/checkout',
      'POST /?main[page=checkout_process',
    ]);
  });

  test('when the path is written in another way that leads to the same place', () => {
    expectAll('checkout', [
      'GET /%2563heckout',
      'GET /CheckOut/',
      'GET /checkout.',
      'GET /checkout%20',
      'GET /checkout./',
      'GET /checkout.php',
      'GET /checkout.phtml',
      'GET /checkout.html/',
      'GET /checkout%3Bv=1',
      'GET /;v=1/checkout',
      'GET /./checkout',
      'GET /products/%2e%2e/checkout',
      'GET /products/tea/../../checkout',
      'GET /checkout/../products/tea',
      'GET /checkout/..;/products/tea',
      'GET /shop%2Fcheckout',
      'GET /shop\\checkout',
      'GET /shop%5Ccheckout',
      'GET /index.php/checkout',
      'GET /shop/index.php/checkout/onepage/',
      'GET /check-out',
      'GET /checkout-2',
      'GET /checkout_shipping.php',
      'POST /checkout_process.php',
      'GET /checkout-step-2',
      'GET /secure-checkout',
      'HEAD /checkout',
    ]);
  });

  test('when a word that names something to read is in front of it, and something is sent', () => {
    expectAll('checkout', [
      'POST /c/checkout',
      'GET /c/checkout',
      'POST /pages/checkout',
      'POST /page/checkout',
      'POST /blog/checkout',
      'POST /products/tea/buy/checkout',
    ]);
  });

  test('when the basket or the account is in front of it', () => {
    expectAll('checkout', [
      'POST /checkout/cart/checkout',
      'POST /cart/order',
      'GET /cart/payment',
      'POST /basket/place-order',
      'POST /cart?checkout=Check+out',
      // The basket after it excuses nothing but the one address that is the platform's basket.
      'POST /checkout/order-pay/512/cart',
      'POST /checkout/order-pay/512/cart/?pay_for_order=true&key=wc_order_1',
      'POST /internalapi/v1/checkout/order/cart',
      'POST /paypal/express/placeOrder/x/cart',
      'GET /paypal/express/placeOrder/x/cart',
      'GET /checkout/index/index/x/cart',
      'POST /account/order-pay/512/cart',
      'POST /account/api/storefront/orders/1',
      'POST /api/storefront/checkouts/abc/orders/cart',
      'POST /order/cart',
      'GET /order/cart',
      'GET /account/checkout',
      'POST /my-account/orders/12/pay',
      'GET /my-account/pay',
      'GET /order/confirm',
      'GET /order/shipping',
      'POST /account/orders',
      'GET /shop/?pay_for_order=true&key=wc_order_1',
    ]);
  });

  test('when the platform creates the order by any request, a picture or a style by its name included', () => {
    expectAll('checkout', [
      'GET /module/ps_cashondelivery/validation',
      'GET /de/module/ps_wirepayment/validation?id_cart=3',
      'GET /module-ps_wirepayment-validation',
      'GET /a.css?fc=module&module=ps_cashondelivery&controller=validation',
      'GET /logo.png?wc-ajax=checkout',
      'GET /rest/V1/carts/mine/order',
      'GET /checkout/onepage/saveOrder/a.css',
      'GET /internalapi/v1/checkout/a.css',
      'GET /module/ps_checkout/validate',
      'POST /module/ps_checkout/validate',
      'GET /module-ps_checkout-validate',
      'GET /index.php?fc=module&module=ps_checkout&controller=validate',
      'GET /module/ps_checkout/payment?orderID=5O190127TN364715T',
      'GET /index.php?fc=module&module=ps_checkout&controller=payment',
      'POST /index.php?fc=module&module=ps_checkout&controller=validate',
    ]);
  });

  test('when a path parameter makes it look like a file', () => {
    expectAll('checkout', [
      'GET /checkout;x.css',
      'GET /checkout/placeOrder;x.css',
      'GET /checkout;a=1;b.js',
      'GET /checkout%3Bx.css',
    ]);
    expectAll('account', ['GET /account;x.css']);
    // And a file is still one with a parameter behind it.
    expectAll('other', ['GET /theme.css;jsessionid=AB12', 'GET /checkout/theme.css;v=2']);
  });

  test('when a setting names the page, or an order that waits to be paid for', () => {
    expectAll('checkout', [
      'POST /?pagename=checkout',
      'GET /index.php?pagename=checkout',
      'POST /?page_id=7&order-pay=512',
      'GET /?page_id=7&order-pay=512&pay_for_order=true',
      'GET /?page_id=7&order-received=512',
      'POST /?page_id=7&order%2Dpay=512',
    ]);
    expectAll('discovery', ['GET /?pagename=about', 'GET /?page_id=7']);
    expectAll('basket', ['GET /?pagename=cart']);
  });

  test('when a mark that a server takes out is in a word, or hides it as something else', () => {
    expectAll('checkout', [
      'POST /check%5C0out',
      'GET /internalapi/v1/check%5C0out',
      'POST /;_api/my-order',
      'POST /_ap.i/x/order-v1',
      'POST /mo.dule/x/validation',
    ]);
  });

  test('when it says that something is bought', () => {
    expectAll('checkout', ['POST /buy', 'POST /buy-now', 'POST /en/buynow', 'POST /products/tea/buy']);
    expectAll('discovery', ['GET /buy', 'GET /buy/shirts', 'GET /buying-guide']);
  });

  test('when the method is not one that is known, or is changed by a setting', () => {
    expectAll('checkout', [
      'PURCHASE /checkout',
      'OPTIONS /?rest_route=/wc/store/v1/checkout&_method=POST',
      'GET /orders?_method=POST',
    ]);
  });
});

describe('a basket and an account are not taken for something milder either', () => {
  test('a basket', () => {
    expectAll('basket', [
      'GET /shop/bag',
      'GET /cart.',
      'GET /%2563art',
      'POST /shop/index.php?route=checkout/cart.add',
      'POST /index.php?route=checkout/cart|add',
      'GET /shop/index.php?controller=cart',
      'POST /?rest_route=/wc/store/v1/cart/add-item',
      'POST /wp-json/wc/store/v1/batch',
      'POST /wp-admin/admin-ajax.php?action=woocommerce_ajax_add_to_cart',
      'GET /index.php?main_page=shopping_cart',
      'GET /?add-to-cart%5B%5D=12',
      'POST /rest/V1/guest-carts/abc123/items',
      'POST /products/cart',
      // Magento has its basket here, and OpenCart by a setting. Nothing else in front of a basket is excused.
      'POST /checkout/cart/couponPost/',
      'POST /checkout/sidebar/removeItem/',
    ]);
  });

  test('an account', () => {
    expectAll('account', [
      'GET /shop/index.php?route=account/login',
      'GET /index.php?controller=my-account',
      'GET /index.php?controller=order-detail&id_order=5',
      'GET /index.php?controller=history',
      'GET /order-history',
      'GET /%6Dy-account',
      'GET /LOGIN.PHP',
      'GET /users/sign_in',
      'POST /auth/token',
      'GET /profile',
      'GET /addresses',
      'POST /reset-password',
      'GET /pedidos',
      'GET /my-account/?add-to-cart=12',
      'POST /my-account/add-payment-method/',
    ]);
  });
});

/**
 * The table the engine's guard refuses requests by, for a journey that stops before the checkout. An
 * address added there and not known here would be reading, and let through.
 */
describe('every address of an order the engine knows', () => {
  const SHOP = 'https://shop.example';
  /** Every way to write out one step of the table. */
  const written = (step: string): string[] => {
    if (step === '$' || step === '**') return [''];
    if (step === '*') return ['abc-123', '7'];
    if (step === '@locale') return ['de', 'en-gb'];
    if (step.startsWith('=')) return [step.slice(1)];
    if (step.startsWith('~'))
      return step
        .slice(1)
        .split('|')
        .flatMap((word) => [word, `x${word}s`]);
    return step.split('|').flatMap((word) => {
      if (word === 'v') return ['v1', 'V2'];
      return word.endsWith('*') ? [word.slice(0, -1), `${word.slice(0, -1)}x`] : [word];
    });
  };
  const joined = (steps: string[]): string[] =>
    steps.reduce<string[]>(
      (paths, step) =>
        paths.flatMap((path) => written(step).map((word) => (word ? `${path}/${word}` : path))),
      [''],
    );
  /** What an entry can be known by without its body, as addresses. None for one that needs the body. */
  const addressesOf = (entry: (typeof ORDER_ENDPOINTS)[number]): string[] => {
    if (entry.body) return [];
    const paths = entry.segments
      ? entry.segments.ways.flatMap((way) =>
          joined(way).flatMap((path) => [
            path,
            ...(entry.segments?.at === 'start' ? [] : [`/shop/en${path}`, `/account${path}`]),
            // Whatever comes after it is the address's own business, unless the entry says that it ends there.
            // An order that a read creates is created by one that ends like a file too.
            ...(entry.createsOrder ? [`${path}/a.css`] : []),
            ...(way.at(-1) === '$' ? [] : [`${path}/cart`, `${path}/7/basket/`]),
          ]),
        )
      : entry.pathContains
        ? [
            `/${entry.pathContains.replaceAll(' ', '/x/')}`,
            `/${entry.pathContains.replaceAll(' ', '-x-')}/`,
            `/shop/${entry.pathContains.replaceAll(' ', '/')}/cart`,
          ]
        : ['/', '/shop/index.php', '/products/tea', '/logo.png'];
    const queries = Object.entries(entry.query ?? {}).map(([name, ways]) =>
      ways.flatMap((words) => [
        `${name}=${words.replaceAll(' ', '/')}`,
        `x=1&${name.toUpperCase()}=${words.replaceAll(' ', '%2F').replaceAll('o', '%6F')}`,
        `${name.replace('_', '[')}=${words.replaceAll(' ', '/')}`,
      ]),
    );
    if (queries.length === 0) return paths;
    // An entry with several parameters is known by all of them together.
    const together = queries.reduce((some, more) => some.flatMap((a) => more.map((b) => `${a}&${b}`)));
    return paths.flatMap((path) => together.map((query) => `${path}?${query}`));
  };

  test('can be written out from the table, but for those known by what is sent', () => {
    const without = ORDER_ENDPOINTS.filter((entry) => addressesOf(entry).length === 0);
    // The cart form with its checkout button, the classic form at any address, and a GraphQL query.
    expect(without.map((entry) => entry.platform)).toEqual([
      'Shopify',
      'WooCommerce',
      'Magento and Adobe Commerce',
    ]);
  });

  test.each(
    ORDER_ENDPOINTS.filter((entry) => !entry.body).map(
      (entry) => [entry.platform, entry.what, entry] as const,
    ),
  )('%s: %s', (_platform, _what, entry) => {
    for (const address of addressesOf(entry)) {
      expect(orderEndpoint('POST', `${SHOP}${address}`), address).not.toBeNull();
      expect(actionOf('POST', address), `POST ${address}`).toBe('checkout');
      if (entry.createsOrder) {
        for (const method of ['GET', 'HEAD', 'PUT']) {
          expect(actionOf(method, address), `${method} ${address}`).toBe('checkout');
        }
      } else {
        // Reading one of these is the way to an order, or a look at one that was placed.
        expect(['checkout', 'account'], `GET ${address}`).toContain(actionOf('GET', address));
      }
    }
  });

  test('nor is any address, put together at random, that the guard would refuse to send to', () => {
    // The same addresses every time.
    let seed = 20_261_223;
    const upTo = (most: number): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return (seed >>> 8) % most;
    };
    const one = <T>(of: readonly T[]): T => of[upTo(of.length)] as T;
    const source = (file: string): string => readFileSync(new URL(file, import.meta.url), 'utf8');
    const listed = [
      ...source('../../adapters/harness/src/order-endpoints.ts').matchAll(/^ {2}'([a-z-]+)',/gm),
    ].map((match) => match[1] ?? '');
    expect(listed.length).toBeGreaterThan(70);
    const plain = [
      ...listed,
      ...[
        'shop',
        'en',
        'index.php',
        'wp-json',
        'wc',
        'store',
        'v1',
        'rest',
        'mine',
        'items',
        'module',
        'x',
        '12',
      ],
      ...[
        'validation',
        'api',
        '3',
        'commerce',
        '_api',
        'onepage',
        'saveOrder',
        'createOrder',
        'place-order',
        '..',
      ],
      ...['paypal', 'express', 'placeOrder', 'ps_checkout', 'validate', 'internalapi', 'storefront', 'cart'],
      ...['products', 'blog', 'pages', 'collections', 'tea', 'a.css', 'account', 'login', 'contact', '.', ''],
    ];
    const names = ['wc-ajax', 'controller', 'rest_route', 'rest[route', 'rest.route', 'route', 'fc', 'x'];
    const values = [
      'checkout',
      'complete_order',
      'order',
      'validation',
      'validate',
      '/wc/store/v1/checkout',
      'add_to_cart',
      'cart',
    ];
    /** A text as something between a client and the shop could rewrite it. */
    const rewritten = (text: string): string => {
      if (text === 'account') return text;
      const at = upTo(text.length || 1);
      const letter = text[at] ?? '';
      const code = letter && /[ -~]/.test(letter) ? letter.charCodeAt(0).toString(16) : '';
      const put = (by: string): string => text.slice(0, at) + by + text.slice(at + 1);
      switch (upTo(15)) {
        case 0:
          return code ? put(`%${code}`) : text;
        case 1:
          return code ? put(`%25${code}`) : text;
        case 2:
          return text.toUpperCase();
        case 3:
          return `${text}%00`;
        case 4:
          return `${text};a=1`;
        case 5:
          return letter ? put(`${letter}-`) : text;
        case 6:
          return `${text}%20`;
        case 7:
          return `${text}.`;
        case 8:
          return letter ? put('[') : text;
        case 9:
          return letter ? put(`${letter}%5C0`) : text;
        case 10:
          return `${text}[]`;
        default:
          return text;
      }
    };
    const milder: string[] = [];
    let refused = 0;
    for (let round = 0; round < 15_000; round += 1) {
      const path = `/${Array.from({ length: 1 + upTo(5) }, () => rewritten(one(plain))).join('/')}`;
      const query = Array.from(
        { length: upTo(3) },
        () => `${rewritten(one(names))}=${rewritten(one(values))}`,
      );
      const address = query.length > 0 ? `${path}?${query.join('&')}` : path;
      // Some of them create the order by being opened, so a link to one is no better than a form.
      if (orderCreatingEndpoint(`${SHOP}${address}`) && actionOf('GET', address) !== 'checkout') {
        milder.push(`GET ${actionOf('GET', address)}: ${address}`);
      }
      if (!orderEndpoint('POST', `${SHOP}${address}`)) continue;
      refused += 1;
      const action = actionOf('POST', address);
      // What is done about an order that was placed, from the customer's own pages, is the account's.
      if (action === 'checkout' || (action === 'account' && address.includes('/account'))) continue;
      milder.push(`${action}: ${address}`);
    }
    expect(refused).toBeGreaterThan(5000);
    expect(milder.slice(0, 20)).toEqual([]);
  }, 30_000);
});
