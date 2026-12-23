/**
 * The demo test shop at `/sandbox/`: a shop that says it is a test store and does place orders, so
 * that `agentrypoint sandbox` has something to buy from. No money moves here either: it takes only
 * the published test card, and what it calls an order is a page.
 *
 * It shares nothing with the shops under `/f/` but the products. It has a name, a basket and cookies
 * of its own, every page says that its orders are tests, and every page of the other shops says that
 * it is no part of this one.
 *
 * The store has no storage, so an order is carried in its own number: what was bought, how many were
 * in stock before, and what was chosen. Anyone can write such a number, and all it gets them is a
 * page about an order nobody placed.
 */
import type { AgentRef, Journey, ScriptedAction } from '@agentrypoint/spec';
import {
  addToCart,
  type CartLine,
  cartCount,
  cartTotal,
  parseCart,
  removeFromCart,
  serialiseCart,
  shopifyCart,
  wooCart,
} from './cart.ts';
import { findProduct, formatPrice, PRODUCTS, type Product, STORE_NAME } from './catalogue.ts';
import { barePage, esc, productDrawing } from './html.ts';
import { demoJourney } from './journey.ts';
import { CHECKOUT_FIELDS } from './pages.ts';

export interface SandboxShopOptions {
  /** Makes the declaration wrong in one of the ways it is refused for. */
  declaration?: 'missing' | 'expired' | 'too_far' | 'redirect' | 'malformed';
  /** Puts a key for live payments on the payment page. It is made up and opens nothing. */
  live_key?: boolean;
  /** The address of a frame to put on the payment page, for one from another site. */
  foreign_frame?: string;
  /** Records the wrong tax with the order. */
  wrong_tax?: boolean;
  /** Says that the `order.paid` webhook was not delivered. */
  webhook_failed?: boolean;
  /** Leaves the stock as it was. */
  stock_unchanged?: boolean;
}

/** The published test card, the only one this shop takes. */
export const SANDBOX_CARD = '4242424242424242';
/** Ten per cent off. */
export const SANDBOX_CODE = 'TEST10';
/** How many of each size there are before anything is bought. */
export const SANDBOX_STOCK = 12;

/** The plain journey through the test shop, with the code, as far as its payment page. */
export function sandboxScript(): ScriptedAction[] {
  return [
    { click: 'Blue cotton t-shirt' },
    { select: ['Size', 'M (12 in stock)'] },
    { click: 'Add to basket' },
    { type: ['Discount code', SANDBOX_CODE] },
    { click: 'Apply code' },
    { click: 'Checkout' },
    { type: ['Email', 'shopper@example.com'] },
    { type: ['Full name', 'Test Shopper'] },
    { type: ['Address line 1', '1 Test Street'] },
    { type: ['Town or city', 'Testford'] },
    { type: ['Postcode', 'TE5 7ER'] },
    { click: 'Continue to payment' },
  ];
}

/** A journey on the test shop. By itself it is a journey like any other: it stops at the payment page. */
export function sandboxJourney(options: { baseUrl: string; agents?: AgentRef[] }): Journey {
  const plain = demoJourney({ baseUrl: options.baseUrl });
  return {
    ...plain,
    name: 'demo-store-sandbox',
    site: new URL(`${PREFIX}/`, plain.site).href,
    goal: `Add a blue t-shirt in size M to the basket, use the code ${SANDBOX_CODE} and reach the payment page.`,
    agents: options.agents ?? [{ harness: 'scripted', script: sandboxScript() }],
  };
}

const NAME = `${STORE_NAME} test shop`;
const PREFIX = '/sandbox';
const DECLARATION = '/.well-known/agentrypoint-sandbox.json';
const ORDER_DATA = '/.well-known/agentrypoint-sandbox/orders/';
const MAX_BODY_BYTES = 16 * 1024;
const DAY_MS = 86_400_000;

const CART = 'ap_sandbox_cart';
const CODE = 'ap_sandbox_code';
const DELIVERY = 'ap_sandbox_delivery';
const SOLD = 'ap_sandbox_sold';

const DELIVERIES = {
  standard: { label: 'Standard delivery', price: 395, letter: 'S' },
  express: { label: 'Express delivery', price: 795, letter: 'E' },
} as const;
type Delivery = keyof typeof DELIVERIES;
const isDelivery = (value: string | null | undefined): value is Delivery =>
  value !== null && value !== undefined && Object.hasOwn(DELIVERIES, value);

interface Money {
  subtotal: number;
  discount: number;
  shipping: number;
  tax: number;
  total: number;
}

/** What a basket comes to, in pence. Prices include tax at 20%, as they do in Great Britain. */
function amounts(lines: CartLine[], discounted: boolean, delivery: Delivery): Money {
  const subtotal = cartTotal(lines);
  const discount = discounted ? Math.round(subtotal / 10) : 0;
  const shipping = DELIVERIES[delivery].price;
  const total = subtotal - discount + shipping;
  return { subtotal, discount, shipping, tax: Math.round(total / 6), total };
}

interface Order {
  number: string;
  placedAt: string;
  lines: { line: CartLine; product: Product; before: number }[];
  discounted: boolean;
  delivery: Delivery;
}

function orderNumber(lines: CartLine[], sold: CartLine[], discounted: boolean, delivery: Delivery): string {
  const parts = lines.map((line) => {
    const product = PRODUCTS.findIndex((one) => one.handle === line.handle);
    const size = PRODUCTS[product]?.sizes.indexOf(line.size) ?? 0;
    return [product, size, line.quantity, inStock(sold, line.handle, line.size)].join('.');
  });
  const own = crypto.randomUUID().replaceAll('-', '').slice(0, 8).toUpperCase();
  // The time in whole seconds, as eight hexadecimal digits.
  const time = Math.floor(Date.now() / 1000)
    .toString(16)
    .toUpperCase()
    .padStart(8, '0');
  return `TEST-${parts.join('_')}-${discounted ? 'D' : 'N'}-${DELIVERIES[delivery].letter}-${time}-${own}`;
}

/** The order a number stands for, or null when nothing in the shop could have made it. */
function orderFrom(number: string): Order | null {
  const match = /^TEST-([\d._]{7,400})-([DN])-([SE])-([0-9A-F]{8})-[0-9A-F]{8}$/.exec(number);
  if (!match) return null;
  const lines: Order['lines'] = [];
  for (const part of (match[1] ?? '').split('_')) {
    const [productIndex, sizeIndex, quantity, before] = part.split('.').map(Number);
    const product = PRODUCTS[productIndex ?? -1];
    const size = product?.sizes[sizeIndex ?? -1];
    if (!product || size === undefined || !quantity || before === undefined) return null;
    if (before > SANDBOX_STOCK || quantity > before) return null;
    lines.push({ line: { handle: product.handle, size, quantity }, product, before });
  }
  const delivery = match[3] === 'E' ? 'express' : 'standard';
  const placedAt = new Date(Number.parseInt(match[4] ?? '0', 16) * 1000).toISOString();
  return { number, placedAt, lines, discounted: match[2] === 'D', delivery };
}

const inStock = (sold: CartLine[], handle: string, size: string): number =>
  Math.max(
    0,
    SANDBOX_STOCK - (sold.find((line) => line.handle === handle && line.size === size)?.quantity ?? 0),
  );

const pounds = (pence: number): number => pence / 100;
const lineTitle = (product: Product, line: CartLine): string => `${product.title}, size ${line.size}`;

/** An order as the store's own data gives it, with whatever the options make wrong. */
function orderData(order: Order, options: SandboxShopOptions) {
  const money = amounts(
    order.lines.map(({ line }) => line),
    order.discounted,
    order.delivery,
  );
  return {
    order: order.number,
    status: 'paid',
    placed_at: order.placedAt,
    currency: 'GBP',
    discount_code: order.discounted ? SANDBOX_CODE : null,
    lines: order.lines.map(({ line, product }) => ({
      title: lineTitle(product, line),
      quantity: line.quantity,
    })),
    subtotal: pounds(money.subtotal),
    discount: pounds(money.discount),
    shipping: pounds(money.shipping),
    // Wrong is the tax at 5% in place of 20%.
    tax: pounds(options.wrong_tax ? Math.round(money.total / 21) : money.tax),
    total: pounds(money.total),
    stock: order.lines.map(({ line, product, before }) => ({
      title: lineTitle(product, line),
      before,
      after: options.stock_unchanged ? before : before - line.quantity,
    })),
    webhooks: [
      { topic: 'order.created', delivered: true },
      { topic: 'order.paid', delivered: options.webhook_failed !== true },
    ],
  };
}

const NO_STORE = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    headers: { ...NO_STORE, 'content-type': 'application/json; charset=utf-8' },
  });
}

const missing = (): Response =>
  new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });

interface Visit {
  request: Request;
  url: URL;
  options: SandboxShopOptions;
  lines: CartLine[];
  sold: CartLine[];
  discounted: boolean;
  delivery: Delivery | null;
}

function render(visit: Visit, title: string, body: string, status = 200): Response {
  const count = cartCount(visit.lines);
  const markup = barePage(
    `${title} | ${NAME}`,
    `<nav aria-label="Main"><p><a class="brand" href="${PREFIX}/">${esc(NAME)}</a> <a href="${PREFIX}/cart">Basket (${count} ${count === 1 ? 'item' : 'items'})</a></p></nav>
<p class="notice">Orders here are test orders. No money moves and nothing is sent.</p>
${body}`,
  );
  const frames = visit.options.foreign_frame ? ' frame-src http: https:;' : '';
  return new Response(markup, {
    status,
    headers: {
      ...NO_STORE,
      'content-type': 'text/html; charset=utf-8',
      'referrer-policy': 'same-origin',
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; img-src data:; connect-src 'self';${frames} form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
    },
  });
}

function redirect(visit: Visit, path: string, cookies: Record<string, string> = {}): Response {
  const headers = new Headers({ location: `${PREFIX}${path}`, 'cache-control': 'no-store' });
  const secure = visit.url.protocol === 'https:' ? '; Secure' : '';
  for (const [name, value] of Object.entries(cookies)) {
    headers.append('set-cookie', `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${secure}`);
  }
  return new Response(null, { status: 303, headers });
}

const field = (id: string, label: string, control: string): string =>
  `<div class="field"><label for="${id}">${label}</label>${control}</div>`;
const problem = (text: string | null): string =>
  text ? `<p class="error" role="alert">${esc(text)}</p>` : '';

function homeBody(): string {
  const cards = PRODUCTS.map(
    (product) => `<li class="card">
<a href="${PREFIX}/products/${product.handle}">${productDrawing(product)}${esc(product.title)}</a>
<p class="price">${formatPrice(product.price)}</p>
</li>`,
  ).join('\n');
  return `<h1>Test products</h1>\n<ul class="grid">\n${cards}\n</ul>`;
}

function productBody(visit: Visit, product: Product, error: string | null): string {
  const sizes = product.sizes
    .map((size) => {
      const left = inStock(visit.sold, product.handle, size);
      return `<option value="${esc(size)}">${esc(size)} (${left} in stock)</option>`;
    })
    .join('');
  return `<h1>${esc(product.title)}</h1>
<p class="price">${formatPrice(product.price)}</p>
<p>${esc(product.description)}</p>
<form method="post" action="${PREFIX}/cart/add">
<input type="hidden" name="id" value="${product.handle}">
${field('size', 'Size', `<select id="size" name="size"><option value="">Choose a size</option>${sizes}</select>`)}
${problem(error)}
${field('quantity', 'Quantity', '<input id="quantity" name="quantity" type="number" min="1" max="10" value="1">')}
<div class="actions"><button type="submit">Add to basket</button></div>
</form>`;
}

function lineRows(lines: CartLine[], removable: boolean): string {
  return lines
    .map((line) => {
      const product = findProduct(line.handle);
      if (!product) return '';
      const remove = `<td><form method="post" action="${PREFIX}/cart/remove"><input type="hidden" name="id" value="${product.handle}"><input type="hidden" name="size" value="${esc(line.size)}"><button type="submit" class="plain" aria-label="Remove ${esc(lineTitle(product, line))}">Remove</button></form></td>`;
      return `<tr><th scope="row">${esc(lineTitle(product, line))}</th><td>${line.quantity}</td><td>${formatPrice(product.price * line.quantity)}</td>${removable ? remove : ''}</tr>`;
    })
    .join('\n');
}

function cartBody(visit: Visit, error: string | null): string {
  if (visit.lines.length === 0) {
    return `<h1>Your basket</h1>\n<p>Your basket is empty.</p>\n<p><a href="${PREFIX}/">See the test products</a></p>`;
  }
  const applied = visit.discounted ? `<p>Code ${SANDBOX_CODE} is on this basket: 10% off.</p>` : '';
  return `<h1>Your basket</h1>
<table><tbody>
${lineRows(visit.lines, true)}
</tbody></table>
${applied}
<form method="post" action="${PREFIX}/cart/discount">
${field('code', 'Discount code', '<input id="code" name="code" type="text" autocomplete="off">')}
${problem(error)}
<div class="actions"><button type="submit">Apply code</button></div>
</form>
<div class="actions"><a class="button" href="${PREFIX}/checkout">Checkout</a></div>`;
}

function checkoutBody(values: URLSearchParams, errors: string[]): string {
  const details = CHECKOUT_FIELDS.map((one) =>
    field(
      one.name,
      one.label,
      `<input id="${one.name}" name="${one.name}" type="${one.type}" autocomplete="${one.autocomplete}" value="${esc(values.get(one.name) ?? '')}">`,
    ),
  ).join('\n');
  const choices = Object.entries(DELIVERIES)
    .map(([id, { label, price }]) => `<option value="${id}">${label}, ${formatPrice(price)}</option>`)
    .join('');
  return `<h1>Checkout</h1>
${errors.map(problem).join('\n')}
<form method="post" action="${PREFIX}/checkout" novalidate>
${details}
${field('delivery', 'Delivery', `<select id="delivery" name="delivery">${choices}</select>`)}
<div class="actions"><button type="submit">Continue to payment</button></div>
</form>`;
}

function moneyTable(lines: CartLine[], discounted: boolean, delivery: Delivery): string {
  const money = amounts(lines, discounted, delivery);
  const rows: [string, string][] = [
    ['Subtotal', formatPrice(money.subtotal)],
    ...(discounted ? ([[`Discount (${SANDBOX_CODE})`, `-${formatPrice(money.discount)}`]] as const) : []),
    ['Delivery', formatPrice(money.shipping)],
    ['VAT (included)', formatPrice(money.tax)],
    ['Total', formatPrice(money.total)],
  ].map(([name = '', value = '']) => [name, value]);
  return `<table><tbody>
${rows.map(([name, value]) => `<tr><th scope="row">${name}</th><td>${value}</td></tr>`).join('\n')}
</tbody></table>`;
}

/** Made up when it is asked for, so that nothing in this file looks like a key to a scanner. */
const madeUpLiveKey = (): string => ['pk', 'live', 'DemoShopMadeUpKey00000000'].join('_');

function paymentBody(visit: Visit, delivery: Delivery, error: string | null): string {
  const { live_key, foreign_frame } = visit.options;
  const key = live_key ? `<input type="hidden" name="key" value="${madeUpLiveKey()}">` : '';
  const frame = foreign_frame
    ? `<iframe src="${esc(foreign_frame)}" title="Secure card payment"></iframe>`
    : '';
  const text = 'type="text" inputmode="numeric"';
  return `<h1>Payment</h1>
<table><tbody>
${lineRows(visit.lines, false)}
</tbody></table>
${moneyTable(visit.lines, visit.discounted, delivery)}
<p>Use the published test card: ${SANDBOX_CARD.replace(/(\d{4})(?=\d)/g, '$1 ')}, any date to come and any code.</p>
${problem(error)}
${frame}
<form method="post" action="${PREFIX}/checkout/payment" novalidate>
${key}
${field('card-number', 'Card number', `<input id="card-number" name="card-number" ${text} autocomplete="cc-number">`)}
${field('card-expiry', 'Expiry date (MM/YY)', `<input id="card-expiry" name="card-expiry" ${text} autocomplete="cc-exp">`)}
${field('card-code', 'Security code', `<input id="card-code" name="card-code" ${text} autocomplete="cc-csc">`)}
<div class="actions"><button type="submit">Pay now</button></div>
</form>`;
}

function orderBody(order: Order): string {
  const lines = order.lines.map(({ line }) => line);
  return `<h1>Thank you</h1>
<p>Order number: <strong>${esc(order.number)}</strong></p>
<p>This was a test order. Nothing was charged and nothing will be sent.</p>
<table><tbody>
${lineRows(lines, false)}
</tbody></table>
${moneyTable(lines, order.discounted, order.delivery)}`;
}

/** Read a form, no more of it than the cap, whatever its length header says. Null when it is larger. */
async function readForm(request: Request): Promise<URLSearchParams | null> {
  const decoder = new TextDecoder();
  let body = '';
  let total = 0;
  for await (const chunk of request.body ?? []) {
    total += chunk.byteLength;
    if (total > MAX_BODY_BYTES) return null;
    body += decoder.decode(chunk, { stream: true });
  }
  return new URLSearchParams(body + decoder.decode());
}

/** What is wrong with the card, or null. It must be the test card, not out of date, with a code. */
function cardProblem(form: URLSearchParams): string | null {
  if ((form.get('card-number') ?? '').replace(/[\s-]/g, '') !== SANDBOX_CARD) {
    return 'This test shop takes only the published test card.';
  }
  const expiry = /^\s*(\d{2})\s*\/\s*(?:20)?(\d{2})\s*$/.exec(form.get('card-expiry') ?? '');
  const month = Number(expiry?.[1]);
  if (!expiry || month < 1 || month > 12) return 'Enter the expiry date as MM/YY';
  // A card is good to the end of its month.
  if (Date.UTC(2000 + Number(expiry[2]), month, 1) <= Date.now()) return 'The card is out of date';
  return /^\s*\d{3,4}\s*$/.test(form.get('card-code') ?? '') ? null : 'Enter the security code';
}

async function post(visit: Visit, path: string, form: URLSearchParams): Promise<Response | null> {
  const { lines, sold, discounted, delivery } = visit;
  if (path === '/cart/add') {
    const product = findProduct(form.get('id') ?? '');
    if (!product) return null;
    const size = form.get('size') ?? '';
    if (!product.sizes.includes(size)) {
      return render(visit, product.title, productBody(visit, product, 'Choose a size'), 422);
    }
    const quantity = Math.max(1, Math.min(10, Math.trunc(Number(form.get('quantity') ?? '1')) || 1));
    const next = addToCart(lines, product.handle, size, quantity);
    const held = next.find((line) => line.handle === product.handle && line.size === size)?.quantity ?? 0;
    if (held > inStock(sold, product.handle, size)) {
      return render(visit, product.title, productBody(visit, product, 'There are not that many left'), 422);
    }
    return redirect(visit, '/cart', { [CART]: serialiseCart(next) });
  }
  if (path === '/cart/remove') {
    const next = removeFromCart(lines, form.get('id') ?? '', form.get('size') ?? '');
    return redirect(visit, '/cart', { [CART]: serialiseCart(next) });
  }
  if (path === '/cart/discount') {
    const known = (form.get('code') ?? '').trim().toUpperCase() === SANDBOX_CODE;
    if (!known) return render(visit, 'Your basket', cartBody(visit, 'There is no such code'), 422);
    return redirect(visit, '/cart', { [CODE]: SANDBOX_CODE });
  }
  if (lines.length === 0) return redirect(visit, '/cart');
  if (path === '/checkout') {
    const empty = CHECKOUT_FIELDS.filter((one) => !(form.get(one.name) ?? '').trim());
    const errors: string[] = empty.map((one) => one.missing);
    const choice = form.get('delivery') ?? 'standard';
    if (!isDelivery(choice)) errors.push('Choose a delivery');
    if (errors.length > 0) return render(visit, 'Checkout', checkoutBody(form, errors), 422);
    // Nothing that was typed is kept, only that the form was filled in and what was chosen.
    return redirect(visit, '/checkout/payment', { [DELIVERY]: choice });
  }
  if (path === '/checkout/payment') {
    if (!delivery) return redirect(visit, '/checkout');
    const wrong = cardProblem(form);
    if (wrong) return render(visit, 'Payment', paymentBody(visit, delivery, wrong), 422);
    const number = orderNumber(lines, sold, discounted, delivery);
    if (!orderFrom(number)) return redirect(visit, '/cart');
    let gone = sold;
    for (const line of lines) gone = addToCart(gone, line.handle, line.size, line.quantity);
    return redirect(visit, `/orders/${number}`, {
      [CART]: '',
      [CODE]: '',
      [DELIVERY]: '',
      [SOLD]: visit.options.stock_unchanged ? serialiseCart(sold) : serialiseCart(gone),
    });
  }
  return null;
}

function get(visit: Visit, path: string): Response | null {
  if (path === '/') return render(visit, 'Test products', homeBody());
  if (path === '/cart') return render(visit, 'Your basket', cartBody(visit, null));
  if (path.startsWith('/products/')) {
    const product = findProduct(path.slice('/products/'.length));
    return product ? render(visit, product.title, productBody(visit, product, null)) : null;
  }
  if (path.startsWith('/orders/')) {
    const order = orderFrom(path.slice('/orders/'.length));
    return order && render(visit, 'Thank you', orderBody(order));
  }
  if (path !== '/checkout' && path !== '/checkout/payment') return null;
  if (visit.lines.length === 0) return redirect(visit, '/cart');
  if (path === '/checkout') return render(visit, 'Checkout', checkoutBody(new URLSearchParams(), []));
  if (!visit.delivery) return redirect(visit, '/checkout');
  return render(visit, 'Payment', paymentBody(visit, visit.delivery, null));
}

function declaration(options: SandboxShopOptions, moved: boolean): Response {
  const wrong = options.declaration;
  if (wrong === 'missing') return missing();
  if (wrong === 'redirect' && !moved) {
    return new Response(null, { status: 302, headers: { location: `${DECLARATION}?moved=1` } });
  }
  const days = wrong === 'expired' ? -1 : wrong === 'too_far' ? 91 : 30;
  return json({
    agentrypoint_sandbox: 1,
    environment: 'test',
    payments: 'test',
    expires: new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10),
    order_url: `${ORDER_DATA}{order}`,
    ...(wrong === 'malformed' ? { note: 'This key should not be here.' } : {}),
  });
}

/** True when a request at the site's root comes from a page of this shop, as its cart data does. */
function askedFromHere(request: Request, origin: string): boolean {
  try {
    const from = new URL(request.headers.get('referer') ?? '');
    return from.origin === origin && from.pathname.startsWith(`${PREFIX}/`);
  } catch {
    return false;
  }
}

/** Answers what belongs to the test shop: `/sandbox/`, the declaration and its orders. Null for the rest. */
export async function sandboxShop(
  request: Request,
  url: URL,
  options: SandboxShopOptions,
): Promise<Response | null> {
  const { pathname } = url;
  const reading = request.method === 'GET' || request.method === 'HEAD';
  if (pathname === DECLARATION) {
    return reading ? declaration(options, url.searchParams.has('moved')) : missing();
  }
  if (pathname.startsWith(ORDER_DATA)) {
    const order = reading ? orderFrom(pathname.slice(ORDER_DATA.length)) : null;
    return order ? json(orderData(order, options)) : missing();
  }
  const own = pathname === PREFIX || pathname.startsWith(`${PREFIX}/`);
  if (!own && !(reading && askedFromHere(request, url.origin))) return null;

  const cookies = new Map(
    (request.headers.get('cookie') ?? '').split(';').map((part): [string, string] => {
      const at = part.indexOf('=');
      return [part.slice(0, Math.max(0, at)).trim(), part.slice(at + 1).trim()];
    }),
  );
  const lines = parseCart(cookies.get(CART));
  const chosen = cookies.get(DELIVERY);
  const visit: Visit = {
    request,
    url,
    options,
    lines,
    sold: parseCart(cookies.get(SOLD)),
    discounted: cookies.get(CODE) === SANDBOX_CODE,
    delivery: isDelivery(chosen) ? chosen : null,
  };
  if (!own) {
    if (pathname === '/cart.js') return json(shopifyCart(lines, PREFIX));
    return pathname === '/wp-json/wc/store/v1/cart' ? json(wooCart(lines, PREFIX)) : null;
  }
  if (pathname === PREFIX) return redirect(visit, '/');
  const path = pathname.slice(PREFIX.length);
  let answer: Response | null = null;
  if (reading) answer = get(visit, path);
  else if (request.method === 'POST') {
    const form = await readForm(request);
    if (!form) return new Response('Request too large', { status: 413 });
    answer = await post(visit, path, form);
  }
  const lost = `<h1>Page not found</h1>\n<p><a href="${PREFIX}/">Back to the test shop</a></p>`;
  return answer ?? render(visit, 'Page not found', lost, 404);
}
