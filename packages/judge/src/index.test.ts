import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ModelClient, ModelRequest, ModelResponse, SuccessCheck } from '@agentrypoint/spec';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  evaluateChecks,
  FAULT_TEXT_LIMIT,
  isBasketAddress,
  isBasketPhrase,
  isFalseSuccess,
  JUDGE_CALL_LIMIT_MS,
  JUDGE_NO_VERDICT,
  JudgeNoVerdictError,
  judgeBasket,
  noJudgeModel,
  PAGE_CHECKS_LIMIT_MS,
  parseBigCommerceCarts,
  parseShopifyCart,
  parseWooCart,
  sizeMatches,
} from './index.ts';

type Cart = 'shopify' | 'woocommerce' | 'bigcommerce' | 'bigcommerce-empty' | 'none' | 'empty';

const PAGE = `<!doctype html><title>Fixture shop</title><body>
<h1>Welcome to the Shop</h1>
<button>Add to basket</button>
<button aria-label="Open menu">&#9776;</button>
<a href="/cart">View basket</a>
<p>Free delivery over £50</p>
<p style="display:none">Secret hidden text</p>
<p>Medium T-shirt £15</p>`;

const BASKET_PAGE = `<!doctype html><title>Basket</title><body><h1>Your basket</h1>
<ul><li><p>Medium T-shirt</p><p>Size M</p></li><li><p>Men's Jacket</p><p>Size L</p></li></ul>`;
const REGION_PAGE = `<!doctype html><title>Product</title><body><h1>Medium T-shirt</h1>
<section aria-label="Mini basket"><ul><li><p>Medium T-shirt</p><p>Size M</p></li></ul></section>`;
/** A basket whose lines have no structure: a size on the line below belongs to no item. */
const FLAT_BASKET = `<!doctype html><title>Basket</title><body><h1>Your basket</h1><p>Hat</p><p>Tie</p><p>Size L</p>`;
/** A basket whose items are repeated blocks of one class rather than a list. */
const BLOCK_BASKET = `<!doctype html><title>Basket</title><body><h1>Your basket</h1>
<div class="line"><p>Hat</p></div><div class="line"><p>Tie</p><p>Size L</p></div>`;
/** A product page whose cart drawers are shut: one not displayed, one pushed off the side, one hidden. */
const DRAWER_PAGE = `<!doctype html><title>Tote</title><body><main><h1>Canvas Tote</h1><p>Size M</p></main>
<div style="display:none"><h2>Your cart</h2><ul><li>Canvas Tote, size M</li></ul></div>
<aside aria-label="Cart" style="position:fixed;top:0;right:0;width:300px;height:100vh;transform:translateX(100%)"><h2>Your cart</h2><ul><li>Canvas Tote, size M</li></ul></aside>
<section aria-label="Basket" hidden><ul><li>Canvas Tote, size M</li></ul></section>`;
/** A product whose name has "Bag" in it, with a cart icon in the header: no basket is shown. */
const TOTE_PAGE = `<!doctype html><title>Canvas Tote Bag</title><body><header><a href="/basket" aria-label="Cart">&#128722;</a></header>
<main><h1>Canvas Tote Bag</h1><p>Size M</p><button>Add to bag</button></main>`;
/** A product page with an open mini basket beside the product. */
const MINI_PAGE = `<!doctype html><title>Socks</title><body><main><h1>Socks</h1><p>Size L</p>
<h2>You may also like</h2><ul><li>Socks<br>Size L</li></ul>
<div class="drawer"><h2>Your cart (2)</h2><ul><li>Medium T-shirt<br>Size M</li><li>Men's Jacket<br>Size L</li></ul></div></main>`;
/**
 * Basket pages built of blocks, each with a Canvas Tote in size M. The first five are
 * a breadcrumb list above the basket, option rows of one class, the size on its own line, the size
 * on the same line, and a table row. Then a price and the size split over lines, and a list item
 * with a description between the name and the size.
 */
const SHOWN_BASKETS: Record<string, string> = {
  '/crumbs/cart': `<main><ol class="crumbs"><li>Home</li><li>Cart</li></ol><h1>Your cart</h1>
<div class="items"><div class="line"><p>Canvas Tote</p><p>Size: M</p></div></div></main>`,
  '/options/cart': `<main><h1>Your cart</h1>
<div class="items"><div class="line"><p class="name">Canvas Tote</p><p class="opt">Size: M</p><p class="opt">Colour: Blue</p></div></div></main>`,
  '/own-line/cart': `<main><h1>Your cart</h1>
<div class="items"><div class="line"><div class="name">Canvas Tote</div><div class="size">Size: M</div></div></div></main>`,
  '/inline/cart': `<main><h1>Your cart</h1>
<div class="items"><div class="line"><span class="name">Canvas Tote</span> <span class="size">Size: M</span></div></div></main>`,
  '/table/cart': `<main><h1>Your cart</h1><table><tr><td>Canvas Tote<dl><dt>Size</dt><dd>M</dd></dl></td></tr></table></main>`,
  '/split/cart': `<main><h1>Your cart</h1>
<div class="line"><p>Canvas Tote</p><p>£20.00</p><p>Size</p><p>M</p></div></main>`,
  '/described/cart': `<main><h1>Your cart</h1>
<ul><li><p>Canvas Tote</p><p>Natural cotton, roomy</p><p>Size: M</p></li></ul></main>`,
};
/** Baskets built of blocks where the Canvas Tote is not in size M. */
const OTHER_BASKETS: Record<string, string> = {
  // The next product's size, with nothing marking where the tote's item ends.
  '/neighbour/cart': `<main><h1>Your cart</h1>
<div><p class="a">Canvas Tote</p><p class="b">Size: S</p><p class="c">Linen Shirt</p><p class="d">Size: M</p></div></main>`,
  // A size after the basket's total is no item's.
  '/total/cart': `<main><h1>Your cart</h1>
<div><p class="a">Canvas Tote</p><p class="b">Subtotal: £20.00</p><p class="c">Size: M</p></div></main>`,
};
const blocks = (pages: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(pages).map(([path, body]) => [
      `/built${path}`,
      `<!doctype html><title>Basket</title><body>${body}`,
    ]),
  );

const shopify = {
  item_count: 3,
  items: [
    {
      title: 'Classic T-shirt - M / Blue',
      product_title: 'Classic T-shirt',
      variant_title: 'M / Blue',
      quantity: 2,
      variant_options: ['M', 'Blue'],
      options_with_values: [
        { name: 'Size', value: 'M' },
        { name: 'Colour', value: 'Blue' },
      ],
    },
    {
      title: 'Premium Socks',
      product_title: 'Premium Socks',
      variant_title: 'L',
      quantity: 1,
      variant_options: ['L'],
      options_with_values: [{ name: 'Size', value: 'L' }],
    },
  ],
};
const woo = {
  items_count: 2,
  items: [{ name: 'Classic T-shirt', quantity: 2, variation: [{ attribute: 'Size', value: 'Medium' }] }],
};

/**
 * BigCommerce's reply, in the shape its Storefront API reference gives: a list of carts, with the
 * lines sorted by kind. The kit is a product with a part of its own, which names it in `parentId`.
 */
const bigCommerce = [
  {
    id: 'f0a1b2c3-0000-4000-8000-000000000001',
    currency: { code: 'GBP', decimalPlaces: 2 },
    cartAmount: 87,
    lineItems: {
      physicalItems: [
        {
          id: 'line-1',
          productId: 111,
          variantId: 211,
          parentId: null,
          name: 'Classic T-shirt',
          quantity: 2,
          options: [
            { name: 'Size', nameId: 1, value: 'M', valueId: 11 },
            { name: 'Colour', nameId: 2, value: 'Blue', valueId: 21 },
          ],
        },
        { id: 'line-2', productId: 112, parentId: null, name: 'Gift kit', quantity: 1, options: [] },
        { id: 'line-3', productId: 113, parentId: 112, name: 'Premium Socks', quantity: 1, options: [] },
      ],
      digitalItems: [
        {
          id: 'line-4',
          productId: 114,
          name: 'Pattern book',
          quantity: 1,
          options: [{ name: 'Format', nameId: 3, value: 'PDF', valueId: 31 }],
        },
      ],
      giftCertificates: [{ id: 'line-5', name: '£10 Gift Certificate', amount: 10 }],
      customItems: [{ id: 'line-6', name: 'Engraving', quantity: 3 }],
    },
  },
];
/** The same without the options, which BigCommerce gives only for the kinds of line it is asked for. */
function bigCommerceReply(url: string): unknown {
  const included = (new URL(url, 'http://shop.example').searchParams.get('include') ?? '').split(',');
  return bigCommerce.map((cart) => ({
    ...cart,
    lineItems: Object.fromEntries(
      Object.entries(cart.lineItems).map(([kind, lines]) => [
        kind,
        included.includes(`lineItems.${kind}.options`)
          ? lines
          : lines.map((line) => ({ ...line, options: undefined })),
      ]),
    ),
  }));
}

const servers: Server[] = [];
/** Every request the last store served was sent, as its method and address. */
let requested: string[] = [];
async function serve(cart: Cart): Promise<string> {
  const log: string[] = [];
  requested = log;
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
    log.push(`${req.method} ${url}`);
    const send = (type: string, body: string, status = 200) =>
      res.writeHead(status, { 'content-type': type }).end(body);
    if (url === '/cart.js' && (cart === 'shopify' || cart === 'empty')) {
      return send(
        'application/json',
        JSON.stringify(cart === 'empty' ? { item_count: 0, items: [] } : shopify),
      );
    }
    if (url === '/wp-json/wc/store/v1/cart' && cart === 'woocommerce')
      return send('application/json', JSON.stringify(woo));
    if (url.startsWith('/api/storefront/carts') && cart.startsWith('bigcommerce'))
      return send('application/json', JSON.stringify(cart === 'bigcommerce' ? bigCommerceReply(url) : []));
    if (url === '/cart.js' || url.startsWith('/wp-json')) return send('text/html', '<h1>Not found</h1>', 404);
    const pages: Record<string, string> = {
      '/basket': BASKET_PAGE,
      '/region': REGION_PAGE,
      '/old/basket': FLAT_BASKET,
      '/blocks/basket': BLOCK_BASKET,
      '/drawer': DRAWER_PAGE,
      '/products/canvas-tote-bag': TOTE_PAGE,
      '/socks': MINI_PAGE,
      ...blocks(SHOWN_BASKETS),
      ...blocks(OTHER_BASKETS),
    };
    const fixture = pages[url];
    if (fixture) return send('text/html; charset=utf-8', fixture);
    return send('text/html; charset=utf-8', PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
});

async function open(cart: Cart, path = '/'): Promise<Page> {
  const base = await serve(cart);
  page = await browser.newPage();
  await page.goto(base + path);
  return page;
}

async function one(p: Page, check: SuccessCheck, model?: ModelClient) {
  const [outcome] = await evaluateChecks(p, [check], { goal: 'Buy a medium T-shirt', model });
  if (!outcome) throw new Error('no outcome');
  return outcome;
}

describe('url checks', () => {
  it('url_contains and url_matches', async () => {
    const p = await open('none', '/cart?x=1');
    expect((await one(p, { url_contains: '/cart' })).passed).toBe(true);
    expect((await one(p, { url_contains: '/checkout' })).passed).toBe(false);
    expect((await one(p, { url_matches: '/cart\\?x=\\d$' })).passed).toBe(true);
    expect((await one(p, { url_matches: '^https://' })).passed).toBe(false);
    await p.close();
  });
  it('records an invalid pattern as a failed check, not a throw', async () => {
    const p = await open('none');
    const out = await one(p, { url_matches: '(' });
    expect(out.passed).toBe(false);
    expect(out.detail).toMatch(/could not run/);
    await p.close();
  });
});

describe('visibility checks', () => {
  it('element_visible by role and name, and by name or text without a role', async () => {
    const p = await open('none');
    expect((await one(p, { element_visible: { role: 'button', name: 'Add to basket' } })).passed).toBe(true);
    expect((await one(p, { element_visible: { role: 'link', name: 'view basket' } })).passed).toBe(true);
    expect((await one(p, { element_visible: { role: 'button', name: 'Pay now' } })).passed).toBe(false);
    expect((await one(p, { element_visible: { name: 'Open menu' } })).passed).toBe(true);
    expect((await one(p, { element_visible: { name: 'Welcome to the Shop' } })).passed).toBe(true);
    expect((await one(p, { element_visible: { name: 'Secret hidden text' } })).passed).toBe(false);
    await p.close();
  });
  it('text_visible is case-insensitive and ignores hidden text', async () => {
    const p = await open('none');
    expect((await one(p, { text_visible: 'FREE DELIVERY over £50' })).passed).toBe(true);
    expect((await one(p, { text_visible: 'secret hidden text' })).passed).toBe(false);
    expect((await one(p, { text_visible: 'Order confirmed' })).passed).toBe(false);
    await p.close();
  });
});

describe('basket_has', () => {
  it('reads Shopify /cart.js and says so', async () => {
    const p = await open('shopify');
    const ok = await one(p, { basket_has: { text: 'classic t-shirt', size: 'm', quantity: 2 } });
    expect(ok.passed).toBe(true);
    expect(ok.detail).toContain('/cart.js');
    expect(ok.detail).toContain('Shopify');
    expect((await one(p, { basket_has: { text: 'T-shirt', quantity: 3 } })).passed).toBe(false);
    expect((await one(p, { basket_has: { text: 'Socks', size: 'M' } })).passed).toBe(false);
    expect((await one(p, { basket_has: { text: 'Socks', size: 'L' } })).passed).toBe(true);
    expect((await one(p, { basket_has: { quantity: 3 } })).passed).toBe(true);
    expect((await one(p, { basket_has: { quantity: 4 } })).passed).toBe(false);
    expect((await one(p, { basket_has: {} })).passed).toBe(true);
    await p.close();
  });
  it('does not take size M for the letter m inside "Premium"', async () => {
    const p = await open('shopify');
    expect((await one(p, { basket_has: { text: 'Premium', size: 'M' } })).passed).toBe(false);
    await p.close();
  });
  it('reads WooCommerce when /cart.js is not found', async () => {
    const p = await open('woocommerce');
    const ok = await one(p, { basket_has: { text: 'T-shirt', size: 'Medium', quantity: 2 } });
    expect(ok.passed).toBe(true);
    expect(ok.detail).toContain('/wp-json/wc/store/v1/cart');
    expect((await one(p, { basket_has: { text: 'T-shirt', size: 'Large' } })).passed).toBe(false);
    await p.close();
  });
  it('reads BigCommerce when neither of the others answers, with the options of each line', async () => {
    const p = await open('bigcommerce');
    const ok = await one(p, { basket_has: { text: 'T-shirt', size: 'M', quantity: 2 } });
    expect(ok).toMatchObject({
      passed: true,
      detail:
        'Read from /api/storefront/carts (BigCommerce): 2 matching "T-shirt" size M, needed at least 2.',
    });
    expect((await one(p, { basket_has: { text: 'T-shirt', size: 'L' } })).passed).toBe(false);
    expect((await one(p, { basket_has: { text: 'T-shirt', quantity: 3 } })).passed).toBe(false);
    expect((await one(p, { basket_has: { text: 'blue' } })).passed).toBe(true);
    // The options of a line that is not posted have to be asked for by name too.
    expect((await one(p, { basket_has: { text: 'pdf' } })).passed).toBe(true);
    // It only reads.
    expect(requested.filter((line) => !line.startsWith('GET '))).toEqual([]);
    await p.close();
  });
  it('says an empty BigCommerce basket is empty', async () => {
    const p = await open('bigcommerce-empty', '/basket');
    // The page shows a T-shirt: the store's own data decides.
    expect(await one(p, { basket_has: { text: 'T-shirt' } })).toMatchObject({
      passed: false,
      detail: 'Read from /api/storefront/carts (BigCommerce): the basket is empty.',
    });
    await p.close();
  });
  it('says an empty basket is empty', async () => {
    const p = await open('empty');
    const out = await one(p, { basket_has: { text: 'T-shirt' } });
    expect(out.passed).toBe(false);
    expect(out.detail).toContain('empty');
    await p.close();
  });
  it('fails the text fallback on a product page that merely shows the product name', async () => {
    const p = await open('none');
    const out = await one(p, { basket_has: { text: 'Medium T-shirt' } });
    expect(out.passed).toBe(false);
    expect(out.detail).toContain('could not be read');
    expect((await one(p, { basket_has: {} })).passed).toBe(false);
    await p.close();
  });
  it('passes the text fallback on a basket page and says it was not store data', async () => {
    const p = await open('none', '/basket');
    const ok = await one(p, { basket_has: { text: 'Medium T-shirt', size: 'M' } });
    expect(ok.passed).toBe(true);
    expect(ok.detail).toContain('visible page');
    expect(ok.detail).toContain("not from the store's basket data");
    expect((await one(p, { basket_has: { text: 'Hat' } })).passed).toBe(false);
    expect((await one(p, { basket_has: { text: 'Medium T-shirt', quantity: 2 } })).passed).toBe(false);
    await p.close();
  });
  it("text fallback does not take size S for the apostrophe-s in Men's Jacket", async () => {
    const p = await open('none', '/basket');
    expect((await one(p, { basket_has: { text: "Men's Jacket", size: 'S' } })).passed).toBe(false);
    expect((await one(p, { basket_has: { text: "Men's Jacket", size: 'L' } })).passed).toBe(true);
    await p.close();
  });
  it("takes a size only from the item's own line, never from the item next to it", async () => {
    const listed = await open('none', '/basket');
    // Size L is the jacket's, in the next item of the list.
    expect((await one(listed, { basket_has: { text: 'Medium T-shirt', size: 'L' } })).passed).toBe(false);
    await listed.close();
    const flat = await open('none', '/old/basket');
    // Lines with nothing to say which item they belong to: "Size L" is on no item's line.
    expect((await one(flat, { basket_has: { text: 'Hat', size: 'L' } })).passed).toBe(false);
    await flat.close();
    const blocks = await open('none', '/blocks/basket');
    // Items as repeated blocks: each block is one item.
    expect((await one(blocks, { basket_has: { text: 'Tie', size: 'L' } })).passed).toBe(true);
    expect((await one(blocks, { basket_has: { text: 'Hat', size: 'L' } })).passed).toBe(false);
    await blocks.close();
  });
  it('does not read a cart drawer that is shut: not displayed, pushed off the side, or hidden', async () => {
    const p = await open('none', '/drawer');
    const out = await one(p, { basket_has: { text: 'Canvas Tote', size: 'M' } });
    expect(out.passed).toBe(false);
    expect(out.detail).toContain('could not be read');
    await p.close();
  });
  it('does not take a product whose name has "bag" in it, or a cart icon, for a basket', async () => {
    const p = await open('none', '/products/canvas-tote-bag');
    const out = await one(p, { basket_has: { text: 'Canvas Tote Bag', size: 'M' } });
    expect(out.passed).toBe(false);
    expect(out.detail).toContain('could not be read');
    await p.close();
  });
  it('reads an open mini basket on a product page, and only the mini basket', async () => {
    const p = await open('none', '/socks');
    const ok = await one(p, { basket_has: { text: 'Medium T-shirt', size: 'M' } });
    expect(ok.passed).toBe(true);
    expect(ok.detail).toContain('basket region');
    // The product beside it is not in the basket.
    expect((await one(p, { basket_has: { text: 'Socks', size: 'L' } })).passed).toBe(false);
    expect((await one(p, { basket_has: { text: 'Medium T-shirt', size: 'L' } })).passed).toBe(false);
    await p.close();
  });
  it.each(Object.keys(SHOWN_BASKETS))(
    'reads a basket built of blocks however the theme marks its items: %s',
    async (path) => {
      const p = await open('none', `/built${path}`);
      const ok = await one(p, { basket_has: { text: 'Tote', size: 'M' } });
      expect(ok.passed, ok.detail).toBe(true);
      expect((await one(p, { basket_has: { size: 'M' } })).passed).toBe(true);
      // A size the tote is not in, and a product the basket does not hold, are still not found.
      expect((await one(p, { basket_has: { text: 'Tote', size: 'L' } })).passed).toBe(false);
      expect((await one(p, { basket_has: { text: 'Shirt', size: 'M' } })).passed).toBe(false);
      await p.close();
    },
  );
  it("does not take the next product's size, or a size after the total, in a basket built of blocks", async () => {
    const neighbour = await open('none', '/built/neighbour/cart');
    expect((await one(neighbour, { basket_has: { text: 'Tote', size: 'M' } })).passed).toBe(false);
    expect((await one(neighbour, { basket_has: { text: 'Tote', size: 'S' } })).passed).toBe(true);
    expect((await one(neighbour, { basket_has: { text: 'Linen Shirt', size: 'M' } })).passed).toBe(true);
    await neighbour.close();
    const total = await open('none', '/built/total/cart');
    expect((await one(total, { basket_has: { text: 'Tote', size: 'M' } })).passed).toBe(false);
    await total.close();
  });
  it('the journey format says how a basket shown on the page is read, and it is read so', () => {
    const doc = readFileSync(new URL('../../../docs/journey-format.md', import.meta.url), 'utf8');
    expect(doc.replace(/\s+/g, ' ')).toContain(
      'Where the page marks items (list or table rows, or repeated blocks of one class) and one of them names the product, the item is that one. Otherwise the item is the line that names the product and the lines after it that give its details ("Size: M", "Size M", a size or a price on its own), up to the next line that names another product or a total.',
    );
    const shown = (text: string, items: string[] = []): Parameters<typeof judgeBasket>[0] => ({
      source: 'text',
      context: 'address',
      regions: [{ text, items }],
    });
    const want = { text: 'Tote', size: 'M' };
    // Marked items, one of which names the product: the size must be in that one.
    expect(
      judgeBasket(
        shown('Canvas Tote\nSize: S\nLinen Shirt\nSize: M', ['Canvas Tote\nSize: S', 'Linen Shirt\nSize: M']),
        want,
      ).passed,
    ).toBe(false);
    expect(
      judgeBasket(
        shown('Canvas Tote\nNatural cotton\nSize: M', ['Canvas Tote\nNatural cotton\nSize: M']),
        want,
      ).passed,
    ).toBe(true);
    // Marked items, none of which names it: the product's line and the details after it.
    for (const details of ['Size: M', 'Size M', 'M', '£20.00\nSize\nM', 'Material: Cotton\nSize: M']) {
      expect(
        judgeBasket(shown(`Home\nCart\nCanvas Tote\n${details}`, ['Home', 'Cart']), want).passed,
        details,
      ).toBe(true);
    }
    // Up to the next line that names another product, or a total.
    expect(judgeBasket(shown('Canvas Tote\nLinen Shirt\nSize: M'), want).passed).toBe(false);
    // A product whose name begins like an option's is a product.
    expect(judgeBasket(shown('Canvas Tote\nColourful Scarf\nSize: M'), want).passed).toBe(false);
    expect(judgeBasket(shown('Canvas Tote\nSubtotal: £20.00\nSize: M'), want).passed).toBe(false);
    // With no product asked for, a size on any line of the basket counts.
    expect(
      judgeBasket(shown('Home\nCart\nCanvas Tote\nSize: M', ['Home', 'Cart']), { size: 'M' }).passed,
    ).toBe(true);
  });
  it("gives a line to the product above it only when a known option's label leads it", () => {
    const shown = (text: string): Parameters<typeof judgeBasket>[0] => ({
      source: 'text',
      context: 'address',
      regions: [{ text, items: ['Home', 'Cart'] }],
    });
    const want = { text: 'Tote', size: 'M' };
    // The next product, whose name starts with an option's name or looks like "label: value".
    for (const next of [
      'Linen Shirt',
      'Colour Block Tee',
      'Fit & Flare Dress',
      'Style Icon Cap',
      "Levi's: 501 Jeans",
      // Two words, the first a known label: a product, not a label and its value.
      'Style Icon',
      'Colour Pop',
      'Fit Kit',
      'Material Girl',
    ]) {
      expect(judgeBasket(shown(`Canvas Tote\nSize: S\n${next}\nSize: M`), want).passed, next).toBe(false);
      expect(judgeBasket(shown(`Canvas Tote\n${next}\nSize: M`), want).passed, next).toBe(false);
    }
    // A label that is not an option's, with a colon, ends the item too.
    expect(judgeBasket(shown('Canvas Tote\nGift note: none\nSize: M'), want).passed).toBe(false);
    // A known label with a colon and a value of any length, or on its own.
    for (const details of [
      'Colour: Navy Blue\nSize: M',
      'Taille : M',
      'Size:\nM',
      'Qty: 1\nSize M',
      'Qty 1\nSize M',
      'QUANTITY: 1\nSIZE M',
      'Größe M',
      'Material: Organic Cotton\nSize: M',
    ]) {
      expect(judgeBasket(shown(`Canvas Tote\n${details}`), want).passed, details).toBe(true);
    }
    // Without a colon, only the size's label, with a size: XXS to XXXL, a number with an optional
    // `.5`, or "One Size".
    for (const [line, size] of [
      ['Size M', 'M'],
      ['Size 42', '42'],
      ['Size 9.5', '9.5'],
      ['Size XXS', 'XXS'],
      ['size xxxl', 'XXXL'],
      ['Size One Size', 'One Size'],
      ['Taglia 40', '40'],
    ]) {
      expect(judgeBasket(shown(`Canvas Tote\n${line}`), { text: 'Tote', size }).passed, line).toBe(true);
    }
    // Or the size's label and exactly the size asked for, in any case and with spaces collapsed.
    for (const [line, size] of [
      ['Size Large', 'Large'],
      ['Size 32W', '32W'],
      ['Size S/M', 'S/M'],
      ['Size UK 8', 'UK 8'],
      ['Size UK  8', 'UK 8'],
      ['SIZE LARGE', 'large'],
      ['Taille Unique', 'Unique'],
    ]) {
      expect(judgeBasket(shown(`Canvas Tote\n${line}`), { text: 'Tote', size }).passed, line).toBe(true);
    }
    // Only the size's label: after any other, the size asked for may be a product's name.
    for (const label of ['Style', 'Colour', 'Fit', 'Material']) {
      const next = `Canvas Tote\nSize: S\n${label} Large\nSize: Large`;
      expect(judgeBasket(shown(next), { text: 'Tote', size: 'Large' }).passed, next).toBe(false);
    }
    // A quantity, with or without a colon, is a detail too.
    for (const label of [
      'Qty',
      'Quantity',
      'Menge',
      'Anzahl',
      'Quantité',
      'Cantidad',
      'Quantità',
      'Aantal',
      'Antal',
    ]) {
      for (const details of [`${label} 1\nSize: M`, `${label}: 2\nSize M`, `Size: M\n${label} 1`]) {
        expect(judgeBasket(shown(`Canvas Tote\n${details}`), want).passed, details).toBe(true);
      }
    }
    // It says nothing of the size: size 1 is not the quantity's 1.
    for (const quantity of ['Qty 1', 'Qty: 1', 'Quantity : 1']) {
      expect(
        judgeBasket(shown(`Canvas Tote\n${quantity}`), { text: 'Tote', size: '1' }).passed,
        quantity,
      ).toBe(false);
    }
    // Any other label without a colon, the size's with another size, or a quantity with more after
    // it, ends the item.
    for (const details of [
      'Colour Red\nSize: M',
      'Size Large\nSize: M',
      'Size Large\nM',
      'Size Large',
      'Size 9.25\nSize: M',
      'Qty 1 Linen Shirt\nSize: M',
      'Qty one\nSize: M',
    ]) {
      expect(judgeBasket(shown(`Canvas Tote\n${details}`), want).passed, details).toBe(false);
    }
    // A known label followed by several words is not a detail.
    expect(judgeBasket(shown('Canvas Tote\nSize M Linen Shirt\nM'), want).passed).toBe(false);
  });
  it('passes the text fallback from a region labelled as the basket on another page', async () => {
    const p = await open('none', '/region');
    const ok = await one(p, { basket_has: { text: 'Medium T-shirt', size: 'M' } });
    expect(ok.passed).toBe(true);
    expect(ok.detail).toContain('basket region');
    await p.close();
  });
  it('works on a blank page without throwing', async () => {
    const p = await browser.newPage();
    const out = await one(p, { basket_has: { text: 'x' } });
    expect(out.passed).toBe(false);
    await p.close();
  });
});

describe('judge check', () => {
  const model = (reply: Partial<ModelResponse>, seen: ModelRequest[] = []): ModelClient => ({
    ref: 'fake/x',
    async complete(req) {
      seen.push(req);
      return {
        text: null,
        tool_call: null,
        usage: { input_tokens: 1, output_tokens: 1 },
        refused: false,
        ...reply,
      };
    },
  });

  it('a clear yes passes and a clear no fails: those are the only verdicts', async () => {
    const p = await open('none');
    const seen: ModelRequest[] = [];
    expect(await one(p, { judge: 'Is there a basket?' }, model({ text: 'YES' }, seen))).toMatchObject({
      passed: true,
      detail: 'The model answered yes.',
    });
    expect(seen[0]?.messages[0]?.content).toContain('Welcome to the Shop');
    expect(seen[0]?.messages[0]?.content).toContain('Buy a medium T-shirt');
    expect(await one(p, { judge: 'q' }, model({ text: 'No.' }))).toMatchObject({
      passed: false,
      detail: 'The model answered no.',
    });
    await p.close();
  });

  const failing = (message: string): ModelClient => ({
    ref: 'fake/x',
    complete: () => Promise.reject(new Error(message)),
  });
  // Anything but a clear yes or no means nobody knows whether the check holds. That says nothing
  // about the shop, so it is never a failed check: the run has no result.
  const NOT_THE_SITE = 'This is not a result about the site.';
  // What the provider said comes last, after every fixed sentence.
  it.each([
    [
      'there is no model',
      () => undefined,
      `No model is configured for judge checks: set AGENTRYPOINT_MODEL to a provider and model, or name a model for the agent. ${NOT_THE_SITE}`,
    ],
    [
      'the call to the model fails (a proxy 429)',
      () => failing('The openai request failed with status 429.'),
      `The call to fake/x failed. ${NOT_THE_SITE} The openai request failed with status 429.`,
    ],
    [
      'the call to the model fails (a stale claim, 401)',
      () => failing('The openai provider rejected the key.'),
      `The call to fake/x failed. ${NOT_THE_SITE} The openai provider rejected the key.`,
    ],
    ['the model refuses', () => model({ refused: true }), `fake/x declined to answer. ${NOT_THE_SITE}`],
    [
      'the model gives no clear yes or no',
      () => model({ text: 'Maybe' }),
      `fake/x gave no clear yes or no. ${NOT_THE_SITE}`,
    ],
    [
      'the model says nothing',
      () => model({ text: null }),
      `fake/x gave no clear yes or no. ${NOT_THE_SITE}`,
    ],
  ])('%s: no verdict, so the checks throw JudgeNoVerdictError', async (_, client, said) => {
    const p = await open('none');
    const caught = await evaluateChecks(p, [{ url_contains: '/' }, { judge: 'q' }], {
      goal: 'g',
      model: client(),
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(JudgeNoVerdictError);
    expect((caught as Error).message).toBe(`${JUDGE_NO_VERDICT} ${said}`);
    await p.close();
  });

  it('a model that was named but could not be set up is not called missing: the fault says why', () => {
    expect(noJudgeModel('OpenAI needs OPENAI_API_KEY to be set.').message).toBe(
      `${JUDGE_NO_VERDICT} The judge's model could not be set up. ${NOT_THE_SITE} OpenAI needs OPENAI_API_KEY to be set.`,
    );
    expect(noJudgeModel().message).toBe(
      `${JUDGE_NO_VERDICT} No model is configured for judge checks: set AGENTRYPOINT_MODEL to a provider and model, or name a model for the agent. ${NOT_THE_SITE}`,
    );
    expect(noJudgeModel()).toBeInstanceOf(JudgeNoVerdictError);
  });

  it("a provider's long message is cut, never the fixed sentences: the whole fault fits the cap", async () => {
    const p = await open('none');
    const long = `Upstream said:\n${'x'.repeat(2000)}\nend`;
    const caught = await evaluateChecks(p, [{ judge: 'q' }], { goal: 'g', model: failing(long) }).then(
      () => null,
      (error: unknown) => error,
    );
    const message = (caught as Error).message;
    expect(message.length).toBeLessThanOrEqual(FAULT_TEXT_LIMIT);
    expect(
      message.startsWith(`${JUDGE_NO_VERDICT} The call to fake/x failed. ${NOT_THE_SITE} Upstream said: xxx`),
    ).toBe(true);
    expect(message).not.toContain('\n');
    expect(message.endsWith('…')).toBe(true);
    await p.close();
  });
});

describe('judge check: time limits', () => {
  /** A page that is not a browser: what it says, when it says it. Lets the clock be faked. */
  const pageSaying = (text: Promise<string>): Page =>
    ({ evaluate: () => text, url: () => 'https://shop.example/basket' }) as unknown as Page;
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A model that answers YES after `ms`, by the (fake) clock. */
  const answersAfter = (ms: number): ModelClient => ({
    ref: 'fake/slow',
    complete: () =>
      new Promise((resolve) =>
        setTimeout(
          () =>
            resolve({
              text: 'YES',
              tool_call: null,
              usage: { input_tokens: 1, output_tokens: 1 },
              refused: false,
            }),
          ms,
        ),
      ),
  });

  it('the limits are the documented ones: thirty seconds for one model call, twenty for the page checks together', () => {
    expect(JUDGE_CALL_LIMIT_MS).toBe(30_000);
    expect(PAGE_CHECKS_LIMIT_MS).toBe(20_000);
  });

  it('a model that does not answer within the per-call limit gives no verdict', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const silent: ModelClient = { ref: 'fake/slow', complete: () => new Promise(() => undefined) };
    const caught = evaluateChecks(pageSaying(Promise.resolve('Your basket')), [{ judge: 'q' }], {
      goal: 'g',
      model: silent,
    }).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(JUDGE_CALL_LIMIT_MS);
    const error = await caught;
    expect(error).toBeInstanceOf(JudgeNoVerdictError);
    expect((error as Error).message).toBe(
      `${JUDGE_NO_VERDICT} fake/slow did not answer within 30 seconds. This is not a result about the site.`,
    );
  });

  it('a call past its limit is ended, not left running: its signal is aborted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const given: (AbortSignal | undefined)[] = [];
    const silent: ModelClient = {
      ref: 'fake/slow',
      complete: (request: ModelRequest) => {
        given.push(request.signal);
        return new Promise(() => undefined);
      },
    };
    const caught = evaluateChecks(pageSaying(Promise.resolve('Your basket')), [{ judge: 'q' }], {
      goal: 'g',
      model: silent,
    }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(JUDGE_CALL_LIMIT_MS - 1);
    expect(given).toHaveLength(1);
    expect(given[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await caught).toBeInstanceOf(JudgeNoVerdictError);
    expect(given[0]?.aborted).toBe(true);
  });

  it("the caller's per-call limit is the one used: a raised limit lets a slower model answer", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const page = pageSaying(Promise.resolve('Your basket'));
    // Two checks of 40 seconds each: past the default limit, inside a raised one.
    const raised = evaluateChecks(page, [{ judge: 'q' }, { judge: 'r' }], {
      goal: 'g',
      model: answersAfter(40_000),
      limits: { callMs: 45_000 },
    });
    await vi.advanceTimersByTimeAsync(80_000);
    expect((await raised).map((outcome) => outcome.passed)).toEqual([true, true]);

    const usual = evaluateChecks(page, [{ judge: 'q' }], { goal: 'g', model: answersAfter(40_000) }).then(
      () => null,
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(40_000);
    expect(String(await usual)).toContain('fake/slow did not answer within 30 seconds.');
  });

  it("a model call's time is its own: it does not use up the page checks' limit", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const work = evaluateChecks(
      pageSaying(Promise.resolve('Your basket')),
      [{ judge: 'q' }, { text_visible: 'basket' }],
      { goal: 'g', model: answersAfter(25_000) },
    );
    await vi.advanceTimersByTimeAsync(25_000);
    expect((await work).map((outcome) => outcome.passed)).toEqual([true, true]);
  });

  it('a page that hangs while a judge check reads it is a failed check, as it is for a page check', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const seen: ModelRequest[] = [];
    const willing: ModelClient = {
      ref: 'fake/x',
      async complete(req) {
        seen.push(req);
        return { text: 'YES', tool_call: null, usage: { input_tokens: 1, output_tokens: 1 }, refused: false };
      },
    };
    const work = evaluateChecks(pageSaying(new Promise(() => undefined)), [{ judge: 'q' }], {
      goal: 'g',
      model: willing,
    });
    await vi.advanceTimersByTimeAsync(PAGE_CHECKS_LIMIT_MS);
    expect(await work).toMatchObject([
      { passed: false, detail: 'The check could not run: the page checks took longer than 20 seconds.' },
    ]);
    expect(seen).toEqual([]);
  });

  it('a page check that hangs is still a failed check', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const work = evaluateChecks(pageSaying(new Promise(() => undefined)), [{ text_visible: 'Basket' }], {
      goal: 'g',
    });
    await vi.advanceTimersByTimeAsync(PAGE_CHECKS_LIMIT_MS);
    expect(await work).toMatchObject([
      { passed: false, detail: 'The check could not run: the page checks took longer than 20 seconds.' },
    ]);
  });

  it('the page checks share one limit: once it is used up, the rest fail at once, and an address check is still made', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const work = evaluateChecks(
      pageSaying(new Promise(() => undefined)),
      [{ text_visible: 'a' }, { text_visible: 'b' }, { url_contains: '/basket' }],
      { goal: 'g', limits: { pageMs: 3000 } },
    );
    // One limit for all of them: the second check does not get three seconds of its own.
    await vi.advanceTimersByTimeAsync(3000);
    expect(await work).toMatchObject([
      { passed: false, detail: 'The check could not run: the page checks took longer than 3 seconds.' },
      { passed: false, detail: 'The check could not run: the page checks took longer than 3 seconds.' },
      { passed: true },
    ]);
  });
});

describe('evaluateChecks', () => {
  it('returns one outcome per check, in order, and never throws on a closed page', async () => {
    const p = await open('none');
    const checks: SuccessCheck[] = [{ url_contains: '127.0.0.1' }, { text_visible: 'nope' }];
    const out = await evaluateChecks(p, checks, { goal: 'g' });
    expect(out.map((o) => o.passed)).toEqual([true, false]);
    expect(out.map((o) => o.check)).toEqual(checks);
    await p.close();
    // A page that cannot be read fails its checks, a judge check's too: the model is never asked.
    let asked = 0;
    const willing: ModelClient = {
      ref: 'fake/x',
      async complete() {
        asked++;
        return { text: 'YES', tool_call: null, usage: { input_tokens: 1, output_tokens: 1 }, refused: false };
      },
    };
    const closed = await evaluateChecks(
      p,
      [
        { text_visible: 'a' },
        { basket_has: { text: 'b' } },
        { element_visible: { name: 'c' } },
        { judge: 'q' },
      ],
      { goal: 'g', model: willing },
    );
    expect(closed).toHaveLength(4);
    expect(closed.every((o) => !o.passed)).toBe(true);
    expect(closed.map((o) => o.detail.startsWith('The check could not run:'))).toEqual([
      true,
      false,
      true,
      true,
    ]);
    expect(asked).toBe(0);
  });
});

describe('isFalseSuccess', () => {
  const pass = { check: { text_visible: 'a' }, passed: true, detail: '' };
  const fail = { check: { text_visible: 'b' }, passed: false, detail: '' };
  it('is true only for a success claim with a failed check', () => {
    expect(isFalseSuccess({ success: true, message: 'done' }, [pass, fail])).toBe(true);
    expect(isFalseSuccess({ success: true, message: 'done' }, [pass])).toBe(false);
    expect(isFalseSuccess({ success: true, message: 'done' }, [])).toBe(false);
    expect(isFalseSuccess({ success: false, message: 'no' }, [fail])).toBe(false);
    expect(isFalseSuccess(null, [fail])).toBe(false);
  });
});

describe('what shows a basket', () => {
  it('a heading or landmark whose whole text is a basket phrase', () => {
    for (const phrase of [
      'Your cart',
      'Basket',
      'Shopping bag',
      'Cart (2)',
      'Your basket (1 item)',
      'Mini basket',
      'My Bag',
      'Shopping Cart:',
    ]) {
      expect(isBasketPhrase(phrase), phrase).toBe(true);
    }
    for (const phrase of [
      'Canvas Tote Bag',
      'Bags',
      'Add to cart',
      'Cart totals and delivery',
      'Basketball',
      '',
    ]) {
      expect(isBasketPhrase(phrase), phrase).toBe(false);
    }
  });
  it('an address whose path names the basket as a whole segment', () => {
    for (const path of [
      '/cart',
      '/cart/',
      '/basket',
      '/en-gb/basket',
      '/checkout/cart/',
      '/cart.php',
      '/shopping-bag',
    ]) {
      expect(isBasketAddress(path), path).toBe(true);
    }
    for (const path of [
      '/products/canvas-tote-bag',
      '/collections/bags',
      '/basket-page',
      '/',
      '/cartography',
    ]) {
      expect(isBasketAddress(path), path).toBe(false);
    }
  });
});

describe('sizeMatches', () => {
  it('matches option values and variant segments, not words inside titles', () => {
    const jacket = { titles: ["Men's Jacket", 'L'], variants: ['L'], options: ['L'], quantity: 1 };
    expect(sizeMatches(jacket, 'S')).toBe(false);
    expect(sizeMatches(jacket, 'l')).toBe(true);
    const titled = { titles: ['Classic T-shirt - S / Blue'], options: [], quantity: 1 };
    expect(sizeMatches(titled, 's')).toBe(true);
    expect(sizeMatches({ titles: ["Men's Jacket - L"], options: [], quantity: 1 }, 'S')).toBe(false);
  });
  it('a Shopify basket holding a size L jacket does not satisfy size S', () => {
    const read = {
      source: 'shopify' as const,
      path: '/cart.js',
      total: 1,
      lines: [{ titles: ["Men's Jacket - L"], variants: ['L'], options: ['L'], quantity: 1 }],
    };
    expect(judgeBasket(read, { text: 'jacket', size: 'S' }).passed).toBe(false);
    expect(judgeBasket(read, { text: 'jacket', size: 'L' }).passed).toBe(true);
  });
});

describe('url_matches limits', () => {
  it('stops a catastrophic pattern quickly and fails the check', async () => {
    const p = await open('none', `/${'a'.repeat(40)}!`);
    const start = Date.now();
    const out = await one(p, { url_matches: '(a+)+$' });
    expect(Date.now() - start).toBeLessThan(2000);
    expect(out.passed).toBe(false);
    expect(out.detail).toContain('took too long');
    await p.close();
  });
  it('rejects an over-long pattern', async () => {
    const p = await open('none');
    const out = await one(p, { url_matches: 'a'.repeat(1001) });
    expect(out.passed).toBe(false);
    await p.close();
  });
});

describe('cart parsers', () => {
  it('rejects JSON of the wrong shape', () => {
    expect(parseShopifyCart({ nope: 1 })).toBeNull();
    expect(parseWooCart('x')).toBeNull();
  });
  it('reads every kind of line BigCommerce has, and counts a gift certificate as one', () => {
    const read = parseBigCommerceCarts(bigCommerce);
    expect(read?.lines.map((line) => [line.titles[0], line.quantity])).toEqual([
      ['Classic T-shirt', 2],
      ['Gift kit', 1],
      ['Pattern book', 1],
      ['£10 Gift Certificate', 1],
      ['Engraving', 3],
    ]);
    expect(read?.total).toBe(8);
  });
  it('does not count a part of a BigCommerce product beside the product it is in', () => {
    const cart = (physicalItems: unknown[]) => [{ lineItems: { physicalItems } }];
    const kit = { id: 'a', productId: 7, name: 'T-shirt kit', quantity: 1 };
    const part = { id: 'b', productId: 8, name: 'T-shirt', quantity: 1 };
    // The reference gives the parent as a number for one kind of line and as text for another.
    for (const parentId of [7, '7', 'a']) {
      expect(parseBigCommerceCarts(cart([kit, { ...part, parentId }]))?.total, String(parentId)).toBe(1);
    }
    // One that names no other line of the basket is a line like any other, and so is one that names itself.
    for (const parentId of [undefined, null, 0, '', 6, 8, 'b']) {
      expect(parseBigCommerceCarts(cart([kit, { ...part, parentId }]))?.total, String(parentId)).toBe(2);
    }
  });
  it('keeps two sizes of one BigCommerce product that each name their own product', () => {
    const line = (id: string) => ({ id, productId: 7, parentId: 7, name: 'T-shirt', quantity: 1 });
    const cart = [{ lineItems: { physicalItems: [line('a'), line('b')] } }];
    expect(parseBigCommerceCarts(cart)?.total).toBe(2);
  });
  it('an empty BigCommerce basket is one with no cart, or a cart with no lines', () => {
    const empty = { total: 0, lines: [] };
    expect(parseBigCommerceCarts([])).toEqual(empty);
    expect(parseBigCommerceCarts([{ lineItems: { physicalItems: [], digitalItems: [] } }])).toEqual(empty);
  });
  it('takes no other reply for a BigCommerce cart', () => {
    const others: unknown[] = [
      null,
      'x',
      1,
      {},
      { items: [] },
      { status: 404, title: 'Not found' },
      [1],
      [null],
      [{}],
    ];
    others.push([{ lineItems: null }], [{ lineItems: {} }], [{ lineItems: { physicalItems: 'none' } }]);
    others.push([bigCommerce[0], { title: 'Not a cart' }]);
    for (const reply of others) expect(parseBigCommerceCarts(reply), JSON.stringify(reply)).toBeNull();
  });
  it('decodes WooCommerce entities in names', () => {
    const parsed = parseWooCart({ items: [{ name: 'Fish &amp; Chips', quantity: 1, variation: [] }] });
    expect(parsed?.lines[0]?.titles).toEqual(['Fish & Chips']);
  });
  it('judgeBasket treats quantity as at least', () => {
    const read = {
      source: 'shopify' as const,
      path: '/cart.js',
      total: 2,
      lines: [{ titles: ['Hat'], options: [], quantity: 2 }],
    };
    expect(judgeBasket(read, { text: 'hat', quantity: 2 }).passed).toBe(true);
    expect(judgeBasket(read, { text: 'hat', quantity: 3 }).passed).toBe(false);
  });
});
