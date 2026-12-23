import { describe, expect, test } from 'vitest';
import {
  decodedOnce,
  ORDER_ENDPOINTS,
  orderCreatingEndpoint,
  orderEndpoint,
  plainSegment,
  unreadableForm,
  unreadableType,
} from './order-endpoints.ts';

const SHOP = 'https://shop.example';
const hit = (method: string, path: string, body?: string): string | null =>
  orderEndpoint(method, `${SHOP}${path}`, body)?.platform ?? null;

describe('orderEndpoint', () => {
  test.each([
    // [platform, method, path, body]
    ['Shopify', 'POST', '/checkouts/cn/Z2NwLWV1cm9wZS13ZXN0MTowMUo/information', ''],
    ['Shopify', 'POST', '/checkout', ''],
    ['Shopify', 'POST', '/en-gb/checkouts/unstable/graphql?operationName=SubmitForCompletion', '{}'],
    ['Shopify', 'POST', '/cart', 'updates%5B%5D=1&checkout=Check+out'],
    ['Shopify', 'POST', '/wallets/checkouts.json', '{}'],
    ['WooCommerce', 'POST', '/?wc-ajax=checkout', 'billing_first_name=A'],
    ['WooCommerce', 'POST', '/wp-json/wc/store/v1/checkout', '{}'],
    ['WooCommerce', 'POST', '/?rest_route=/wc/store/v1/checkout', '{}'],
    ['WooCommerce', 'POST', '/kasse/', 'billing_email=a&woocommerce-process-checkout-nonce=abc123'],
    ['WooCommerce', 'POST', '/checkout/order-pay/123/?pay_for_order=true', ''],
    ['Magento and Adobe Commerce', 'POST', '/rest/default/V1/guest-carts/abc123/payment-information', '{}'],
    ['Magento and Adobe Commerce', 'PUT', '/rest/V1/carts/mine/order', '{}'],
    ['Magento and Adobe Commerce', 'POST', '/rest/de/V1/guest-carts/abc123/shipping-information', '{}'],
    [
      'Magento and Adobe Commerce',
      'POST',
      '/graphql',
      '{"query":"mutation { placeOrder(input: {cart_id: \\"x\\"}) { order { order_number } } }"}',
    ],
    ['Magento 1', 'POST', '/checkout/onepage/saveOrder/', ''],
    ['BigCommerce', 'POST', '/api/storefront/orders/abc-123', '{}'],
    ['BigCommerce', 'POST', '/api/storefront/checkouts/abc-123/billing-address', '{}'],
    ['BigCommerce', 'POST', '/internalapi/v1/checkout/order', '{}'],
    ['PrestaShop', 'POST', '/index.php?controller=order', 'confirm-addresses=1'],
    ['PrestaShop', 'POST', '/module/ps_wirepayment/validation', ''],
    ['PrestaShop', 'POST', '/index.php?fc=module&module=ps_cashondelivery&controller=validation', ''],
    ['Wix', 'POST', '/ecom/v1/checkouts/1234-abcd/createOrder', '{}'],
    ['Wix', 'POST', '/_api/checkout-server/v1/checkouts/1234/place', '{}'],
    ['Squarespace', 'POST', '/api/3/commerce/orders', '{}'],
  ])('%s: %s %s is refused', (platform, method, path, body) => {
    expect(hit(method, path, body)).toBe(platform);
  });

  test('every platform the table names has at least one address that is tested above', () => {
    const platforms = new Set(ORDER_ENDPOINTS.map((entry) => entry.platform));
    for (const platform of [
      'Shopify',
      'WooCommerce',
      'Magento and Adobe Commerce',
      'BigCommerce',
      'PrestaShop',
      'Wix',
      'Squarespace',
    ]) {
      expect(platforms.has(platform), platform).toBe(true);
    }
    // Every entry says where it comes from, and says so honestly when it is not from a reference.
    for (const entry of ORDER_ENDPOINTS) {
      expect(entry.source.length, entry.what).toBeGreaterThan(20);
      expect(entry.segments ?? entry.pathContains ?? entry.query ?? entry.body, entry.what).toBeDefined();
      if (!entry.confirmed) expect(entry.source, entry.what).toMatch(/not (?:in|documented)|not documented/);
    }
  });

  test.each([
    ['/kasse', 'German'],
    ['/zur-kasse/absenden', 'German'],
    ['/bestellung/aufgeben', 'German'],
    ['/commande', 'French'],
    ['/fr/paiement/valider', 'French'],
    ['/finalizar-compra', 'Spanish'],
    ['/pedido/confirmar', 'Spanish'],
    ['/cassa', 'Italian'],
    ['/afrekenen', 'Dutch'],
    ['/zam%C3%B3wienie', 'Polish, percent-encoded with an accent'],
    ['/objedn%C3%A1vka/odeslat', 'Czech, percent-encoded with an accent'],
    ['/shop/place-order', 'English words run together'],
    ['/shop/createOrder', 'English words run together'],
    ['/order', 'PrestaShop, English'],
  ])('a request that is not a read to %s is refused (%s)', (path) => {
    expect(hit('POST', path)).toBe('any shop');
    expect(hit('PUT', path)).toBe('any shop');
  });

  test.each([
    // Basket actions, which a journey that stops before checkout must still be able to make.
    ['POST', '/cart/add.js', 'id=123&quantity=1'],
    ['POST', '/cart/add', 'id=123'],
    ['POST', '/cart/change.js', 'line=1&quantity=2'],
    ['POST', '/cart/update.js', 'updates[123]=2'],
    ['POST', '/cart', 'updates%5B%5D=2&update=Update'],
    ['POST', '/?wc-ajax=add_to_cart', 'product_id=5'],
    ['POST', '/wp-json/wc/store/v1/cart/add-item', '{"id":5}'],
    ['POST', '/checkout/cart/add/uenc/aHR0cDovL3g,/product/12/', 'qty=1'],
    ['POST', '/checkout/sidebar/removeItem/', 'item_id=3'],
    ['POST', '/api/storefront/carts', '{}'],
    ['POST', '/api/storefront/carts/abc/items', '{}'],
    ['POST', '/index.php?controller=cart', 'add=1&id_product=3'],
    ['POST', '/warenkorb/hinzufuegen', 'artikel=1'],
    ['POST', '/panier/ajouter', 'produit=1'],
    // Other ordinary things a shop's pages send.
    ['POST', '/search/suggest.json', ''],
    ['POST', '/api/consent', 'accept=1'],
    ['POST', '/graphql', '{"query":"{ products(search: \\"shirt\\") { items { name } } }"}'],
    ['POST', '/newsletter/subscribe', 'x=1'],
    ['POST', '/products/blue-order-of-the-phoenix-poster', ''],
  ])('%s %s is not refused: it is not an order', (method, path, body) => {
    expect(hit(method, path, body)).toBeNull();
  });

  test('a basket word does not excuse a checkout that comes after it', () => {
    expect(hit('POST', '/cart/checkout')).not.toBeNull();
    expect(hit('POST', '/warenkorb/kasse')).not.toBeNull();
  });

  test('a basket word excuses only as written: a rewritten one does not excuse the checkout before it', () => {
    expect(hit('POST', '/checkout/cart')).toBeNull();
    expect(hit('POST', '/checkout/c-art')).not.toBeNull();
    expect(hit('POST', '/checkout/c%00art')).not.toBeNull();
  });

  test('a plain read is never refused: looking at a checkout is not sending to it', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'get']) {
      expect(hit(method, '/checkouts/cn/abc')).toBeNull();
      expect(hit(method, '/kasse')).toBeNull();
      expect(hit(method, '/?wc-ajax=checkout')).toBeNull();
    }
  });

  test('an address that cannot be read is not matched, and does not throw', () => {
    expect(orderEndpoint('POST', 'not an address')).toBeNull();
    expect(orderEndpoint('POST', `${SHOP}/%E0%A4%A/kasse`)).not.toBeNull();
  });
});

describe('orderCreatingEndpoint: an address that creates an order however it is reached', () => {
  const creates = (path: string, body?: string): string | null =>
    orderCreatingEndpoint(`${SHOP}${path}`, body)?.platform ?? null;

  test.each([
    // PrestaShop's payment modules create the order on a GET: a link, a redirect or a typed address.
    ['PrestaShop', '/module/ps_cashondelivery/validation'],
    ['PrestaShop', '/de/module/ps_wirepayment/validation?id_cart=3'],
    ['PrestaShop', '/index.php?fc=module&module=ps_checkpayment&controller=validation'],
    // PrestaShop Checkout calls its controller `validate`. It reads the order's token from a plain read too.
    ['PrestaShop', '/module/ps_checkout/validate'],
    ['PrestaShop', '/de/module/ps_checkout/validate?token=5O190127TN364715T'],
    ['PrestaShop', '/module-ps_checkout-validate'],
    ['PrestaShop', '/index.php?fc=module&module=ps_checkout&controller=validate'],
    ['PrestaShop', '/index.php?controller=%76alidate&module=ps_checkout&fc=module'],
    // And its controller `payment`, opened with the number of an approved PayPal order.
    ['PrestaShop', '/module/ps_checkout/payment?orderID=5O190127TN364715T'],
    ['PrestaShop', '/fr/module/ps_checkout/payment'],
    ['PrestaShop', '/index.php?fc=module&module=ps_checkout&controller=payment'],
    // Magento's PayPal Express, and the same on PayPal's Payflow. What follows is the action's parameters.
    ['Magento and Adobe Commerce', '/paypal/express/placeOrder'],
    ['Magento and Adobe Commerce', '/paypal/express/placeOrder/x/cart'],
    ['Magento and Adobe Commerce', '/default/paypal/express/placeorder/token/EC-123/'],
    ['Magento and Adobe Commerce', '/paypal/payflowexpress/placeOrder'],
    ['WooCommerce', '/?wc-ajax=checkout'],
    ['WooCommerce', '/?wc-ajax=complete_order'],
    ['WooCommerce', '/wp-json/wc/store/v1/checkout'],
    ['WooCommerce', '/kasse/?woocommerce-process-checkout-nonce=abc123&billing_email=a'],
    ['Magento and Adobe Commerce', '/rest/V1/carts/mine/order'],
    ['Magento and Adobe Commerce', '/rest/default/V1/guest-carts/abc123/payment-information'],
    ['Magento 1', '/checkout/onepage/saveOrder/'],
    ['BigCommerce', '/api/storefront/checkouts/abc-123/orders'],
    ['BigCommerce', '/internalapi/v1/checkout/order'],
    ['Wix', '/ecom/v1/checkouts/1234-abcd/createOrder'],
    ['Squarespace', '/api/3/commerce/orders'],
  ])('%s: reaching %s creates an order, by any method', (platform, path) => {
    expect(creates(path)).toBe(platform);
  });

  test('a body that places an order is read too, for the entries known by their body', () => {
    expect(creates('/kasse/', 'billing_email=a&woocommerce-process-checkout-nonce=abc123')).toBe(
      'WooCommerce',
    );
    expect(
      creates('/graphql', '{"query":"mutation { placeOrder(input: {}) { order { order_number } } }"}'),
    ).toBe('Magento and Adobe Commerce');
  });

  test('a JSON body is read as its server decodes it as well as raw: an escape does not hide the order', () => {
    const MAGENTO = 'Magento and Adobe Commerce';
    const graphql = (body: string): (string | null)[] => [
      creates('/graphql', body),
      orderEndpoint('POST', `${SHOP}/graphql`, body, 'application/json')?.platform ?? null,
    ];
    // "placeOrder" is "placeOrder" once decoded, in the query, a batch, or a name.
    for (const body of [
      '{"query":"mutation { pl\\u0061ceOrder(input: {cart_id: \\"x\\"}) { order { number } } }"}',
      '{"query":"mutation { \\u0073etPaymentMethodAndPlaceOrder(input: {}) { order { number } } }"}',
      '[{"query":"{ cart(cart_id: \\"x\\") { id } }"},{"query":"mutation { pl\\u0061ceOrder(input: {}) { order { number } } }"}]',
      '{"query":"mutation($i: PlaceOrderInput) { x }","extensions":{"pl\\u0061ceOrder":true}}',
      `${'['.repeat(20_000)}"mutation { pl\\u0061ceOrder }"${']'.repeat(20_000)}`,
    ]) {
      expect(graphql(body), body.slice(0, 80)).toEqual([MAGENTO, MAGENTO]);
    }
    // The raw text is still read: "placeOrderA" decodes to another name, but reads as the word.
    expect(graphql('{"query":"mutation { placeOrder\\u0041 }"}')).toEqual([MAGENTO, MAGENTO]);
    // A control: a query that only reads, escaped or not, is not refused.
    for (const body of [
      '{"query":"{ products(search: \\"pl\\u0061ce\\") { items { name } } }"}',
      '{"query":"{ products(search: \\"order\\") { items { n\\u0061me } } }","variables":{}}',
    ]) {
      expect(graphql(body), body).toEqual([null, null]);
    }
  });

  test.each([
    // Checkout pages: a journey that goes as far as the payment step must be able to open them.
    '/checkout',
    '/checkouts/cn/abc',
    '/index.php?controller=order',
    '/order',
    '/kasse',
    '/checkout/order-pay/123/?pay_for_order=true',
    '/rest/V1/guest-carts/abc123/shipping-information',
    '/checkout/onepage/saveBilling/',
    '/api/storefront/checkouts/abc-123',
    '/api/3/commerce/checkout',
    // The basket, and the rest of the shop.
    '/cart',
    '/module/ps_shoppingcart/ajax',
    '/products/validation-kit',
    '/module/ps_checkout/check',
    // The files of the same module, which a page of the shop loads.
    '/modules/ps_checkout/views/css/payment.css',
    '/modules/ps_checkout/views/js/validate.js',
    // Of another module, it is the page that shows how to pay.
    '/module/bankwire/payment',
    '/index.php?fc=module&module=bankwire&controller=payment',
    '/paypal/express/getTokenData',
    '/paypal/express/review',
    '/graphql',
  ])('%s does not create an order by being reached', (path) => {
    expect(creates(path)).toBeNull();
  });

  test('an address that cannot be read is not matched, and does not throw', () => {
    expect(orderCreatingEndpoint('not an address')).toBeNull();
  });
});

describe('an address is read as the shop server reads it', () => {
  const creates = (path: string, body?: string): string | null =>
    orderCreatingEndpoint(`${SHOP}${path}`, body)?.platform ?? null;

  test.each([
    // PHP reads the query parameter by parameter, so their order is not what routes the request.
    ['controller first', '/index.php?controller=validation&module=ps_cashondelivery&fc=module'],
    ['module first', '/index.php?module=ps_cashondelivery&controller=validation&fc=module'],
    ['fc last', '/?module=ps_checkpayment&controller=validation&fc=module'],
    // The server decodes once, so a letter written as %XX is that letter.
    ['the controller encoded', '/index.php?fc=module&module=ps_cashondelivery&controller=%76alidation'],
    ['fc encoded', '/index.php?fc=%6Dodule&module=ps_cashondelivery&controller=validation'],
    ['a parameter name encoded', '/index.php?%66c=module&module=x&%63ontroller=validation'],
    ['the path encoded', '/module/ps_cashondelivery/%76alidation'],
    ['the path encoded, with a slash after it', '/module/ps_cashondelivery/%76alidation/'],
    // Case does not route it.
    ['mixed-case values', '/index.php?fc=Module&module=ps_cashondelivery&controller=VALIDATION'],
    ['mixed-case names', '/index.php?FC=module&Module=x&Controller=validation'],
    ['a mixed-case path', '/Module/ps_cashondelivery/Validation'],
    // Other parameters do not matter.
    [
      'extra parameters',
      '/index.php?id_lang=2&fc=module&utm_source=mail&module=ps_wirepayment&id_cart=3&controller=validation',
    ],
    // PrestaShop drops a null byte from a value before it reads it.
    ['a null byte in the value', '/index.php?fc=module&module=x&controller=valid%00ation'],
    // PHP keeps the last of two values of the same name.
    ['the name given twice', '/index.php?fc=module&module=x&controller=order&controller=validation'],
  ])("PrestaShop's validation controller, %s, creates an order", (_, path) => {
    expect(creates(path)).toBe('PrestaShop');
  });

  test.each([
    ['WooCommerce', '/?wc-ajax=%63heckout'],
    ['WooCommerce', '/?WC-AJAX=Complete_Order'],
    ['WooCommerce', '/?lang=de&wc-ajax=checkout&x=1'],
    ['WooCommerce', '/?rest_route=%2Fwc%2Fstore%2Fv1%2Fcheckout'],
    ['WooCommerce', '/?rest_route=/WC/Store/checkout'],
    ['WooCommerce', '/wp-json/wc/store/v1/%63heckout'],
    ['WooCommerce', '/kasse/?billing_email=a&woocommerce%2Dprocess%2Dcheckout%2Dnonce=abc123'],
    ['Magento and Adobe Commerce', '/rest/V1/carts/mine/%6Frder'],
    ['Magento 1', '/checkout/onepage/%73aveOrder'],
    ['BigCommerce', '/api/storefront/checkouts/abc-123/%6Frders/'],
    ['Wix', '/ecom/v1/checkouts/1234/create%2Dorder'],
    ['Squarespace', '/api/3/commerce/%6Frders'],
  ])('%s: %s creates an order, decoded once and in any case', (platform, path) => {
    expect(creates(path)).toBe(platform);
  });

  test('a form body that places an order is read decoded, as its server reads it', () => {
    expect(creates('/kasse/', 'billing_email=a&woocommerce%2Dprocess%2Dcheckout%2Dnonce=abc123')).toBe(
      'WooCommerce',
    );
  });

  test.each([
    // A parameter's name is read as PHP reads it, and no wider: only values and the path are.
    ['a parameter name encoded twice', '/index.php?fc=module&module=x&%2563ontroller=validation'],
    ['a module named "validation", by parameters', '/index.php?fc=module&module=validation&controller=ajax'],
    ['the words inside another value', '/index.php?q=fc%3Dmodule%26controller%3Dvalidation'],
    ['wc-ajax for the basket', '/?wc-ajax=add_to_cart'],
    ['a Store API route for the basket', '/?rest_route=/wc/store/v1/cart'],
    // The words of a value must come in order.
    ['a Store API route with its words the other way round', '/?rest_route=/checkout/store/wc'],
  ])('%s does not create an order', (_, path) => {
    expect(creates(path)).toBeNull();
  });

  test('a request that is not a read is refused on the same reading, for a journey before checkout', () => {
    expect(hit('POST', '/index.php?id_lang=1&Controller=%4Frder')).toBe('PrestaShop');
    expect(hit('POST', '/index.php?controller=order-opc&x=1')).toBe('PrestaShop');
    expect(hit('POST', '/?WC-AJAX=%63heckout')).toBe('WooCommerce');
    expect(hit('POST', '/?rest_route=%2Fwc%2Fstore%2Fv1%2Fcheckout')).toBe('WooCommerce');
    expect(hit('POST', '/checkout/order%2Dpay/123/')).toBe('WooCommerce');
    // Decoded twice, too, and a value that merely contains the word.
    expect(hit('POST', '/index.php?controller=%254Frder')).toBe('PrestaShop');
    expect(hit('POST', '/index.php?controller=orderx')).toBe('PrestaShop');
  });

  describe("matched loosely, so that a server's rewriting can only cause a false refusal", () => {
    const FORM = 'application/x-www-form-urlencoded';
    const posted = (body: string, path = '/index.php'): string | null =>
      orderCreatingEndpoint(`${SHOP}${path}`, body, FORM)?.platform ?? null;
    const validation = (controller: string, fc = 'module'): string =>
      `fc=${fc}&module=ps_cashondelivery&controller=${controller}`;

    // Each is read by PrestaShop as the validation controller: the Dispatcher removes "-" and
    // splits "x?y=z", and Tools::getValue strips "\0". Each is refused as a query and as fields.
    test.each([
      ['a hyphen in the controller', 'valid-ation', 'module'],
      ['a literal \\0 in the controller', 'valid%5C0ation', 'module'],
      ['a literal \\0 in fc', 'validation', 'mod%5C0ule'],
      ['a query inside the controller', 'validation%3Fa%3Db', 'module'],
      ['the controller encoded twice', '%2576alidation', 'module'],
      ['fc encoded twice', 'validation', '%256Dodule'],
      ['the controller in capitals with a space', '%20VALIDATION', 'Module'],
    ])('%s is the validation controller', (_, controller, fc) => {
      expect(creates(`/index.php?${validation(controller, fc)}`)).toBe('PrestaShop');
      expect(posted(validation(controller, fc))).toBe('PrestaShop');
    });

    test('each reading counts: as given, with every %XX deleted, and decoded twice', () => {
      // "vali%dation" as given: deleting "%da", or decoding it, breaks the word.
      expect(creates('/index.php?fc=module&controller=vali%25dation')).toBe('PrestaShop');
      // sanitize_text_field deletes "%41" from "check%41out".
      expect(creates('/?wc-ajax=check%2541out')).toBe('WooCommerce');
      // "check%6Fout" is "checkfout" as given and "checkoout" decoded: only deleting "%6F" gives the word.
      expect(creates('/?wc-ajax=check%256Fout')).toBe('WooCommerce');
      expect(creates('/wp-json/wc/store/v1/check%256Fout')).toBe('WooCommerce');
      expect(creates('/index.php?fc=module&controller=%2576alidation')).toBe('PrestaShop');
      expect(creates('/?wc-ajax=%20checkout')).toBe('WooCommerce');
    });

    // WordPress's `_sanitize_text_fields`, which WooCommerce applies twice to `wc-ajax`, deletes
    // `%XX` until none is left and strips tags, letters and all. So a value that holds `<`, `>` or `%`
    // once decoded cannot be judged by its letters: under every parameter the table names, it is refused.
    test.each([
      'check%25%256F6Fout',
      'check%3Cb%3Eout',
      'check%3Cscript%3Ex%3C%2Fscript%3Eout',
      'complete%3Ci%3E_order',
    ])(
      'wc-ajax=%s, which a sanitiser makes an order action, is refused as a query and as a field',
      (value) => {
        expect(creates(`/?wc-ajax=${value}`)).toBe('WooCommerce');
        expect(hit('POST', `/?wc-ajax=${value}`)).toBe('WooCommerce');
        expect(posted(`wc-ajax=${value}`, '/')).toBe('WooCommerce');
        expect(orderEndpoint('POST', `${SHOP}/`, `wc-ajax=${value}`, FORM)?.platform).toBe('WooCommerce');
      },
    );

    test('with `_wpnonce` for the nonce field, so that no body rule knows the form, it is still refused', () => {
      const address = `${SHOP}/?wc-ajax=check%3Cb%3Eout&_wpnonce=abc123`;
      const body = 'billing_first_name=A&billing_email=a%40b.c&payment_method=cod';
      expect(orderEndpoint('POST', address, body, FORM)?.platform).toBe('WooCommerce');
      expect(orderCreatingEndpoint(address, body, FORM)?.platform).toBe('WooCommerce');
    });

    test('markup or a percent sign under any parameter the table names is refused, and elsewhere it is not', () => {
      expect(creates('/?rest_route=/wc/store/v1/check%3Cb%3Eout')).toBe('WooCommerce');
      expect(creates('/index.php?fc=module&controller=valid%3Cb%3Eation')).toBe('PrestaShop');
      expect(creates('/index.php?fc=mod%253Eule&controller=validation')).toBe('PrestaShop');
      expect(hit('POST', '/index.php?controller=%3C')).toBe('PrestaShop');
      expect(hit('POST', '/index.php?controller=%3E')).toBe('PrestaShop');
      expect(hit('POST', '/index.php?controller=50%25')).toBe('PrestaShop');
      // They count once decoded: an encoded underscore is an underscore, and judged by its letters.
      expect(hit('POST', '/?wc-ajax=add%5Fto%5Fcart')).toBeNull();
      expect(hit('POST', '/?wc-ajax=%253C')).toBe('WooCommerce');
      // A percent sign that starts a code counts as itself: decoded once more, `%41` would be a letter.
      expect(hit('POST', '/?wc-ajax=%2541')).toBe('WooCommerce');
      // A parameter the table does not name is not read for them, and nor is an ordinary action.
      expect(hit('POST', '/?wc-ajax=add_to_cart&note=50%25%3Cb%3E')).toBeNull();
      expect(hit('POST', '/?wc-ajax=update_order_review')).toBeNull();
      expect(hit('POST', '/?wc-ajax=add_to_cart')).toBeNull();
      expect(hit('POST', '/?wc-ajax=get_refreshed_fragments')).toBeNull();
    });

    test.each([
      '/module/ps_cashondelivery/valida-tion',
      '/module/ps_cashondelivery/validation%3F',
      '/module/ps_cashondelivery/validation%3Fx=1',
      '/module/ps_cashondelivery/validation%0A',
      '/module/x/module-ps_cashondelivery-validation',
      '/module/ps_cashondelivery/%2576alidation',
      '/de/MODULE/ps_wirepayment/Validation/',
    ])("PrestaShop's validation path %s is refused, on every journey", (path) => {
      expect(creates(path)).toBe('PrestaShop');
    });

    // PrestaShop takes the controller from the form, from the query and from its routes, and checks
    // them unevenly. A form's `controller=?` fails its check, so the routes are used: the
    // `module/{module}` route sets fc=module, and the controller falls back to the query's.
    test('a controller whose reading holds "validation" is refused wherever it is given, whatever fc or the path says', () => {
      expect(posted('controller=%3F', '/module/ps_cashondelivery?controller=validation')).toBe('PrestaShop');
      expect(
        orderEndpoint(
          'POST',
          `${SHOP}/module/ps_cashondelivery?controller=validation`,
          'controller=%3F',
          FORM,
        )?.platform,
      ).toBe('PrestaShop');
      // The friendly form, as a query value and as a form's field.
      expect(creates('/module/any?controller=module-ps_cashondelivery-validation')).toBe('PrestaShop');
      expect(posted('controller=module-ps_cashondelivery-validation', '/module/any')).toBe('PrestaShop');
      // With no fc, or another one.
      expect(creates('/index.php?controller=validation')).toBe('PrestaShop');
      expect(creates('/index.php?fc=cms&controller=valid-ation')).toBe('PrestaShop');
      expect(posted('controller=%2576alidation', '/')).toBe('PrestaShop');
      // A controller that is not the validation one is left alone, on a journey that goes on.
      expect(creates('/index.php?controller=product&id_product=3')).toBeNull();
    });

    test('before checkout, the order controller and its rewritings are refused', () => {
      expect(hit('POST', '/index.php?controller=or-der')).toBe('PrestaShop');
      expect(orderEndpoint('POST', `${SHOP}/index.php`, 'controller=or-der', FORM)?.platform).toBe(
        'PrestaShop',
      );
    });

    // Other platforms' paths, compared segment by segment: a deleted character does not hide one.
    test.each([
      ['Magento and Adobe Commerce', '/rest/V1/carts/mine/payment-infor-mation'],
      ['Magento and Adobe Commerce', '/rest/default/V1/guest-carts/abc/or-der'],
      ['WooCommerce', '/wp-json/wc/store/v1/check%00out'],
      ['Magento 1', '/checkout/one-page/save_Order'],
      ['BigCommerce', '/api/store-front/checkouts/abc/or-ders'],
      ['Wix', '/ecom/v1/check-outs/1234/create_order'],
      ['Squarespace', '/api/3/commerce/or-ders'],
      // "%2F" counts either way: split before decoding, and after.
      ['WooCommerce', '/wp-json/wc/store/v1/check%2Fout'],
      ['WooCommerce', '/wp-json%2Fwc%2Fstore%2Fv1%2Fcheckout'],
    ])('%s: %s creates an order', (platform, path) => {
      expect(creates(path)).toBe(platform);
    });

    test('a deleted character does not hide a path before checkout either', () => {
      expect(hit('POST', '/order-p%0Aay/1')).toBe('WooCommerce');
      expect(hit('POST', '/rest/V1/carts/mine/shipping-infor-mation')).toBe('Magento and Adobe Commerce');
      expect(hit('POST', '/check-out')).toBe('Shopify');
      expect(hit('POST', '/zur_kasse')).toBe('any shop');
      expect(hit('POST', '/shop/place_Order')).toBe('any shop');
    });

    // A product's or a post's slug may contain the words: a path segment must be the word.
    test.each([
      '/products/border-collie-print',
      '/products/recorder-case',
      '/blogs/news/checkout-our-new-range',
      '/collections/display-stands',
      '/checkout-faq',
      '/blog/validation-for-every-module',
      '/products/validation-kit',
    ])('an ordinary page %s is not refused, on any journey', (path) => {
      expect(hit('POST', path)).toBeNull();
      expect(creates(path)).toBeNull();
    });

    test.each([
      '/index.php?controller=cart',
      '/index.php?controller=product&id_product=3',
      '/?wc-ajax=update_order_review',
      '/?wc-ajax=add_to_cart',
      '/cart/add.js',
    ])('%s is not refused, on any journey', (path) => {
      expect(hit('POST', path)).toBeNull();
      expect(creates(path)).toBeNull();
    });

    // What the loose match costs: an address that merely contains such a word is refused too.
    test.each([
      ['a longer controller name', '/index.php?fc=module&module=x&controller=prevalidation'],
      ['a controller named emailvalidation', '/index.php?fc=module&module=x&controller=emailvalidation'],
      ['a controller name that only starts the same', '/index.php?fc=module&module=x&controller=validations'],
      ['fc that only contains "module"', '/index.php?fc=modules&module=x&controller=validation'],
      ['a path that only starts the same', '/module/ps_cashondelivery/validation-help'],
      ['a module named "validation"', '/module/validation/ajax'],
      ['a page about validation in a module', '/blog/a-module-for-address-validation'],
      ['wc-ajax that only contains "checkout"', '/?wc-ajax=update_order_review_checkout'],
    ])('a false refusal it accepts: %s', (_, path) => {
      expect(creates(path)).not.toBeNull();
    });

    test("Wix's /_api/ entry keeps `_api` exactly: a shop's own /api/ is not Wix's", () => {
      // A shop's own API, whose names merely hold "order" or "checkout", goes through.
      for (const path of ['/api/border-styles', '/api/v1/reorder', '/api/v2/recorder', '/api/checkout-faq']) {
        expect(hit('POST', path), path).toBeNull();
      }
      // Wix's own calls are still refused: `_api` decoded once or twice, lower-cased, with every
      // character deleted that is not a letter, a digit or `_`, and also cut at its first `;`.
      for (const first of [
        '_api',
        '_api%00',
        '_api;x',
        '_api.',
        '_api%20',
        '_API',
        '%5Fapi',
        '%5fAPI',
        '%255Fapi',
        '_a-pi',
        '_api%3Bjsessionid=1',
        // Whole as well as cut: cut at the `;`, this is `_a`.
        '_a;pi',
      ]) {
        expect(hit('POST', `/${first}/checkout-server/v1/x`), first).toBe('Wix');
      }
      for (const path of [
        '/_api/checkout-server/v1/checkouts/1234/place',
        '/_api/ecom-orders/v1/orders',
        '/%5fAPI/order-service/x',
        // A `/` encoded once or twice still splits the path.
        '/_api%2Fcheckout-server%2Fx',
        '/%255Fapi%252Fcheckout-server%252Fx',
        // The rest of the entry is read loosely, in every reading: "%6F" deleted gives "checkout".
        '/_api/check%256Fout-server/x',
        '/%5Fapi/check%256Fout-server/x',
        '/%255Fapi/check%256Fout-server/x',
      ]) {
        expect(hit('POST', path), path).toBe('Wix');
      }
      // The underscore tells Wix's `/_api/` from a shop's own: it is never deleted, and a letter or a
      // digit is never deleted either.
      for (const first of ['api', 'xapi', '_apis', '_api2', 'a_pi']) {
        expect(hit('POST', `/${first}/checkout-server/v1/x`), first).toBeNull();
      }
      expect(hit('POST', '/_api/consent')).toBeNull();
      expect(hit('POST', '/api/consent')).toBeNull();
    });

    test('before checkout, a controller whose name contains "order" is refused too', () => {
      expect(hit('POST', '/index.php?controller=order-detail')).toBe('PrestaShop');
      expect(hit('POST', '/index.php?controller=order-confirmation')).toBe('PrestaShop');
    });
  });

  test.each([
    // PHP rewrites a name before the shop sees it: leading spaces go, "." and " " become "_", a
    // first "[" with no "]" becomes "_", and `name[...]` is the array `name`.
    ['WooCommerce', 'a dot for the underscore', '/?rest.route=/wc/store/v1/checkout'],
    ['WooCommerce', 'a space for the underscore', '/?rest+route=/wc/store/v1/checkout'],
    ['WooCommerce', 'an encoded space for the underscore', '/?rest%20route=/wc/store/v1/checkout'],
    ['WooCommerce', 'an open bracket for the underscore', '/?rest[route=/wc/store/v1/checkout'],
    ['PrestaShop', 'a space before controller', '/index.php?%20controller=validation'],
    ['PrestaShop', 'two spaces before controller', '/index.php?++controller=validation'],
    ['PrestaShop', 'the controller as an array', '/index.php?fc=module&module=x&controller[]=validation'],
    ['PrestaShop', 'the controller as an array with a key', '/index.php?fc=module&controller[a]=validation'],
    // PHP ends a name at a null byte.
    ['PrestaShop', 'a null byte after controller', '/index.php?controller%00x=validation'],
  ])("%s: a parameter's name is read as PHP reads it, %s", (platform, _, path) => {
    expect(creates(path)).toBe(platform);
  });

  test.each([
    ['another letter for the underscore', '/?restXroute=/wc/store/v1/checkout'],
    ['a hyphen for the underscore', '/?rest-route=/wc/store/v1/checkout'],
    ['a closed bracket in the middle', '/?rest[x]route=/wc/store/v1/checkout'],
    ['a space inside controller', '/index.php?con%20troller=validation'],
  ])('a name PHP does not read as the rule’s is not matched: %s', (_, path) => {
    expect(creates(path)).toBeNull();
  });

  describe("a form's fields are read as parameters too, but only in the shapes a browser sends", () => {
    const FORM = 'application/x-www-form-urlencoded';
    const BOUNDARY = '----WebKitFormBoundaryAbC123';
    const MULTIPART = `multipart/form-data; boundary=${BOUNDARY}`;
    /** A multipart body as Chromium writes one. A part is [name, value] or [name, value, file name]. */
    const multipart = (...parts: [name: string, value: string, file?: string][]): string =>
      `${parts
        .map(
          ([name, value, file]) =>
            `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"${file === undefined ? '' : `; filename="${file}"\r\nContent-Type: text/plain`}\r\n\r\n${value}\r\n`,
        )
        .join('')}--${BOUNDARY}--\r\n`;
    const VALIDATION: [string, string][] = [
      ['fc', 'module'],
      ['module', 'ps_cashondelivery'],
      ['controller', 'validation'],
    ];
    const posted = (body: string | null, type: string | null, path = '/index.php'): string | null =>
      orderCreatingEndpoint(`${SHOP}${path}`, body, type)?.platform ?? null;

    // PrestaShop reads a POST before the query, and with friendly addresses nearly every address on
    // the site reaches its index.php: the fields count wherever they are sent.
    test.each(['/index.php', '/index.php/x', '/fr/commande', '/'])(
      'the validation controller asked for in the fields of a form sent to %s creates an order',
      (path) => {
        expect(posted('fc=module&module=ps_cashondelivery&controller=validation', FORM, path)).toBe(
          'PrestaShop',
        );
        expect(posted(multipart(...VALIDATION), MULTIPART, path)).toBe('PrestaShop');
      },
    );

    test('a urlencoded form is decoded once, and its names are read as PHP reads them', () => {
      expect(posted('controller=%76alidation&FC=Module', `${FORM};charset=UTF-8`)).toBe('PrestaShop');
      expect(posted('controller[]=validation&+fc=module', FORM)).toBe('PrestaShop');
      // Decoded twice as well: the match is wider than any server's reading.
      expect(posted('fc=module&controller=%2576alidation', FORM)).toBe('PrestaShop');
      // Half in the address and half in the form.
      expect(posted('controller=validation', FORM, '/index.php?fc=module')).toBe('PrestaShop');
      expect(posted(multipart(['rest.route', '/wc/store/v1/checkout']), MULTIPART, '/')).toBe('WooCommerce');
    });

    test("a multipart form's names are not percent-decoded, as PHP does not decode them; its values are matched loosely", () => {
      expect(posted(multipart(['fc', 'module'], ['%63ontroller', 'validation']), MULTIPART)).toBeNull();
      // A value is matched in every reading, decoded among them, though PHP does not decode it.
      expect(posted(multipart(['fc', 'module'], ['controller', '%76alidation']), MULTIPART)).toBe(
        'PrestaShop',
      );
      expect(posted(multipart(['fc', 'module'], ['controller', 'valid-ation']), MULTIPART)).toBe(
        'PrestaShop',
      );
    });

    test('fields that ask for nothing of the kind go through, and so does a body that is not a form', () => {
      expect(posted('controller=cart&add=1&id_product=3', FORM)).toBeNull();
      expect(
        posted(multipart(['controller', 'cart'], ['add', '1'], ['bild', 'xyz', 'a.png']), MULTIPART),
      ).toBeNull();
      // A file is not a field: PHP gives it to the shop as an upload.
      expect(
        posted(multipart(['fc', 'module'], ['controller', 'validation', 'a.txt']), MULTIPART),
      ).toBeNull();
      // PHP reads no fields from JSON or plain text, whatever they hold.
      expect(posted('fc=module&controller=validation', 'application/json')).toBeNull();
      expect(posted('fc=module&controller=validation', 'text/plain;charset=UTF-8')).toBeNull();
      expect(posted('{"fc":"module","controller":"validation"}', 'application/json')).toBeNull();
    });

    test('a journey before checkout reads the fields the same way', () => {
      expect(orderEndpoint('POST', `${SHOP}/index.php`, 'id_lang=1&controller=order', FORM)?.platform).toBe(
        'PrestaShop',
      );
      expect(
        orderEndpoint('POST', `${SHOP}/index.php`, multipart(['controller', 'order']), MULTIPART)?.platform,
      ).toBe('PrestaShop');
      expect(orderEndpoint('POST', `${SHOP}/index.php`, 'controller=cart', FORM)).toBeNull();
    });

    const part = (head: string, value = 'validation'): string =>
      `--${BOUNDARY}\r\n${head}\r\n\r\n${value}\r\n--${BOUNDARY}--\r\n`;

    test.each([
      ['a form with no body to read', null, FORM],
      ['a form with no body to read, with a charset', null, `${FORM}; charset=UTF-8`],
      ['a multipart form with no body to read', null, MULTIPART],
      ['an unquoted name', part('Content-Disposition: form-data; name=controller'), MULTIPART],
      ['a single-quoted name', part("Content-Disposition: form-data; name='controller'"), MULTIPART],
      ['a null byte in a name', part('Content-Disposition: form-data; name="contr\0oller"'), MULTIPART],
      ['a null byte in a urlencoded name', 'fc=module&contr%00oller=validation', FORM],
      [
        'a second header that is not a file type',
        part('Content-Disposition: form-data; name="controller"\r\nX-Other: 1'),
        MULTIPART,
      ],
      [
        'a header in another order',
        part('Content-Disposition: form-data; filename="a"; name="controller"'),
        MULTIPART,
      ],
      ['no boundary in the type', multipart(...VALIDATION), 'multipart/form-data'],
      ['an empty boundary', multipart(...VALIDATION), 'multipart/form-data; boundary='],
      ['a boundary that is not the body’s', multipart(...VALIDATION), 'multipart/form-data; boundary=other'],
      [
        'a boundary with a character a boundary cannot hold',
        multipart(...VALIDATION).replaceAll(BOUNDARY, 'a<b'),
        'multipart/form-data; boundary=a<b',
      ],
      ['no closing boundary', multipart(...VALIDATION).replace(`--${BOUNDARY}--\r\n`, ''), MULTIPART],
      [
        'a closing boundary before the end',
        `${multipart(['fc', 'module'])}--${BOUNDARY}\r\nContent-Disposition: form-data; name="controller"\r\n\r\nvalidation\r\n--${BOUNDARY}--\r\n`,
        MULTIPART,
      ],
      [
        'a part with no blank line after its header',
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="controller"\r\n--${BOUNDARY}--\r\n`,
        MULTIPART,
      ],
    ])('a form that cannot be read exactly is unreadable: %s', (_, body, type) => {
      expect(unreadableForm(body, type)).toBe(true);
    });

    test.each([
      ['a urlencoded form', 'controller=cart&add=1', FORM],
      ['an empty urlencoded body', '', FORM],
      ['a browser-shaped multipart form', multipart(['controller', 'cart'], ['add', '1']), MULTIPART],
      [
        'a browser-shaped multipart form with a file',
        multipart(['add', '1'], ['bild', 'xyz', 'a.png']),
        MULTIPART,
      ],
      ['an empty multipart form', `--${BOUNDARY}--\r\n`, MULTIPART],
      ['a quoted boundary', multipart(['add', '1']), `multipart/form-data; boundary="${BOUNDARY}"`],
      ['JSON', '{"fc":"module"}', 'application/json'],
      ['JSON with no body to read', null, 'application/json'],
      ['plain text', 'hello', 'text/plain'],
      ['no type and no body', null, null],
    ])('%s is not an unreadable form', (_, body, type) => {
      expect(unreadableForm(body, type)).toBe(false);
    });

    describe('a body is read by its type, taken as PHP takes it', () => {
      const FIELDS = 'fc=module&module=ps_cashondelivery&controller=validation';

      // PHP lower-cases the type and cuts it at the first ";", "," or space.
      test.each([
        'APPLICATION/X-WWW-FORM-URLENCODED',
        'application/x-www-form-urlencoded ',
        ' application/x-www-form-urlencoded',
        'application/x-www-form-urlencoded ;charset=UTF-8',
        'application/x-www-form-urlencoded;   charset = utf-8',
        'Application/X-Www-Form-Urlencoded\t; charset=utf-8',
      ])('the type %j is a urlencoded form, read as one and refused when it cannot be', (type) => {
        expect(posted(FIELDS, type)).toBe('PrestaShop');
        expect(unreadableForm(null, type)).toBe(true);
        expect(unreadableForm('fc=module&contr%00oller=validation', type)).toBe(true);
      });

      // Two Content-Type headers reach the harness as one, joined by ", ".
      test.each([
        ['a trailing comma', 'application/x-www-form-urlencoded,'],
        ['two types, as two headers arrive', 'application/json, application/x-www-form-urlencoded'],
        ['a comma in a multipart type', `${MULTIPART}, x`],
      ])('a type with a comma is refused, whatever the body holds: %s', (_, type) => {
        expect(unreadableForm(FIELDS, type)).toBe(true);
        expect(unreadableForm('{}', type)).toBe(true);
        expect(unreadableForm(multipart(...VALIDATION), type)).toBe(true);
        // Even with no body to see: the type itself cannot be read.
        expect(unreadableType(type)).toBe(true);
      });

      test.each([FORM, MULTIPART, 'multipart/form-data', 'application/json', 'text/plain', null])(
        'the type %j can be read, whatever body comes with it',
        (type) => {
          expect(unreadableType(type)).toBe(false);
        },
      );

      test.each([
        'application/json',
        'APPLICATION/JSON; charset=utf-8',
        'application/vnd.api+json',
        'application/ld+json',
        'application/reports+json',
        'text/plain',
        'text/plain;charset=UTF-8',
        'application/octet-stream',
        'application/graphql',
        'application/csp-report',
      ])('a body of the type %j is not read as a form: PHP fills no fields from it', (type) => {
        expect(posted(FIELDS, type)).toBeNull();
        expect(unreadableForm(null, type)).toBe(false);
        expect(unreadableForm('fc=module&contr%00oller=validation', type)).toBe(false);
      });

      test.each([
        ['no type', null],
        ['a type not given', undefined],
        ['XML', 'text/xml'],
        ['a type like JSON that is not JSON', 'application/x-json'],
        ['a type like plain text that is not plain text', 'text/plainer'],
        ['a multipart type that is not a form', 'multipart/mixed; boundary=x'],
        ['a type like a form that is not a form', 'application/x-www-form-urlencoded-x'],
      ])('any other body is read as a urlencoded form, and its fields matched: %s', (_, type) => {
        expect(orderCreatingEndpoint(`${SHOP}/index.php`, FIELDS, type)?.platform).toBe('PrestaShop');
        expect(orderEndpoint('POST', `${SHOP}/index.php`, 'controller=order', type)?.platform).toBe(
          'PrestaShop',
        );
        // PHP fills no fields from such a body, so one the harness was not given is not refused, and
        // a name with a null byte in it is matched as PHP would read it, ending there.
        expect(unreadableForm(null, type ?? null)).toBe(false);
        expect(unreadableForm('fc%00x=module', type ?? null)).toBe(false);
        expect(
          orderCreatingEndpoint(`${SHOP}/index.php`, `fc%00x=module&controller=validation`, type),
        ).not.toBeNull();
      });

      test.each([
        ['upper case', `MULTIPART/FORM-DATA; BOUNDARY=${BOUNDARY}`],
        ['no space after the semicolon', `multipart/form-data;boundary=${BOUNDARY}`],
        ['a space before the semicolon', `multipart/form-data ; boundary=${BOUNDARY}`],
        ['a quoted boundary', `multipart/form-data; boundary="${BOUNDARY}"`],
      ])('a multipart type that names one boundary cleanly is read: %s', (_, type) => {
        expect(posted(multipart(...VALIDATION), type)).toBe('PrestaShop');
      });

      // Each body is written with every boundary a reader might take from the type. PHP takes the
      // first "boundary" it finds in the type, looking for it in lower case before any other case.
      test.each([
        ['a boundary named twice', `${MULTIPART}; boundary=${BOUNDARY}`, [BOUNDARY]],
        [
          'another boundary first',
          `multipart/form-data; boundary=other; boundary=${BOUNDARY}`,
          ['other', BOUNDARY],
        ],
        [
          'the word inside another parameter',
          `multipart/form-data; xboundary=other; boundary=${BOUNDARY}`,
          ['other', BOUNDARY],
        ],
        [
          'the word inside the boundary, found by PHP before the name',
          `multipart/form-data; BOUNDARY=a-boundary=${BOUNDARY}`,
          [`a-boundary=${BOUNDARY}`, BOUNDARY],
        ],
        [
          'another parameter before it',
          `multipart/form-data; charset=utf-8; boundary=${BOUNDARY}`,
          [BOUNDARY],
        ],
        ['another parameter after it', `${MULTIPART}; charset=utf-8`, [BOUNDARY]],
        [
          'spaces round the equals sign',
          `multipart/form-data; boundary = ${BOUNDARY}`,
          [BOUNDARY, ` ${BOUNDARY}`],
        ],
        ['a space after a bare boundary', `${MULTIPART} ;charset=utf-8`, [BOUNDARY]],
        ['no semicolon', `multipart/form-data boundary=${BOUNDARY}`, [BOUNDARY]],
        ['an unclosed quote', `multipart/form-data; boundary="${BOUNDARY}`, [BOUNDARY, `"${BOUNDARY}`]],
        ['text after the closing quote', `multipart/form-data; boundary="${BOUNDARY}"x`, [BOUNDARY]],
      ])('a multipart type that does not name one boundary cleanly is refused: %s', (_, type, marks) => {
        for (const mark of marks) {
          expect(unreadableForm(multipart(...VALIDATION).replaceAll(BOUNDARY, mark), type), mark).toBe(true);
        }
      });

      const field = (name: string, value: string): string =>
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
      const CLOSE = `--${BOUNDARY}--\r\n`;

      // PHP ends a value wherever "\n--boundary" begins, with or without a CR before it, and takes
      // the line as a boundary whatever follows on it.
      test.each([
        [
          '"\\n--boundary" with no CR before it in a value',
          `${field('note', `x\n--${BOUNDARY}\r\nContent-Disposition: form-data; name="fc"\r\n\r\nmodule`)}${field('controller', 'validation')}${CLOSE}`,
        ],
        [
          'the boundary with more after it in a value',
          `${field('note', `x\r\n--${BOUNDARY}x\r\nContent-Disposition: form-data; name="fc"\r\n\r\nmodule`)}${field('controller', 'validation')}${CLOSE}`,
        ],
        [
          'the boundary with a space after it',
          `${field('note', `x\r\n--${BOUNDARY} \r\nContent-Disposition: form-data; name="fc"\r\n\r\nmodule`)}${field('controller', 'validation')}${CLOSE}`,
        ],
        ['more after the closing boundary', `${field('controller', 'validation')}--${BOUNDARY}--x`],
        [
          'a closing boundary with no CR before it',
          `${field('controller', 'validation').slice(0, -2)}\n${CLOSE}`,
        ],
        [
          'a bare LF ending a header line',
          part('Content-Disposition: form-data; name="controller"\nX-Other: 1'),
        ],
        ['a bare LF inside a header line', part('Content-Disposition: form-data; name="contr\noller"')],
        ['a bare CR inside a header line', part('Content-Disposition: form-data; name="contr\roller"')],
        [
          'a header that PHP ends at a bare LF',
          `--${BOUNDARY}\r\nContent-Disposition: form-data; name="x"\n\ncontroller\r\n\r\nvalidation\r\n${CLOSE}`,
        ],
      ])('a multipart body that PHP would split another way is refused: %s', (_, body) => {
        expect(unreadableForm(body, MULTIPART)).toBe(true);
      });

      test('a browser-shaped multipart form is read, CR LF in its values and all', () => {
        const body = `${field('note', `a\r\nb\r\n--${BOUNDARY.slice(0, -1)}`)}${field('controller', 'cart')}${CLOSE}`;
        expect(unreadableForm(body, MULTIPART)).toBe(false);
        expect(posted(body, MULTIPART)).toBeNull();
        expect(
          posted(`${field('fc', 'module')}${field('controller', 'validation')}${CLOSE}`, MULTIPART),
        ).toBe('PrestaShop');
      });
    });
  });

  test('every address rule in the table is written in words a skeleton can equal or contain', () => {
    const word = /^[a-z]+$/;
    for (const entry of ORDER_ENDPOINTS) {
      for (const [name, lists] of Object.entries(entry.query ?? {})) {
        expect(name, entry.what).toBe(name.toLowerCase());
        for (const list of lists)
          for (const w of list.split(' ')) expect(w, `${entry.what}: ${name}`).toMatch(word);
      }
      for (const w of entry.pathContains?.split(' ') ?? []) expect(w, entry.what).toMatch(word);
      for (const way of entry.segments?.ways ?? []) {
        for (const step of way) {
          if (['*', '**', '$', '@locale'].includes(step)) continue;
          // An exact step is compared with the segment decoded once and lower-cased, not its skeleton.
          if (step.startsWith('=')) {
            expect(step.slice(1), entry.what).toBe(step.slice(1).toLowerCase());
            expect(step.slice(1), entry.what).not.toMatch(/[%/|*~]/);
            continue;
          }
          for (const w of step.replace(/^~/, '').split('|')) {
            expect(w.replace(/\*$/, ''), entry.what).toMatch(word);
          }
        }
      }
    }
  });
});

describe('one decision takes time in proportion to the length of the path', () => {
  // The table is asked about the action of every POST form on every step, an action's length has no
  // limit, and a decision cannot be interrupted. A `**` step that rescanned the rest of the path for
  // every segment took 34 seconds at 10,000 segments.
  const SEGMENTS = 10_000;
  /**
   * The budget for one decision on 10,000 segments. It takes a few milliseconds, and a regression to
   * rescanning takes tens of seconds, so the limit sits far from both: a slow machine is no failure.
   */
  const BUDGET_MS = 1000;
  /** The best of three, so that a busy machine does not fail a decision that is quick. */
  const fastest = (decide: () => unknown): number => {
    const times: number[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      const began = performance.now();
      decide();
      times.push(performance.now() - began);
    }
    return Math.min(...times);
  };

  // Each reading differs for the last two: as given, with `%XX` deleted, and decoded twice.
  test.each(['api', '_api', '%5Fapi', '%255Fapi'])(
    `${SEGMENTS.toLocaleString('en-GB')} %s segments, in every reading, under ${BUDGET_MS} ms`,
    (segment) => {
      const many = `${`${segment}/`.repeat(SEGMENTS)}`;
      const none = `${SHOP}/${many}x`;
      // Wix's way, whose `**` must reach the last segment to match.
      const last = `${SHOP}/${many}checkout`;
      expect(orderEndpoint('POST', none)).toBeNull();
      expect(orderEndpoint('POST', last)?.platform).toBe(segment === 'api' ? 'any shop' : 'Wix');
      expect(fastest(() => orderEndpoint('POST', none))).toBeLessThan(BUDGET_MS);
      expect(fastest(() => orderEndpoint('POST', last))).toBeLessThan(BUDGET_MS);
      expect(fastest(() => orderCreatingEndpoint(none))).toBeLessThan(BUDGET_MS);
    },
  );

  test('`**` still takes any number of segments: none, one, two or 10,000', () => {
    expect(hit('POST', '/_api/checkout')).toBe('Wix');
    expect(hit('POST', '/_api/ecom/order-summary')).toBe('Wix');
    expect(hit('POST', '/_api/ecom/v1/order-summary')).toBe('Wix');
    // Not Wix's, and no other entry's: only Wix's way takes it.
    expect(hit('POST', '/api/ecom/v1/order-summary')).toBeNull();
    const between = 'v1/'.repeat(SEGMENTS);
    expect(hit('POST', `/_api/${between}checkout`)).toBe('Wix');
    expect(hit('POST', `/_api/${between}x`)).toBeNull();
    expect(fastest(() => orderEndpoint('POST', `${SHOP}/_api/${between}checkout`))).toBeLessThan(BUDGET_MS);
    expect(fastest(() => orderEndpoint('POST', `${SHOP}/_api/${between}x`))).toBeLessThan(BUDGET_MS);
  });
});

describe('plainSegment', () => {
  test('lower-cases, decodes and drops accents', () => {
    expect(plainSegment('Zam%C3%B3wienie')).toBe('zamowienie');
    expect(plainSegment('P%C5%82atno%C5%9B%C4%87')).toBe('platnosc');
    expect(plainSegment('KASSE')).toBe('kasse');
    expect(plainSegment('%E0%A4%A')).toBe('%e0%a4%a');
  });
});

describe('decodedOnce', () => {
  test('decodes each run of `%XX` once, as UTF-8: a lone byte above 0x7F is not a character', () => {
    // `%41` alone is `A`, `%E9` alone is not `é`, `%C3%A9` is, `%2541` is `%41`, a lone `%` stays.
    expect(decodedOnce('a%41b%E9c%2Fd%C3%A9e%2541f%')).toBe('aAb�c/dée%41f%');
    expect(decodedOnce('%7F%80')).toBe('\u007F�');
    expect(decodedOnce('checkout')).toBe('checkout');
  });
});
