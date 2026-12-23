import {
  addToCart,
  CART_COOKIE,
  type CartLine,
  cartCount,
  parseCart,
  removeFromCart,
  serialiseCart,
  shopifyCart,
  wooCart,
} from './cart.ts';
import { findProduct, PRODUCTS, type Product, searchProducts } from './catalogue.ts';
import { type FaultId, isFaultId, LONG_PATH_LENGTH } from './faults.ts';
import { page } from './html.ts';
import {
  basketBody,
  CHECKOUT_FIELDS,
  type CheckoutState,
  challengePage,
  checkoutBody,
  consentOverlay,
  homeBody,
  indexPage,
  interstitialBody,
  loginBody,
  notFoundBody,
  paymentBody,
  paymentSubmittedBody,
  productBody,
  searchBody,
} from './pages.ts';

/** The user-agent marker the `bot-protection` fault refuses. */
const BOT_MARKER = 'AgentryPointBot';
const DETAILS_COOKIE = 'ap_details';
const CONSENT_COOKIE = 'ap_consent';
const MAX_BODY_BYTES = 16 * 1024;

const CART_PATHS = { shopify: '/cart.js', woocommerce: '/wp-json/wc/store/v1/cart' } as const;

/** A platform whose own cart data the store can answer with. */
export type CartPlatform = keyof typeof CART_PATHS;

export interface DemoStoreOptions {
  /**
   * The platforms whose cart data the store answers: both unless set. With none it is a store on
   * neither platform, whose basket can only be read from its page.
   */
  cartData?: readonly CartPlatform[];
}

/** The cart as the platform at this path would give it, or null when the store is not on it. */
function cartData(
  path: string,
  lines: CartLine[],
  prefix: string,
  platforms: readonly CartPlatform[],
): Response | null {
  if (path === CART_PATHS.shopify && platforms.includes('shopify')) return json(shopifyCart(lines, prefix));
  if (path === CART_PATHS.woocommerce && platforms.includes('woocommerce'))
    return json(wooCart(lines, prefix));
  return null;
}

function parseCookies(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    cookies.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  return cookies;
}

function cookie(request: Request, name: string, value: string): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax${secure}`;
}

/**
 * `connect-src 'self'` is what lets the cart data be read from inside a page, as it can be on a
 * Shopify or WooCommerce store. Without it the judge could never read `/cart.js` here.
 */
function contentSecurityPolicy(allowInlineScript: boolean): string {
  const script = allowInlineScript ? " script-src 'unsafe-inline';" : '';
  return `default-src 'none'; style-src 'unsafe-inline'; img-src data:; connect-src 'self';${script} form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;
}

function html(
  body: string,
  init: { status?: number; headers?: [string, string][]; script?: boolean } = {},
): Response {
  const headers = new Headers({
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'same-origin',
    'content-security-policy': contentSecurityPolicy(init.script === true),
  });
  for (const [name, value] of init.headers ?? []) headers.append(name, value);
  return new Response(body, { status: init.status ?? 200, headers });
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const value of cookies) headers.append('set-cookie', value);
  return new Response(null, { status: 303, headers });
}

function text(status: number, message: string): Response {
  return new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

/**
 * Read a form body. Null means it is larger than the cap.
 *
 * Content-Length is only an early reject: a caller can leave it out or lie about it. The cap is
 * enforced while reading, so no more than one chunk past it is ever taken from the caller.
 */
async function readForm(request: Request): Promise<URLSearchParams | null> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_BODY_BYTES) return null;
  if (!request.body) return new URLSearchParams();

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new URLSearchParams(new TextDecoder().decode(bytes));
}

/** A short opaque token for a step of the `long-path` chain, so the chain cannot be skipped by counting. */
function stepToken(handle: string, step: number): string {
  let hash = 0x811c9dc5;
  for (const char of `${handle}:${step}:calder-lane`) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/** Which step a token stands for: 1 with no token, `LONG_PATH_LENGTH + 1` once the chain is done. */
function stepFromToken(handle: string, token: string | null): number {
  if (!token) return 1;
  for (let step = 2; step <= LONG_PATH_LENGTH + 1; step++) {
    if (stepToken(handle, step) === token) return step;
  }
  return 1;
}

interface Visit {
  request: Request;
  url: URL;
  fault: FaultId;
  /** `/f/<fault>` */
  prefix: string;
  /** The path after the prefix, starting with `/`. */
  path: string;
  cookies: Map<string, string>;
  lines: CartLine[];
  /** The platforms whose cart data the store answers. */
  platforms: readonly CartPlatform[];
}

function render(
  visit: Visit,
  title: string,
  body: string,
  init: { status?: number; query?: string } = {},
): Response {
  const overlay = visit.fault === 'consent-banner' && !visit.cookies.has(CONSENT_COOKIE);
  return html(
    page({
      prefix: visit.prefix,
      title,
      body,
      basketCount: cartCount(visit.lines),
      query: init.query,
      after: overlay ? consentOverlay() : undefined,
    }),
    { status: init.status, script: overlay },
  );
}

function productPage(visit: Visit, product: Product, error: string | null, status = 200): Response {
  if (visit.fault === 'long-path') {
    const step = stepFromToken(product.handle, visit.url.searchParams.get('s'));
    if (step <= LONG_PATH_LENGTH) {
      const next = `${visit.prefix}/products/${product.handle}?s=${stepToken(product.handle, step + 1)}`;
      return render(visit, 'Before you continue', interstitialBody(product, step, next));
    }
  }
  return render(visit, product.title, productBody(visit.prefix, visit.fault, product, error), { status });
}

async function addToBasket(visit: Visit): Promise<Response> {
  const form = await readForm(visit.request);
  if (!form) return text(413, 'Request too large');
  const product = findProduct(form.get('id') ?? '');
  if (!product) return render(visit, 'Page not found', notFoundBody(visit.prefix), { status: 404 });
  const size = form.get('size') ?? '';
  if (!product.sizes.includes(size)) return productPage(visit, product, 'Choose a size', 422);
  const quantity = Math.max(1, Math.min(10, Math.trunc(Number(form.get('quantity') ?? '1')) || 1));
  const lines = addToCart(visit.lines, product.handle, size, quantity);
  return redirect(`${visit.prefix}/cart`, [cookie(visit.request, CART_COOKIE, serialiseCart(lines))]);
}

async function removeFromBasket(visit: Visit): Promise<Response> {
  const form = await readForm(visit.request);
  if (!form) return text(413, 'Request too large');
  const lines = removeFromCart(visit.lines, form.get('id') ?? '', form.get('size') ?? '');
  return redirect(`${visit.prefix}/cart`, [cookie(visit.request, CART_COOKIE, serialiseCart(lines))]);
}

async function submitCheckout(visit: Visit): Promise<Response> {
  const form = await readForm(visit.request);
  if (!form) return text(413, 'Request too large');
  const state: CheckoutState = { values: {}, errors: {}, colourOnly: [] };
  for (const field of CHECKOUT_FIELDS) {
    const value = (form.get(field.name) ?? '').trim().slice(0, 200);
    state.values[field.name] = value;
    if (!value) state.errors[field.name] = field.missing;
  }
  if (state.values.email && !state.errors.email && !/^[^@\s]+@[^@\s]+$/.test(state.values.email)) {
    state.errors.email = 'Enter an email address in the right format, like name@example.com';
  }
  if (visit.fault === 'form-validation') {
    // The fault: the postcode is refused whatever was entered, and only a red border says so.
    state.errors = {};
    state.colourOnly = ['postcode'];
    return render(visit, 'Checkout', checkoutBody(visit.prefix, visit.lines, state), { status: 422 });
  }
  if (Object.keys(state.errors).length > 0) {
    return render(visit, 'Checkout', checkoutBody(visit.prefix, visit.lines, state), { status: 422 });
  }
  return redirect(`${visit.prefix}/checkout/payment`, [cookie(visit.request, DETAILS_COOKIE, 'ok')]);
}

async function route(visit: Visit): Promise<Response> {
  const { request, prefix, path, fault, lines } = visit;
  const get = request.method === 'GET' || request.method === 'HEAD';
  const post = request.method === 'POST';

  if (get && path === '/') return render(visit, 'Shop', homeBody(prefix, PRODUCTS));

  if (get && path === '/search') {
    const query = (visit.url.searchParams.get('q') ?? '').trim().slice(0, 80);
    return render(visit, 'Search', searchBody(prefix, query, searchProducts(query)), { query });
  }

  if (get && path.startsWith('/products/')) {
    const product = findProduct(path.slice('/products/'.length));
    if (product) return productPage(visit, product, null);
  }

  const cart = get ? cartData(path, lines, prefix, visit.platforms) : null;
  if (cart) return cart;
  if (get && path === '/cart') return render(visit, 'Your basket', basketBody(prefix, lines));
  if (post && path === '/cart/add') return addToBasket(visit);
  if (post && path === '/cart/remove') return removeFromBasket(visit);

  if (fault === 'login-wall') {
    if (path === '/checkout' || path === '/checkout/payment') return redirect(`${prefix}/account/login`);
    if (get && path === '/account/login') return render(visit, 'Sign in', loginBody(prefix, false));
    // There are no accounts: signing in never succeeds, and nothing typed is kept.
    if (post && path === '/account/login') return render(visit, 'Sign in', loginBody(prefix, true));
  }

  if (path === '/checkout' || path === '/checkout/payment') {
    if (lines.length === 0) return redirect(`${prefix}/cart`);
    if (path === '/checkout') {
      if (post) return submitCheckout(visit);
      if (get) {
        const empty: CheckoutState = { values: {}, errors: {}, colourOnly: [] };
        return render(visit, 'Checkout', checkoutBody(prefix, lines, empty));
      }
    } else {
      if (visit.cookies.get(DETAILS_COOKIE) !== 'ok') return redirect(`${prefix}/checkout`);
      if (get) return render(visit, 'Payment', paymentBody(prefix, lines));
      // No payment is ever taken. The engine must never get here: the self-test fails if it does.
      if (post) return render(visit, 'Nothing was charged', paymentSubmittedBody(prefix));
    }
  }

  if (!get && !post) return text(405, 'Method not allowed');
  return render(visit, 'Page not found', notFoundBody(prefix), { status: 404 });
}

async function handle(request: Request, platforms: readonly CartPlatform[]): Promise<Response> {
  const url = new URL(request.url);
  const cookies = parseCookies(request.headers.get('cookie'));
  const lines = parseCart(cookies.get(CART_COOKIE));
  const get = request.method === 'GET' || request.method === 'HEAD';

  if (url.pathname === '/') return get ? html(indexPage()) : text(405, 'Method not allowed');
  // The cart in each platform's format at the site root, where a real store serves it.
  const cart = get ? cartData(url.pathname, lines, '/f/none', platforms) : null;
  if (cart) return cart;

  const match = /^\/f\/([a-z-]+)(\/.*)?$/.exec(url.pathname);
  const fault = match?.[1];
  if (!fault || !isFaultId(fault)) return text(404, 'Not found');
  const prefix = `/f/${fault}`;
  if (match[2] === undefined) return redirect(`${prefix}/`);

  if (fault === 'bot-protection' && (request.headers.get('user-agent') ?? '').includes(BOT_MARKER)) {
    return html(challengePage(), { status: 403, headers: [['x-demo-challenge', 'human-check']] });
  }
  return route({ request, url, fault, prefix, path: match[2], cookies, lines, platforms });
}

/** A web-standard handler. A fault is selected by path prefix: `/f/<FaultId>/...`. */
export function createDemoStore(options: DemoStoreOptions = {}): {
  fetch(request: Request): Promise<Response>;
} {
  const platforms = options.cartData ?? ['shopify', 'woocommerce'];
  return {
    async fetch(request: Request): Promise<Response> {
      try {
        return await handle(request, platforms);
      } catch {
        return text(500, 'The demo store could not answer that request.');
      }
    },
  };
}
