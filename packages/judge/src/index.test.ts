import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ModelClient, ModelRequest, ModelResponse, SuccessCheck } from '@agentrypoint/spec';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  evaluateChecks,
  isFalseSuccess,
  judgeBasket,
  parseShopifyCart,
  parseWooCart,
  sizeMatches,
} from './index.ts';

type Cart = 'shopify' | 'woocommerce' | 'none' | 'empty';

const PAGE = `<!doctype html><title>Fixture shop</title><body>
<h1>Welcome to the Shop</h1>
<button>Add to basket</button>
<button aria-label="Open menu">&#9776;</button>
<a href="/cart">View basket</a>
<p>Free delivery over £50</p>
<p style="display:none">Secret hidden text</p>
<p>Medium T-shirt £15</p>`;

const BASKET_PAGE = `<!doctype html><title>Basket</title><body><h1>Your basket</h1>
<p>Medium T-shirt</p><p>Size M</p><p>Men's Jacket</p><p>Size L</p>`;
const REGION_PAGE = `<!doctype html><title>Product</title><body><h1>Medium T-shirt</h1>
<section aria-label="Mini basket"><p>Medium T-shirt</p><p>Size M</p></section>`;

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

const servers: Server[] = [];
async function serve(cart: Cart): Promise<string> {
  const server = createServer((req, res) => {
    const url = req.url ?? '/';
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
    if (url === '/cart.js' || url.startsWith('/wp-json')) return send('text/html', '<h1>Not found</h1>', 404);
    if (url === '/basket-page') return send('text/html; charset=utf-8', BASKET_PAGE);
    if (url === '/region') return send('text/html; charset=utf-8', REGION_PAGE);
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
    const p = await open('none', '/basket-page');
    const ok = await one(p, { basket_has: { text: 'Medium T-shirt', size: 'M' } });
    expect(ok.passed).toBe(true);
    expect(ok.detail).toContain('visible page');
    expect(ok.detail).toContain("not from the store's basket data");
    expect((await one(p, { basket_has: { text: 'Hat' } })).passed).toBe(false);
    expect((await one(p, { basket_has: { text: 'Medium T-shirt', quantity: 2 } })).passed).toBe(false);
    await p.close();
  });
  it("text fallback does not take size S for the apostrophe-s in Men's Jacket", async () => {
    const p = await open('none', '/basket-page');
    expect((await one(p, { basket_has: { text: "Men's Jacket", size: 'S' } })).passed).toBe(false);
    expect((await one(p, { basket_has: { text: "Men's Jacket", size: 'L' } })).passed).toBe(true);
    await p.close();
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

  it('fails with "needs a model" when there is none', async () => {
    const p = await open('none');
    const out = await one(p, { judge: 'Is there a basket?' });
    expect(out).toMatchObject({ passed: false, detail: 'needs a model' });
    await p.close();
  });
  it('passes on yes, fails on no, unclear, refusal and error', async () => {
    const p = await open('none');
    const seen: ModelRequest[] = [];
    expect((await one(p, { judge: 'Is there a basket?' }, model({ text: 'YES' }, seen))).passed).toBe(true);
    expect(seen[0]?.messages[0]?.content).toContain('Welcome to the Shop');
    expect(seen[0]?.messages[0]?.content).toContain('Buy a medium T-shirt');
    expect((await one(p, { judge: 'q' }, model({ text: 'No.' }))).passed).toBe(false);
    expect((await one(p, { judge: 'q' }, model({ text: 'Maybe' }))).passed).toBe(false);
    expect((await one(p, { judge: 'q' }, model({ refused: true }))).passed).toBe(false);
    const broken: ModelClient = {
      ref: 'x/y',
      complete: () => Promise.reject(new Error('boom')),
    };
    const err = await one(p, { judge: 'q' }, broken);
    expect(err.passed).toBe(false);
    expect(err.detail).toContain('boom');
    await p.close();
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
    const closed = await evaluateChecks(
      p,
      [{ text_visible: 'a' }, { basket_has: { text: 'b' } }, { judge: 'q' }],
      { goal: 'g' },
    );
    expect(closed).toHaveLength(3);
    expect(closed.every((o) => !o.passed)).toBe(true);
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
