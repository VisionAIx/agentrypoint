import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { CheckOutcome, SuccessCheck } from '@agentrypoint/spec';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateChecks, isBasketAddress, isBasketPhrase, isFalseSuccess, judgeBasket } from './index.ts';

/** A header, a footer and nothing that names a basket, as shops wrap every page. */
const page = (body: string): string =>
  `<!doctype html><meta charset="utf-8"><title>Shop</title><body><nav><ul><li><a href="/">Home</a></li><li><a href="/cart">Cart</a></li></ul></nav>${body}<footer><h4>Get in touch</h4><p>Phone: 440 123456</p></footer>`;

/** A table with a price column and a link that removes the row, under headings that name no basket. */
const table = (rows: string, total = ''): string =>
  page(`<div><h2>Products</h2><table><thead><tr><th>Pic</th><th>Title</th><th>Price</th><th>x</th></tr></thead>
<tbody>${rows}</tbody></table></div><div><h2>Total</h2><h3>${total}</h3><button>Place Order</button></div>`);
const PHONE =
  '<tr><td><img alt=""></td><td>Samsung galaxy s6</td><td>360</td><td><a href="#">Delete</a></td></tr>';

const RECOMMENDED = `<h2>You may also like</h2><div class="recs">
<div class="card"><a href="/p/1">Linen Shirt</a><p>£40.00</p><input type="number" name="quantity" value="1"><button>Add to basket</button></div>
<div class="card"><a href="/p/2">Wool Hat</a><p>£15.00</p><input type="number" name="quantity" value="1"><button>Add to basket</button></div></div>`;
const LINE = (name: string, price: string, quantity: number): string =>
  `<div class="line"><div class="info"><a href="/p/9">${name}</a><p>${price}</p></div>
<div class="set"><label for="q-${quantity}">Qty</label><input id="q-${quantity}" type="number" value="${quantity}"><button aria-label="Remove ${name}">&#128465;</button></div></div>`;

const PAGES: Record<string, string> = {
  '/table/cart.html': table(PHONE, '360'),
  '/table-two/cart.html': table(PHONE + PHONE, '720'),
  '/table-empty/cart.html': table(''),
  // The table's own columns say how many, and the control that removes a row has no name.
  '/columns/view_cart':
    page(`<section><table><thead><tr><td>Item</td><td>Description</td><td>Price</td><td>Quantity</td><td>Total</td><td></td></tr></thead>
<tbody><tr><td><img alt=""></td><td><h4><a href="/p/1">Blue Top</a></h4><p>Women &gt; Tops</p></td><td>Rs. 500</td><td><button disabled>3</button></td><td>Rs. 1500</td><td><a href="#"><i></i></a></td></tr></tbody></table></section>`),
  '/blocks/cart':
    page(`<main><h1>Your cart</h1>${LINE('Canvas Tote', '£20.00', 2)}${LINE('Wool Socks', '£5.00', 1)}
<p>Subtotal: £45.00</p><a href="/checkout">Checkout</a>${RECOMMENDED}</main>`),
  '/one/cart': page(
    `<main><h1>Your cart</h1>${LINE('Canvas Tote', '£20.00', 1)}<p>Subtotal: £20.00</p>${RECOMMENDED}</main>`,
  ),
  '/emptied/cart': page(`<main><h1>Your cart</h1><p>Your cart is currently empty.</p>${RECOMMENDED}</main>`),
  '/no-items/cart': page(
    '<main><h1>Shopping Cart</h1><p>You have no items in your shopping cart.</p></main>',
  ),
  // Nothing says the basket is empty, and nothing on the page is held in it.
  '/recommended/cart': page(`<main><h1>Your cart</h1>${RECOMMENDED}</main>`),
  '/saved/cart': page(`<main><h1>Your cart</h1><h2>Saved for later</h2><ul>
<li><a href="/p/3">Rain Coat</a><p>£80.00</p><button>Remove</button><button>Move to basket</button></li></ul></main>`),
  '/totals/cart':
    page(`<main><h1>Your cart</h1><table><tr><th>Subtotal</th><td>£0.00</td></tr><tr><th>Shipping</th><td>£5.00</td></tr></table>
<label>Promo code <input name="coupon"></label><button>Apply</button></main>`),
  '/warenkorb': page(`<main><h1>Ihr Warenkorb</h1><ul><li><a href="/p/1">Leinentasche</a><p>20,00 €</p>
<label>Menge <input name="menge" value="1"></label><button>Entfernen</button></li></ul></main>`),
  '/product': page('<main><h1>Canvas Tote</h1><p>£20.00</p><button>Add to basket</button></main>'),
};

let server: Server;
let browser: Browser;
let base = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    const body = PAGES[req.url ?? ''];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(body ?? 'Not found');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser.close();
  server.closeAllConnections();
  server.close();
});

async function judged(path: string, basket: { text?: string; size?: string; quantity?: number }) {
  const live = await browser.newPage();
  try {
    await live.goto(base + path);
    const check: SuccessCheck = { basket_has: basket };
    const [outcome] = await evaluateChecks(live, [check], { goal: 'Add any product to the basket' });
    return outcome as CheckOutcome;
  } finally {
    await live.close();
  }
}

describe('a basket shown on the page, with no product asked for', () => {
  it.each([
    ['/table/cart.html', 1],
    ['/table-two/cart.html', 2],
    ['/columns/view_cart', 3],
    ['/blocks/cart', 3],
    ['/one/cart', 1],
    ['/warenkorb', 1],
  ])('counts what %s holds: %i', async (path, held) => {
    const enough = await judged(path, { quantity: held });
    expect(enough.passed, enough.detail).toBe(true);
    expect(enough.detail).toContain("not from the store's basket data");
    expect((await judged(path, { quantity: held + 1 })).passed).toBe(false);
  });

  it.each(['/emptied/cart', '/no-items/cart'])('says %s is empty', async (path) => {
    const out = await judged(path, { quantity: 1 });
    expect(out).toMatchObject({ passed: false });
    expect(out.detail).toContain('the basket is empty');
    expect(out.unread).toBeUndefined();
  });

  it.each(['/table-empty/cart.html', '/recommended/cart', '/saved/cart', '/totals/cart', '/product'])(
    'does not take what %s shows for a basket that holds something, and says it could not be read',
    async (path) => {
      const out = await judged(path, { quantity: 1 });
      expect(out, out.detail).toMatchObject({ passed: false, unread: true });
      expect(out.detail).toContain('The basket could not be read');
    },
  );

  it('fails a count the page shows is too low, and leaves open one it does not show', async () => {
    // Each line has its own quantity: three is what the basket holds.
    expect((await judged('/blocks/cart', { quantity: 50 })).unread).toBeUndefined();
    // No quantity is shown: there is one line, of nobody knows how many.
    expect(await judged('/table/cart.html', { quantity: 2 })).toMatchObject({ passed: false, unread: true });
  });
});

describe('a quantity of one product', () => {
  it('is read from its own line', async () => {
    expect((await judged('/blocks/cart', { text: 'Canvas Tote', quantity: 2 })).passed).toBe(true);
    const short = await judged('/blocks/cart', { text: 'Wool Socks', quantity: 2 });
    expect(short.passed).toBe(false);
    expect(short.unread).toBeUndefined();
  });

  it('is not added up over two views of one basket: an open mini basket beside the basket page', () => {
    const view = { text: 'Canvas Tote', items: [], lines: [{ text: 'Canvas Tote £20.00', quantity: 1 }] };
    const read: Parameters<typeof judgeBasket>[0] = {
      source: 'text',
      context: 'address',
      regions: [view, view],
    };
    for (const want of [{ quantity: 2 }, { text: 'Canvas Tote', quantity: 2 }])
      expect(judgeBasket(read, want)).toMatchObject({ passed: false });
  });
});

describe('a page built to be slow to read', () => {
  it('is read in a time that does not grow with the square of its controls', async () => {
    const live = await browser.newPage();
    const many = '<div><p><button>Remove</button></p></div>'.repeat(6000);
    await live.goto(`${base}/one/cart`);
    await live.evaluate(
      (html) => document.querySelector('main')?.insertAdjacentHTML('beforeend', html),
      many,
    );
    const began = performance.now();
    await evaluateChecks(live, [{ basket_has: { quantity: 1 } }], { goal: 'x' });
    expect(performance.now() - began).toBeLessThan(5000);
    await live.close();
  });
});

describe('a basket nobody could read', () => {
  const read: Parameters<typeof judgeBasket>[0] = { source: 'text', context: null, regions: [] };

  it('is marked so, whatever was asked for', () => {
    for (const want of [{}, { quantity: 1 }, { text: 'Tote' }])
      expect(judgeBasket(read, want)).toMatchObject({ passed: false, unread: true });
  });

  it("does not make the agent's claim false", () => {
    const claim = { success: true, message: 'Done.' };
    const check: SuccessCheck = { basket_has: { quantity: 1 } };
    const unread: CheckOutcome = { check, passed: false, detail: 'x', unread: true };
    expect(isFalseSuccess(claim, [unread])).toBe(false);
    expect(
      isFalseSuccess(claim, [unread, { check: { url_contains: '/a' }, passed: false, detail: 'x' }]),
    ).toBe(true);
  });
});

describe('the names of a basket', () => {
  it.each([
    'Ihr Warenkorb',
    'Votre panier',
    'Mon panier (2)',
    'Tu carrito',
    'Il tuo carrello',
    'Winkelwagen',
    'Your cart',
  ])('knows the heading %s', (text) => expect(isBasketPhrase(text)).toBe(true));
  it.each(['/view_cart', '/de/warenkorb', '/panier', '/carrito/', '/my-basket', '/cart.html'])(
    'knows the address %s',
    (path) => expect(isBasketAddress(path)).toBe(true),
  );
  it.each(['/products/cart-cover', '/panier-de-basket', '/korbstuhl', '/overview'])(
    'does not take %s for one',
    (path) => expect(isBasketAddress(path)).toBe(false),
  );
});
