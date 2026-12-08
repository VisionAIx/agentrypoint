/**
 * The addresses that start a checkout or create an order. Pure: no browser.
 *
 * A journey that stops before checkout has no reason to send anything to one of these. For such a
 * journey the harness refuses every request to one that is not a plain read, whether it comes from
 * a form or from a script, and whatever the agent or the page intended.
 *
 * The table has two parts. The first lists what the common platforms use, each with where it is
 * described. The second is general: an address whose path names a checkout, an order or a payment,
 * in English or one of the main European languages. A match is deliberately broad. A journey that
 * stops before checkout loses nothing if a request it had no business sending is refused.
 *
 * Basket actions are not here and are never refused by this table: adding to the basket, changing
 * a quantity and reading the cart are what such a journey is for.
 *
 * Some entries are marked `createsOrder`: reaching the address is what creates the order, whatever
 * the method. PrestaShop's payment modules, for example, create the order on a GET to their
 * validation controller. On every journey, whatever it stops before, the harness refuses a
 * navigation to one of these, by any means, and anything the agent's own action sends to one (see
 * `orderCreatingEndpoint`). A checkout page is never marked: a journey that goes as far as the
 * payment step has to be able to open it.
 *
 * An address is read as the shop's server reads it (`readAddress`): the path percent-decoded once,
 * and the query taken parameter by parameter, each name and value decoded once. Every rule ignores
 * case. So `?controller=validation&fc=module`, `fc=%6Dodule` and `/module/x/%76alidation` are what
 * they are to the server, while `%2576` stays `%76`, as it does there.
 */

export interface OrderEndpoint {
  platform: string;
  /** What the address does. */
  what: string;
  /** Tested against the path as the server reads it, without the query: for example `/cart`. */
  path?: RegExp;
  /**
   * Parameters the query must carry, by lower-case name, in any order and among any others. Each is
   * tested against every value given for that name, decoded once. With `path`, both must match.
   */
  query?: Record<string, RegExp>;
  /** Tested against the body of the request. With `path` or `query`, each must match. */
  body?: RegExp;
  /** Reaching the address creates or places an order, by any method: a read included. */
  createsOrder?: true;
  /** Where the address is described. `confirmed` is false when it is known only from how shops behave. */
  source: string;
  confirmed: boolean;
}

export const ORDER_ENDPOINTS: OrderEndpoint[] = [
  {
    platform: 'Shopify',
    what: 'Checkout pages and the requests they make, including the one that completes an order',
    // `/checkouts/...` and `/checkout` itself. `/checkout/...` is left to the entries below it:
    // on Magento that is where the basket lives.
    path: /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:checkouts(?:\/|$)|checkout\/?$)/i,
    source:
      'shopify.dev: Checkout (checkout addresses are /checkouts/...); themes send customers to /checkout',
    confirmed: true,
  },
  {
    platform: 'Shopify',
    what: 'The cart form submitted with its "checkout" button, which starts a checkout',
    path: /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?cart\/?$/i,
    body: /(?:^|&)checkout=/i,
    source: 'shopify.dev: themes, cart template ("a button with name=checkout" in the cart form)',
    confirmed: true,
  },
  {
    platform: 'Shopify',
    what: 'Accelerated checkout buttons ("Buy it now", wallets), which create a checkout directly',
    path: /^\/wallets\/checkouts/i,
    source: 'Seen in the requests of Shopify dynamic checkout buttons; not in the public reference',
    confirmed: false,
  },
  {
    platform: 'WooCommerce',
    what: 'The classic checkout form, sent by script',
    query: { 'wc-ajax': /^(?:checkout|complete_order)$/i },
    createsOrder: true,
    source: 'WooCommerce core, WC_AJAX: the "checkout" endpoint of wc-ajax',
    confirmed: true,
  },
  {
    platform: 'WooCommerce',
    what: 'The Store API checkout, used by the block checkout, which places the order',
    path: /\/wp-json\/wc\/store(?:\/v\d+)?\/checkout/i,
    createsOrder: true,
    source: 'WooCommerce Store API documentation: POST /wc/store/v1/checkout',
    confirmed: true,
  },
  {
    platform: 'WooCommerce',
    what: 'The Store API checkout, asked for by the rest_route parameter, which places the order',
    query: { rest_route: /^\/wc\/store(?:\/v\d+)?\/checkout/i },
    createsOrder: true,
    source:
      'WooCommerce Store API documentation: POST /wc/store/v1/checkout; WordPress REST API handbook: ?rest_route=',
    confirmed: true,
  },
  {
    platform: 'WooCommerce',
    what: 'The classic checkout form sent without script, at whatever address the checkout page has',
    body: /woocommerce[-_]process[-_]checkout[-_]nonce|woocommerce_checkout_place_order/i,
    createsOrder: true,
    source: 'WooCommerce core, checkout form template: the nonce field and the place-order button name',
    confirmed: true,
  },
  {
    platform: 'WooCommerce',
    what: 'Paying for an existing order',
    path: /\/order-pay(?:\/|$)/i,
    source: 'WooCommerce core: the order-pay endpoint of the checkout page',
    confirmed: true,
  },
  {
    platform: 'Magento and Adobe Commerce',
    what: 'The REST calls that place the order: with the payment, or on their own',
    path: /\/V1\/(?:guest-carts\/[^/]+|carts\/mine)\/(?:payment-information|order)(?:\/|$)/i,
    createsOrder: true,
    source: 'developer.adobe.com/commerce: REST tutorial "Order processing", create an order',
    confirmed: true,
  },
  {
    platform: 'Magento and Adobe Commerce',
    what: 'The REST calls that save an address or a payment method before the order is placed',
    path: /\/V1\/(?:guest-carts\/[^/]+|carts\/mine)\/(?:set-payment-information|shipping-information|billing-address)(?:\/|$)/i,
    source: 'developer.adobe.com/commerce: REST tutorial "Order processing", create an order',
    confirmed: true,
  },
  {
    platform: 'Magento and Adobe Commerce',
    what: 'The GraphQL mutation that places the order',
    path: /\/graphql\/?$/i,
    body: /\bplaceOrder\b|\bsetPaymentMethodAndPlaceOrder\b/,
    createsOrder: true,
    source: 'developer.adobe.com/commerce: GraphQL, placeOrder mutation',
    confirmed: true,
  },
  {
    platform: 'Magento 1',
    what: 'The one-page checkout saving the order itself',
    path: /\/checkout\/onepage\/saveOrder(?:\/|$)/i,
    createsOrder: true,
    source: 'Magento 1 core: Mage_Checkout_OnepageController, saveOrderAction',
    confirmed: true,
  },
  {
    platform: 'Magento 1',
    what: 'The one-page checkout saving an address, a shipping method or a payment method',
    path: /\/checkout\/onepage\/save/i,
    source: 'Magento 1 core: Mage_Checkout_OnepageController, the save actions',
    confirmed: true,
  },
  {
    platform: 'BigCommerce',
    what: 'The storefront call that creates the order from a checkout',
    path: /\/api\/storefront\/checkouts\/[^/]+\/orders(?:\/|$)/i,
    createsOrder: true,
    source: 'developer.bigcommerce.com: REST Storefront API, Checkouts, create an order',
    confirmed: true,
  },
  {
    platform: 'BigCommerce',
    what: 'The storefront calls that add an address to a checkout and read or create orders',
    path: /\/api\/storefront\/(?:orders|checkouts?)(?:\/|$)/i,
    source: 'developer.bigcommerce.com: REST Storefront API, Checkouts and Orders',
    confirmed: true,
  },
  {
    platform: 'BigCommerce',
    what: 'The built-in one-page checkout submitting the order',
    path: /\/internalapi\/v\d+\/checkout\//i,
    createsOrder: true,
    source:
      'Seen in the requests of the BigCommerce optimised one-page checkout; not in the public reference',
    confirmed: false,
  },
  {
    platform: 'PrestaShop',
    what: 'The order (checkout) controller',
    query: { controller: /^(?:order|order-opc|orderopc)$/i },
    source: 'devdocs.prestashop-project.org: front controllers, OrderController',
    confirmed: true,
  },
  {
    platform: 'PrestaShop',
    what: "A payment module's validation controller, which creates the order",
    path: /\/module\/[^/]+\/validation(?:\/|$)/i,
    createsOrder: true,
    source: 'devdocs.prestashop-project.org: payment modules, the validation front controller',
    confirmed: true,
  },
  {
    platform: 'PrestaShop',
    what: "A payment module's validation controller, asked for by parameters, which creates the order",
    query: { fc: /^module$/i, controller: /^validation$/i },
    createsOrder: true,
    source:
      'devdocs.prestashop-project.org: payment modules, the validation front controller (index.php?fc=module)',
    confirmed: true,
  },
  {
    platform: 'Wix',
    what: 'Creating an order from a checkout',
    path: /\/checkouts?\/[^/]+\/(?:create-?order|createOrder)/i,
    createsOrder: true,
    source: 'dev.wix.com: eCommerce Checkout API, Create Order From Checkout',
    confirmed: true,
  },
  {
    platform: 'Wix',
    what: "The site's own checkout and order calls",
    path: /\/_api\/.*(?:checkout|orders?)(?:[/-]|$)/i,
    source:
      'Seen in the requests of Wix stores. The on-site /_api/ addresses are not documented and are matched broadly',
    confirmed: false,
  },
  {
    platform: 'Squarespace',
    what: 'The call that submits the order',
    path: /\/api\/\d+\/commerce\/orders/i,
    createsOrder: true,
    source: 'Seen in the requests of Squarespace Commerce checkout; not in the public reference',
    confirmed: false,
  },
  {
    platform: 'Squarespace',
    what: 'The checkout page',
    path: /\/api\/\d+\/commerce\/checkout/i,
    source: 'Seen in the requests of Squarespace Commerce checkout; not in the public reference',
    confirmed: false,
  },
];

/** A path segment that names a checkout, an order being placed or a payment, in several languages. */
const ORDER_SEGMENTS = new Set([
  // English
  'checkout',
  'checkouts',
  'onestepcheckout',
  'onepagecheckout',
  'order',
  'orders',
  'payment',
  'payments',
  'pay',
  'purchase',
  // German
  'kasse',
  'zur-kasse',
  'bestellen',
  'bestellung',
  'bestellungen',
  'zahlung',
  'bezahlung',
  'bezahlen',
  'kaufen',
  // French
  'commande',
  'commandes',
  'commander',
  'caisse',
  'paiement',
  'achat',
  // Spanish and Portuguese
  'pedido',
  'pedidos',
  'pago',
  'pagar',
  'compra',
  'comprar',
  'finalizar-compra',
  'finalizar-pedido',
  'realizar-pedido',
  'tramitar-pedido',
  'pagamento',
  'encomenda',
  // Italian
  'cassa',
  'ordine',
  'ordini',
  'acquisto',
  // Dutch
  'afrekenen',
  'bestelling',
  'bestellingen',
  'betalen',
  'betaling',
  'kassa',
  // Scandinavian and Finnish
  'bestilling',
  'betalning',
  'til-kassen',
  'kassen',
  'tilaus',
  'maksu',
  // Polish and Czech
  'zamowienie',
  'zamowienia',
  'platnosc',
  'objednavka',
  'pokladna',
  'platba',
]);

/** A path segment that names the basket. What follows a basket is a basket action, unless it names a checkout. */
const BASKET_SEGMENTS = new Set([
  'cart',
  'basket',
  'bag',
  'trolley',
  'sidebar', // Magento's mini basket: /checkout/sidebar/removeItem
  'warenkorb',
  'panier',
  'carrito',
  'cesta',
  'carrello',
  'winkelwagen',
  'winkelmand',
  'varukorg',
  'kundvagn',
  'handlekurv',
  'kurv',
  'koszyk',
  'kosik',
  'ostoskori',
  'carrinho',
]);

const ORDER_WORDS =
  /(?:place|create|submit|complete|confirm|save|finali[sz]e)[-_]?order|order[-_]?(?:create|submit|place|confirm|complete)|payment[-_]?information/i;

/** Lower-case, percent-decoded and without accents, so `zam%C3%B3wienie` reads as `zamowienie`. */
export function plainSegment(segment: string): string {
  let text = segment;
  try {
    text = decodeURIComponent(segment);
  } catch {
    // Not valid percent-encoding: use it as it is.
  }
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/gi, 'l').toLowerCase();
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

const utf8 = new TextDecoder();

/**
 * Text percent-decoded once, as a server decodes it: `%76` is `v`, and `%2576` is `%76`, not `v`.
 * Bytes that are not UTF-8 become U+FFFD, and an incomplete `%` is kept as it is.
 */
export function decodedOnce(text: string): string {
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) =>
    utf8.decode(Uint8Array.from(run.slice(1).split('%'), (hex) => Number.parseInt(hex, 16))),
  );
}

/** A value as PrestaShop reads it: it drops a null byte from whatever it reads. */
const plainValue = (value: string): string => value.replaceAll('\0', '');

/** One parameter as the shop reads it: its name as PHP gives it, lower-cased, and its value. */
type Param = [name: string, value: string];

/**
 * A parameter's name as PHP gives it to the shop: it ends at a null byte, leading spaces are
 * dropped, `.` and ` ` become `_`, a first `[` with no `]` after it becomes `_`, and `name[...]` is
 * the array `name`, each of whose values is read under that name. Lower-cased, which is stricter
 * than PHP.
 */
export function phpName(given: string): string {
  const name = (given.split('\0')[0] ?? '').replace(/^ +/, '');
  const open = name.indexOf('[');
  const head = (open < 0 ? name : name.slice(0, open)).replace(/[ .]/g, '_');
  if (open >= 0 && !name.includes(']', open + 1)) return `${head}_${name.slice(open + 1)}`.toLowerCase();
  return head.toLowerCase();
}

/** `a=1&b=2` as a server splits a query or a form: `+` is a space, and each part is decoded once. */
function urlencodedPairs(text: string): [name: string, value: string][] {
  return text
    .split('&')
    .filter(Boolean)
    .map((pair): [string, string] => {
      const at = pair.indexOf('=');
      const [name, value] = at < 0 ? [pair, ''] : [pair.slice(0, at), pair.slice(at + 1)];
      return [decodedOnce(name.replace(/\+/g, ' ')), decodedOnce(value.replace(/\+/g, ' '))];
    });
}

const asParams = (pairs: [string, string][]): Param[] =>
  pairs.map(([name, value]): Param => [phpName(name), plainValue(value)]);

const URLENCODED = 'application/x-www-form-urlencoded';
const MULTIPART = 'multipart/form-data';
/** Types whose bodies PHP never reads into `$_POST`: they are not read as forms. */
const NOT_FORMS = new Set([
  'application/json',
  'text/plain',
  'application/octet-stream',
  'application/graphql',
  'application/csp-report',
]);
const JSON_TYPE = /^application\/[^/]+\+json$/;

/** ASCII letters lower-cased and nothing else, as PHP lower-cases a type's bytes. */
const asciiLower = (text: string): string => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/**
 * A request's media type as PHP takes it from the Content-Type: lower-cased and cut at the first
 * `;`, `,` or space ('' when there is none). Null when the type holds a comma, which is also how
 * two Content-Type headers reach the harness: such a type is not read at all.
 */
function mediaType(type: string | null | undefined): string | null {
  if (type == null) return '';
  if (type.includes(',')) return null;
  return asciiLower(type.trim()).split(/[;\s]/, 1)[0] ?? '';
}

/** The one multipart type read: `multipart/form-data; boundary=...`, bare or quoted, and nothing more. */
const MULTIPART_TYPE = /^(multipart\/form-data[ \t]*;[ \t]*)boundary=(?:"([^"]*)"|([^"\s;]*))$/i;
/** What a multipart boundary may hold (RFC 2046): 1 to 70 of these, not ending in a space. */
const BOUNDARY = /^[0-9A-Za-z'()+_,\-./:=? ]{0,69}[0-9A-Za-z'()+_,\-./:=?]$/;
/** The one header shape a browser writes for a part: a double-quoted name, then a file's name. */
const DISPOSITION = /^Content-Disposition: form-data; name="([^"]*)"(?:; filename="([^"]*)")?$/i;
const PART_TYPE = /^Content-Type: .+$/i;

/**
 * The boundary a multipart type names, or null unless it names one cleanly, and PHP finds that
 * one: PHP takes the first "boundary" in the whole type, looking for it in lower case before any
 * other case, so the word must first appear as the parameter's own name.
 */
function boundaryOf(type: string): string | null {
  const text = type.trim();
  const given = MULTIPART_TYPE.exec(text);
  if (!given) return null;
  const found = text.includes('boundary') ? text.indexOf('boundary') : asciiLower(text).indexOf('boundary');
  if (found !== (given[1] ?? '').length) return null;
  const mark = given[2] ?? given[3] ?? '';
  return BOUNDARY.test(mark) ? mark : null;
}

/**
 * The text fields of a multipart form, or null unless the body is exactly in the shape a browser
 * writes: the boundary the Content-Type names, each delimiter CR LF and `--boundary`, each part's
 * header `Content-Disposition: form-data; name="..."` with a double-quoted name and no null byte,
 * a file's part with its `filename="..."` and an optional Content-Type, and one closing boundary at
 * the end. PHP ends a value wherever "\n--boundary" begins, with or without the CR before it, and
 * takes the line as a boundary whatever follows on it, and it ends a header line at a bare LF: so
 * each "\n--boundary" must be a whole delimiter, and a header holds no CR or LF but the CR LF
 * between its lines. Nothing is percent-decoded: PHP decodes neither names nor values here. A file
 * is not a field: PHP gives it to the shop as an upload.
 */
function multipartFields(body: string, type: string): Param[] | null {
  const mark = boundaryOf(type);
  if (mark === null) return null;
  const dash = `--${mark}`;
  const close = `${dash}--`;
  if (body === close || body === `${close}\r\n`) return [];
  if (!body.startsWith(`${dash}\r\n`)) return null;
  let end = -1;
  for (let at = body.indexOf(`\n${dash}`); at >= 0; at = body.indexOf(`\n${dash}`, at + 1)) {
    if (body[at - 1] !== '\r') return null;
    const after = at + 1 + dash.length;
    if (body.startsWith('\r\n', after)) continue;
    // Not a delimiter between parts, so it must be the closing one, with nothing after it.
    const rest = body.length - after;
    if (!((rest === 2 && body.endsWith('--')) || (rest === 4 && body.endsWith('--\r\n')))) return null;
    end = at - 1;
  }
  if (end < 0) return null;
  const fields: Param[] = [];
  for (const part of body.slice(dash.length + 2, end).split(`\r\n${dash}\r\n`)) {
    const blank = part.indexOf('\r\n\r\n');
    if (blank < 0) return null;
    const head = part.slice(0, blank);
    if (/\r(?!\n)|(?<!\r)\n/.test(head)) return null;
    const [first, second, ...more] = head.split('\r\n');
    const disposition = DISPOSITION.exec(first ?? '');
    if (!disposition || more.length > 0) return null;
    const name = disposition[1] ?? '';
    const file = disposition[2] !== undefined;
    if (name.includes('\0')) return null;
    if (second !== undefined && !(file && PART_TYPE.test(second))) return null;
    if (!file) fields.push([phpName(name), plainValue(part.slice(blank + 4))]);
  }
  return fields;
}

/**
 * The fields of a request's body, read by its type as PHP takes it (`mediaType`), or null when the
 * body cannot be read. A type with a comma is not read. JSON, plain text and the other types PHP
 * never reads into `$_POST` have no fields. A multipart form is read only in the shape a browser
 * writes (`multipartFields`). Anything else is read as a urlencoded form, decoded once, whatever
 * its type, or with none: a body that is not a form simply holds no parameters. A urlencoded form
 * as PHP reads one cannot be read with a null byte in a name, or when the harness was not given
 * its body; a body of another type that the harness was not given has no fields PHP would read.
 * `type` is the request's Content-Type: null when it has none, and left out when not known.
 */
export function formFields(body: string | null | undefined, type?: string | null): Param[] | null {
  const media = mediaType(type);
  if (media === null) return null;
  if (media === MULTIPART) return body == null ? null : multipartFields(body, type ?? '');
  if (NOT_FORMS.has(media) || JSON_TYPE.test(media)) return [];
  if (body == null) return media === URLENCODED ? null : [];
  const pairs = urlencodedPairs(body);
  if (media === URLENCODED && pairs.some(([name]) => name.includes('\0'))) return null;
  return asParams(pairs);
}

/**
 * True when a request's type cannot be read at all: it holds a comma, as two Content-Type headers
 * do. This is all that is asked of a request whose body the harness was not shown, since the guard
 * sends that on with an empty body (see `sendOn` in guard.ts).
 */
export function unreadableType(type: string | null): boolean {
  return mediaType(type) === null;
}

/**
 * True when a request's body cannot be read as above. Its fields could ask a shop's index.php for
 * an address that creates an order, so the guard refuses it on every address of the site: this
 * rule fails closed. In practice this is a type with a comma, a body a script wrote in another
 * shape, or a body a redirect repeats that the harness was not given.
 */
export function unreadableForm(body: string | null | undefined, type: string | null): boolean {
  return formFields(body, type) === null;
}

/** An address as the shop's server reads it. */
export interface ReadAddress {
  /** The path, decoded once. */
  path: string;
  /** The query's parameters in order, each name as PHP gives it and each value decoded once. */
  params: Param[];
  /** The parameters written out again as `name=value&...`, decoded, for the rules known by a body. */
  query: string;
}

/**
 * Read an address as the shop's server does: the path decoded once, the query split into
 * parameters (`+` is a space) and each decoded once. Null for an address that cannot be read.
 */
export function readAddress(address: string): ReadAddress | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  // A query's name is read as PHP reads it, ending at a null byte, and a value drops one.
  const params = asParams(urlencodedPairs(url.search.slice(1)));
  return {
    path: decodedOnce(url.pathname).replaceAll('\0', ''),
    params,
    query: params.map(([name, value]) => `${name}=${value}`).join('&'),
  };
}

/** A body as its server reads it when it is a form: the raw text and the text decoded once. */
function bodyTexts(body: string | null | undefined): string[] {
  const text = body ?? '';
  return [text, decodedOnce(text.replace(/\+/g, ' '))];
}

/**
 * True when the address matches the entry's path and every parameter it names, from the query or
 * from the fields of the body: PrestaShop reads a form's fields before the query, and WordPress
 * reads both.
 */
function addressMatches(entry: OrderEndpoint, read: ReadAddress, fields: Param[]): boolean {
  if (entry.path && !entry.path.test(read.path)) return false;
  const given = [...read.params, ...fields];
  for (const [name, value] of Object.entries(entry.query ?? {})) {
    if (!given.some(([key, said]) => key === name && value.test(said))) return false;
  }
  return true;
}

/**
 * Which entry a request matches, or null. A plain read never matches: looking at a checkout page
 * is not the same as sending to it.
 */
export function orderEndpoint(
  method: string,
  address: string,
  body?: string | null,
  type?: string | null,
): { platform: string; what: string } | null {
  if (READS.has(method.toUpperCase())) return null;
  const read = readAddress(address);
  if (!read) return null;
  const url = new URL(address);
  const texts = bodyTexts(body);
  const fields = formFields(body, type) ?? [];
  for (const entry of ORDER_ENDPOINTS) {
    if (!addressMatches(entry, read, fields)) continue;
    const { body: rule } = entry;
    if (rule && !texts.some((text) => rule.test(text))) continue;
    return { platform: entry.platform, what: entry.what };
  }
  // Magento adds to the basket at /checkout/cart/add: what comes after a basket word is a basket
  // action, so only the part of the path after the last one is looked at.
  const all = url.pathname.split('/').filter(Boolean).map(plainSegment);
  let from = 0;
  for (const [index, segment] of all.entries()) if (BASKET_SEGMENTS.has(segment)) from = index + 1;
  const segments = all.slice(from);
  if (segments.some((segment) => ORDER_SEGMENTS.has(segment) || ORDER_WORDS.test(segment))) {
    return { platform: 'any shop', what: 'An address whose path names a checkout, an order or a payment' };
  }
  return null;
}

/**
 * Which `createsOrder` entry an address matches, by any method, or null. A read counts: a link, a
 * redirect or a typed address can create the order on its own. An entry known by its body is
 * matched against the body or, for a form sent as a read, the query. An entry known by its
 * parameters reads them from the query and from the fields of a form (`type` is the request's
 * Content-Type, which says how to split them).
 */
export function orderCreatingEndpoint(
  address: string,
  body?: string | null,
  type?: string | null,
): { platform: string; what: string } | null {
  const read = readAddress(address);
  if (!read) return null;
  const texts = [...bodyTexts(body), read.query];
  const fields = formFields(body, type) ?? [];
  for (const entry of ORDER_ENDPOINTS) {
    if (!entry.createsOrder) continue;
    if (!addressMatches(entry, read, fields)) continue;
    const { body: rule } = entry;
    if (rule && !texts.some((text) => rule.test(text))) continue;
    return { platform: entry.platform, what: entry.what };
  }
  return null;
}
