import { describe, expect, test } from 'vitest';
import { ORDER_ENDPOINTS, orderCreatingEndpoint, orderEndpoint, plainSegment } from './order-endpoints.ts';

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
      expect(entry.path ?? entry.body, entry.what).toBeDefined();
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
    ['/api/createOrder', 'English words run together'],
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
    '/graphql',
  ])('%s does not create an order by being reached', (path) => {
    expect(creates(path)).toBeNull();
  });

  test('an address that cannot be read is not matched, and does not throw', () => {
    expect(orderCreatingEndpoint('not an address')).toBeNull();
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
