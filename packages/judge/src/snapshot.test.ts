import { type DemoStoreServer, serveDemoStore } from '@agentrypoint/demo-store/serve';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type CartData, evaluateChecks, readBasketSnapshot, snapshotOf } from './index.ts';

const SITE = 'https://shop.example/';

function shopify(json: unknown, page = 'https://shop.example/checkout'): CartData {
  return { source: 'shopify', path: '/cart.js', page, json };
}
function woo(json: unknown, page = 'https://shop.example/checkout'): CartData {
  return { source: 'woocommerce', path: '/wp-json/wc/store/v1/cart', page, json };
}

const TEE = {
  title: 'Blue tee - M / Blue',
  product_title: 'Blue tee',
  variant_title: 'M / Blue',
  quantity: 2,
  price: 2100,
  final_price: 1850,
  product_id: 1000,
  variant_id: 1002,
  url: '/products/blue-tee?variant=1002',
};
const cartOf = (item: object, rest: object = {}) =>
  shopify({ currency: 'GBP', total_price: 3700, items: [{ ...TEE, ...item }], ...rest });
const lineOf = (item: object, rest: object = {}) => snapshotOf(cartOf(item, rest), SITE)?.lines[0];

const WOO_MONEY = { currency_code: 'GBP', currency_minor_unit: 2 };
const wooLine = (item: object = {}) => ({
  id: 77,
  type: 'variation',
  name: 'Blue tee',
  quantity: 1,
  permalink: 'https://shop.example/product/blue-tee/?attribute_pa_size=m',
  variation: [
    { attribute: 'Size', value: 'M' },
    { attribute: 'Colour', value: 'Blue' },
  ],
  prices: { price: '1850', ...WOO_MONEY },
  ...item,
});

describe('a snapshot of a Shopify basket', () => {
  it('keeps the title, the variant, how many, what one costs after discounts, the page and the ids', () => {
    expect(snapshotOf(cartOf({}), SITE)).toEqual({
      source: 'shopify',
      lines: [
        {
          title: 'Blue tee',
          variant: 'M / Blue',
          quantity: 2,
          unit_price: { amount: 18.5, currency: 'GBP' },
          url: 'https://shop.example/products/blue-tee?variant=1002',
          product_id: '1000',
          variant_id: '1002',
        },
      ],
      total: { amount: 37, currency: 'GBP' },
    });
  });

  it('takes prices as hundredths whatever the currency, as Shopify writes them for yen too', () => {
    const snapshot = snapshotOf(
      cartOf({ final_price: 180_000 }, { currency: 'JPY', total_price: 360_000 }),
      SITE,
    );
    expect(snapshot?.lines[0]?.unit_price).toEqual({ amount: 1800, currency: 'JPY' });
    expect(snapshot?.total).toEqual({ amount: 3600, currency: 'JPY' });
  });

  it('a price or currency that is not one is null, never nought or a guess', () => {
    for (const price of ['1850', null, -1, Number.NaN, {}]) {
      expect(lineOf({ final_price: price, price: undefined })?.unit_price, String(price)).toBeNull();
    }
    expect(lineOf({ final_price: undefined })?.unit_price?.amount).toBe(21);
    for (const currency of [undefined, 'pounds', 42, 'gbp']) {
      expect(lineOf({}, { currency })?.unit_price, String(currency)).toEqual({
        amount: 18.5,
        currency: null,
      });
    }
    expect(snapshotOf(cartOf({}, { total_price: 'free' }), SITE)?.total).toBeNull();
  });

  it('a product with one form has no variant to name', () => {
    expect(lineOf({ variant_title: null })?.variant).toBeNull();
    expect(lineOf({ variant_title: 'Default Title' })?.variant).toBeNull();
  });
});

describe('a snapshot of a WooCommerce basket', () => {
  it('reads the minor units the store states, and the variation’s own id', () => {
    const cart = woo({ items: [wooLine()], totals: { total_price: '1850', ...WOO_MONEY } });
    expect(snapshotOf(cart, SITE)).toEqual({
      source: 'woocommerce',
      lines: [
        {
          title: 'Blue tee',
          variant: 'M / Blue',
          quantity: 1,
          unit_price: { amount: 18.5, currency: 'GBP' },
          // WooCommerce's own query string is dropped: only Shopify's `variant` names a variant.
          url: 'https://shop.example/product/blue-tee/',
          product_id: null,
          variant_id: '77',
        },
      ],
      total: { amount: 18.5, currency: 'GBP' },
    });
  });

  it('uses the currency’s own minor units: none for yen, three for dinar, and no guess when unsaid', () => {
    const price = (value: unknown, unit: unknown, code = 'GBP') =>
      snapshotOf(
        woo({
          items: [wooLine({ prices: { price: value, currency_code: code, currency_minor_unit: unit } })],
        }),
        SITE,
      )?.lines[0]?.unit_price;
    expect(price('1800', 0, 'JPY')).toEqual({ amount: 1800, currency: 'JPY' });
    expect(price('18500', 3, 'KWD')).toEqual({ amount: 18.5, currency: 'KWD' });
    expect(price('1850', undefined)).toBeNull();
    expect(price('1850', 40)).toBeNull();
    expect(price('18.50', 2)).toBeNull();
    expect(price('', 2)).toBeNull();
  });

  describe('the tax on one', () => {
    const taxOf = (
      price: string,
      subtotal: unknown,
      tax: unknown,
      quantity = 1,
      money: object = WOO_MONEY,
    ) => {
      const totals = { line_subtotal: subtotal, line_subtotal_tax: tax, ...money };
      const item = wooLine({ quantity, prices: { price, ...money }, totals });
      return snapshotOf(woo({ items: [item] }), SITE)?.lines[0]?.unit_tax;
    };

    it('is read from the line, with whether the price shown has it in it', () => {
      expect(taxOf('1500', '1500', '300')).toEqual({ amount: 3, included: false });
      expect(taxOf('1800', '1500', '300')).toEqual({ amount: 3, included: true });
      expect(taxOf('1800', '3000', '600', 2)).toEqual({ amount: 3, included: true });
    });

    it('is rounded as a price is, on a line that does not divide', () => {
      // Three at 10.00 with a fifth of tax in it: 25.00 and 5.00, and 8.33 is shown for one without it.
      expect(taxOf('833', '2500', '500', 3)).toEqual({ amount: 1.67, included: false });
      expect(taxOf('1000', '2500', '500', 3)).toEqual({ amount: 1.67, included: true });
      expect(taxOf('1100', '1000', '100', 1, { currency_code: 'JPY', currency_minor_unit: 0 })).toEqual({
        amount: 100,
        included: true,
      });
    });

    it('is left out when there is none, or it cannot be told whether the price has it', () => {
      const line = snapshotOf(woo({ items: [wooLine()] }), SITE)?.lines[0];
      expect(line && 'unit_tax' in line).toBe(false);
      expect(taxOf('1500', '1500', '0')).toBeUndefined();
      expect(taxOf('1650', '1500', '300')).toBeUndefined();
      expect(taxOf('1500', undefined, '300')).toBeUndefined();
      expect(taxOf('1500', '1500', 300)).toBeUndefined();
      expect(taxOf('', '1500', '300')).toBeUndefined();
    });
  });

  it('a simple product’s id is the product’s, and it has no variant', () => {
    const cart = woo({ items: [wooLine({ type: 'simple', variation: [] })] });
    expect(snapshotOf(cart, SITE)?.lines[0]).toMatchObject({
      variant: null,
      product_id: '77',
      variant_id: null,
    });
    expect(snapshotOf(cart, SITE)?.total).toBeNull();
  });
});

describe('the address of a line', () => {
  it('is kept only on the tested site, with or without www, and never with credentials', () => {
    const kept = (url: unknown, page?: string) =>
      snapshotOf(shopify({ items: [{ ...TEE, url }] }, page), SITE)?.lines[0]?.url;
    expect(kept('https://www.shop.example/products/a')).toBe('https://www.shop.example/products/a');
    expect(kept('/products/a', 'https://www.shop.example/cart')).toBe('https://www.shop.example/products/a');
    for (const url of [
      'https://elsewhere.example/products/a',
      'https://shop.example.evil.net/products/a',
      'https://other.shop.example/products/a',
      'https://shop.example:8443/products/a',
      'https://user:secret@shop.example/products/a',
      'javascript:alert(1)',
      '//elsewhere.example/a',
      `/products/${'a'.repeat(3000)}`,
      42,
      null,
      '',
    ]) {
      expect(kept(url), String(url).slice(0, 60)).toBeNull();
    }
  });

  it('loses its query string and fragment, except a numbered Shopify variant', () => {
    const kept = (url: string) => lineOf({ url })?.url;
    expect(kept('/products/a?utm_source=x&variant=12&token=abc#reviews')).toBe(
      'https://shop.example/products/a?variant=12',
    );
    expect(kept('/products/a?variant=%3Cb%3E')).toBe('https://shop.example/products/a');
    expect(kept('/products/a?token=abc')).toBe('https://shop.example/products/a');
  });
});

describe('text and numbers from a store that is not to be trusted', () => {
  it('holds twenty lines at most, and titles of 200 characters', () => {
    const items = Array.from({ length: 50 }, () => ({ ...TEE, product_title: 'x'.repeat(5000) }));
    const snapshot = snapshotOf(shopify({ items }), SITE);
    expect(snapshot?.lines).toHaveLength(20);
    expect(snapshot?.lines[0]?.title).toHaveLength(200);
    // A cut never leaves half of a character that takes two places.
    const wide = lineOf({ product_title: `${'x'.repeat(199)}👕👕` })?.title;
    expect(wide).toBe('x'.repeat(199));
  });

  it('takes control characters and marks that turn text round out of it, and decodes references once', () => {
    expect(lineOf({ product_title: ' Blue\u0000\n\t tee\u202E \u2066now ' })?.title).toBe('Blue tee now');
    expect(lineOf({ product_title: 'Salt &amp; pepper' })?.title).toBe('Salt & pepper');
    expect(lineOf({ product_id: 'a\nb', variant_id: { id: 1 } })).toMatchObject({
      product_id: 'a b',
      variant_id: null,
    });
    expect(lineOf({ product_id: 'x'.repeat(500) })?.product_id).toBeNull();
  });

  it('a basket that is empty is an empty snapshot, and one that cannot be read is none', () => {
    expect(snapshotOf(shopify({ currency: 'GBP', total_price: 0, items: [] }), SITE)).toEqual({
      source: 'shopify',
      lines: [],
      total: { amount: 0, currency: 'GBP' },
    });
    for (const json of [null, 'x', {}, { items: 'none' }, { items: [null, { title: 3 }, { quantity: 1 }] }]) {
      expect(snapshotOf(shopify(json), SITE), JSON.stringify(json)).toBeNull();
    }
    // A line that names nothing, or is not in the basket at all, is left out beside one that is.
    const items = [{ quantity: 1 }, { ...TEE, quantity: 0 }, TEE];
    expect(snapshotOf(shopify({ items }), SITE)?.lines).toHaveLength(1);
  });

  it('a site that is no address gives no snapshot of where, and does not throw', () => {
    expect(snapshotOf(cartOf({}), 'not an address')?.lines[0]?.url).toBeNull();
  });
});

describe('reading it from a page', () => {
  let browser: Browser;
  const stores: DemoStoreServer[] = [];
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
    for (const store of stores) await store.close();
  });

  async function basketOn(cartData: ('shopify' | 'woocommerce')[]) {
    const store = await serveDemoStore({ port: 0, cartData });
    stores.push(store);
    const context = await browser.newContext();
    await context.addCookies([{ name: 'ap_cart', value: 'blue-cotton-t-shirt:M:2', url: store.url }]);
    const page = await context.newPage();
    await page.goto(`${store.url}/f/none/cart`);
    store.requests.length = 0;
    return { store, page, site: `${store.url}/f/none/` };
  }

  it('gives the same basket from either platform’s cart data', async () => {
    for (const platform of ['shopify', 'woocommerce'] as const) {
      const { store, page, site } = await basketOn([platform]);
      const snapshot = await readBasketSnapshot(page, site);
      expect(snapshot, platform).toMatchObject({
        source: platform,
        lines: [
          {
            title: 'Blue cotton t-shirt',
            variant: 'M',
            quantity: 2,
            unit_price: { amount: 18, currency: 'GBP' },
            variant_id: '1002',
          },
        ],
        total: { amount: 36, currency: 'GBP' },
      });
      expect(snapshot?.lines[0]?.url).toBe(
        `${store.url}/f/none/products/blue-cotton-t-shirt${platform === 'shopify' ? '?variant=1002' : ''}`,
      );
      await page.context().close();
    }
  });

  it('gives none from BigCommerce, whose prices are not read yet', () => {
    const json = [{ lineItems: { physicalItems: [{ id: 'a', name: 'Mug', quantity: 1, salePrice: 8 }] } }];
    const cart: CartData = {
      source: 'bigcommerce',
      path: '/api/storefront/carts',
      page: 'https://shop.example/cart.php',
      json,
    };
    expect(snapshotOf(cart, 'https://shop.example/')).toBeNull();
  });

  it('never from what the page says: a store with no cart data gives none, and a closed page gives none', async () => {
    const { page, site } = await basketOn([]);
    expect(await page.innerText('main')).toContain('Blue cotton t-shirt');
    expect(await readBasketSnapshot(page, site)).toBeNull();
    await page.context().close();
    expect(await readBasketSnapshot(page, site)).toBeNull();
  });

  it('the checks hand on the cart data they read, so that the store is asked once', async () => {
    const { store, page, site } = await basketOn(['shopify']);
    const read: (CartData | null)[] = [];
    const ctx = { goal: 'g', onCart: (cart: CartData | null) => read.push(cart) };
    await evaluateChecks(page, [{ basket_has: { quantity: 1 } }], ctx);
    expect(read).toHaveLength(1);
    expect(read[0] && snapshotOf(read[0], site)).toMatchObject({ lines: [{ quantity: 2 }] });
    expect(store.requests.map((request) => request.path)).toEqual(['/cart.js']);
    // A store that has none says so, and checks that never look say nothing.
    const none = await basketOn([]);
    await evaluateChecks(none.page, [{ basket_has: { quantity: 1 } }], ctx);
    expect(read[1]).toBeNull();
    await evaluateChecks(none.page, [{ url_contains: '/' }], ctx);
    expect(read).toHaveLength(2);
    await page.context().close();
    await none.page.context().close();
  });
});
