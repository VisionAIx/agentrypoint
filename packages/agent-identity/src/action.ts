/**
 * What a request to a shop is for, from its method and its address alone: reading, the basket, the
 * customer's account, or the way to an order.
 *
 * It is a reading of the words in an address, so it can be wrong about a shop that uses its own. The
 * platforms' usual addresses are known (Shopify, WooCommerce, Magento, PrestaShop, OpenCart), in
 * English and the main European languages, with or without a locale or a folder in front. So are the
 * addresses in the table by which the engine's guard refuses an order (`order-endpoints.ts`), as far
 * as the address alone tells them: the tests go through that table.
 *
 * - `discovery`: a page or product data that is read, and what the site says of itself;
 * - `basket`: looking at the basket or changing it;
 * - `account`: signing in, a customer's own pages, and orders already placed;
 * - `checkout`: the steps to an order, paying for one and placing one;
 * - `other`: a file a page loads, such as a style or a picture; something sent to an address that is
 *   none of the above; and a request whose method or address is not known.
 *
 * Where an address can be read in two ways, the stricter one is taken: a checkout before an account,
 * an account before a basket, and any of them before the rest. An address is read decoded once and
 * twice, with its `..` followed and not, and each setting in its query is read by itself. One of more
 * than 8192 characters is not read, and is a `checkout`.
 *
 * **What an address does not say is not caught.** These can lead to an order and are not `checkout`:
 *
 * - a request that says what it does in its body: a GraphQL mutation, a call to an agent protocol
 *   such as MCP (both are `other`), the cart form of a Shopify theme sent with its checkout button
 *   (`basket`), WooCommerce's checkout form on a page whose name is not a word for a checkout, and
 *   several requests sent as one, to WooCommerce's `/wp-json/wc/store/v1/batch` (`basket`) or to
 *   WordPress's `/wp-json/batch/v1` (`other`);
 * - an address with words of the shop's own, or in a language that is not listed;
 * - a page that is read below a word such as `products`, `blog` or `pages`: `/pages/payment` is taken
 *   as a page about paying, and so is a post under its date. Something that is sent there is not;
 * - a page that is read with "module" and "validation" inside longer names, which the guard refuses:
 *   `/products/led-module-validation-kit`. PrestaShop's own `/module/<name>/validation` is caught;
 * - a change to an order among the customer's own pages, with its number: `/account/orders/12/return`
 *   is `account`, unless the address speaks of paying;
 * - a method that a header changes.
 *
 * It can be too strict as well: a page about a payment company or about paying (`/klarna`,
 * `/info/payment`), a product called `/order-66` and a form at `/orders/track` are a `checkout`.
 *
 * The rules are those of `actionOf` in `@agentrypoint/traffic`, which sorts an access log by them.
 * They are held twice so that this package needs no other. A change here is made there too, where the
 * rules are tested against the guard's table: `policy.test.ts` fails when the two differ.
 */
import type { Action } from './types.ts';

const lettersOf = (text: string): string => text.replace(/[^a-z]/g, '');
/** The words as they are written here, and as their letters alone. */
const words = (...lists: string[]): ReadonlySet<string> =>
  new Set(lists.flatMap((list) => list.split(' ')).flatMap((word) => [word, lettersOf(word)]));

const BASKET = words(
  'cart carts basket baskets trolley shopping-cart shopping-bag shoppingcart',
  'view-cart viewcart my-cart mini-cart minicart guest-carts sidebar',
  // German, French, Spanish, Portuguese, Italian, Dutch, Scandinavian, Finnish, Polish, Czech
  'warenkorb panier carrito cesta carrinho carrello winkelwagen winkelmand',
  'varukorg kundvagn handlekurv kurv ostoskori koszyk kosik',
);

const CHECKOUT = words(
  'checkout checkouts onestepcheckout onepagecheckout one-page-checkout',
  'express-checkout guest-checkout quick-checkout checkout-session checkout-sessions',
  'place-order placeorder order-opc order-confirmation order-received order-success',
  'kasse zur-kasse bestellen bestellung commande commander caisse',
  'finalizar-compra finalizar-pedido realizar-pedido tramitar-pedido pedido encomenda',
  'cassa ordine afrekenen bestelling kassa til-kassa til-kassen kassen tilaus',
  'zamowienie objednavka pokladna',
);
/** A checkout with more to its name: its steps, its results and its kinds. Not `checkout-counters`. */
const CHECKOUT_NAME =
  /^(?:one(?:step|page)|express|guest|quick|fast|easy|secure|safe|mobile|new|my|shop|store|cart|basket|web)?checkouts?(?:now|pages?|steps?|v|process(?:ing)?|confirm(?:ation|ed)?|success|completed?|finish(?:ed)?|payments?|shipping|delivery|address(?:es)?|billing|review|summary|login|guest|orders?|index|start|sessions?|onepage|express|form|info|information|submit|opc)?$/;
const PLACES_ORDER = /^(?:place|create|submit|complete|confirm|save|finali[sz]e)(?:an|the|my|your)?orders?$/;

const PAYMENT = words(
  'payment payments payment-method payment-information',
  'zahlung bezahlung bezahlen zahlungsart paiement payer pago pagar pagamento betaling',
  'betalen betalning maksu platnosc platba',
  'paypal klarna adyen mollie braintree apple-pay google-pay amazon-pay',
);
/** What a customer's own pages may change without paying: the ways to pay that they have saved. */
const PAYMENT_METHOD = words('payment-method payment-methods add-payment-method');
/** Paying, whatever stands in front of it. A customer's own pages have a list of `payments` too. */
const PAYING = words('pay pay-now order-pay');

const ACCOUNT = words(
  'account accounts my-account myaccount konto mein-konto kundenkonto compte',
  'mon-compte cuenta mi-cuenta conta minha-conta il-mio-account mio-account mijn',
  'mijn-account mijnaccount mitt-konto min-konto moje-konto muj-ucet oma-tili',
);

/**
 * Words that mean the account only when nothing else in the address says otherwise: a sign-in can be
 * a step of the checkout, and one platform's checkout is at `/customer/checkout`.
 */
const PERHAPS_ACCOUNT = words(
  'login log-in signin sign-in wp-login logout log-out signout sign-out register signup sign-up',
  'auth authentication oauth sso users profile identity address addresses address-book',
  'password lost-password forgot-password reset-password password-reset password-recovery change-password',
  'customer customers order-history order-detail order-details order-follow order-slip order-return',
  'order-status order-tracking track-order guest-tracking',
  'anmelden einloggen registrieren connexion inscription iniciar-sesion registro',
  'entrar accedi registrati inloggen registreren logga-in log-ind logg-inn',
  'kirjaudu logowanie rejestracja prihlaseni registrace',
);

/** The words for an order: the checkout on its own, and an order already placed with a number after it. */
const ORDER = words(
  'order bestellung commande pedido encomenda ordine bestelling bestilling',
  'tilaus zamowienie objednavka',
);
/** The orders a customer has placed, when they are read. */
const ORDERS = words(
  'orders bestellungen commandes pedidos encomendas ordini bestellingen',
  'tilaukset zamowienia objednavky',
);
/** What comes after the word for an order when that order is still being made. */
const ORDER_STEPS = words(
  'new create place submit confirm confirmation complete success checkout',
  'address addresses shipping delivery billing review summary step steps start finish process',
);

/**
 * Words that mean buying only where something is sent: `/comprar/` is also where a shop lists its
 * shirts, and `stripe` is also what is on them.
 */
const BUYING = words('buy buy-now purchase kaufen achat compra comprar acquisto stripe');
/** Parts of a name that mean it, where something is sent. */
const BUYING_NAME =
  /checkout|(?:place|create|submit|complete|confirm|save|finali[sz]e)order|order(?:create|submit|place|confirm|complete)|paymentinformation|(?:process|submit|make|confirm|capture|execute)payment/;

/** What comes before the name of something to read: `/products/cart` is a product called "cart". */
const READING = words(
  'product products collections collection category categories product-category',
  'tag product-tag brand brands search',
  'blog blogs news article articles pages guide guides help faq',
  'produkt produkte produit produits producto productos prodotto prodotti',
  'producten kategorie categorie categoria kategoria',
);

/**
 * What stands right behind `/checkout` when that is the basket and no checkout: `/checkout/cart` on
 * Magento and in OpenCart's `route`, and `/checkout/sidebar`, which is Magento's small basket.
 */
const CHECKOUT_BASKET = new Set(['cart', 'sidebar']);

/**
 * Addresses of an order that the words above do not tell, or do not tell in time, as letters between
 * slashes. The engine's guard has the same ones, each with where it is described (`order-endpoints.ts`).
 */
const ORDER_PATHS = [
  /\/module(?:\/pscheckout\/|pscheckout)(?:validate|payment)\//,
  /\/wc\/store\/(?:v\/)?checkout/,
  /\/v\/(?:guestcarts\/[^/]*|carts\/mine)\/(?:order|(?:set)?paymentinformation|shippinginformation|billingaddress)\//,
  /\/api\/[^/]*\/commerce\/(?:orders|checkout)/,
  /\/api\/storefront\/(?:orders|checkouts?)\//,
  /\/internalapi\/v\/checkout\//,
  /\/paypal\/(?:payflow)?express\/placeorder\//,
  /\/checkout\/onepage\/save/,
  /\/checkouts?\/[^/]*\/(?:createorder|orders\/)/,
  /\/wallets\/checkouts/,
];
/** Several changes of a WooCommerce basket in one request. */
const BASKET_PATH = /\/wc\/store\/(?:v\/)?batch\//;

/** The settings in which platforms put the page or the action itself, with `_` and `.` as `-`. */
const SETTINGS = new Set([
  ...['wc-ajax', 'rest-route', 'controller', 'route', 'main-page', 'dispatch', 'target'],
  ...['view', 'task', 'action', 'page', 'pagename'],
]);
/** Settings that say by their name alone that an order is being made, or paid for. */
const BUYING_SETTING = /^(?:checkout|payfororder|orderpay|orderreceived)$|processcheckout|placeorder/;

const LOCALE = /^[a-z]{2}(?:-[a-z]{2})?$/;
/** A file that a page loads. */
const ASSET = /\.(?:css|m?js|map|png|jpe?g|gif|webp|avif|svg|ico|bmp|woff2?|ttf|otf|eot|mp4|webm|mp3|wasm)$/;
/** A program with more path behind it. What follows is not the name of a file. */
const PROGRAM = /\.(?:php\d?|phtml|aspx?|jsp|cgi)\//;

/**
 * The longest address that is read, in characters. Servers take about as much and refuse more. The
 * limit stands because an address costs whoever sends it nothing.
 */
const LONGEST = 8192;

const utf8 = new TextDecoder();

/** Text percent-decoded once, as a server does it. What is no character becomes U+FFFD. */
function decoded(text: string): string {
  if (!text.includes('%')) return text;
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) =>
    utf8.decode(Uint8Array.from(run.slice(1).split('%'), (code) => Number.parseInt(code, 16))),
  );
}

/** What servers make of a text: decoded once, that with every `%XX` left out, and decoded twice. */
function readings(text: string): string[] {
  const once = decoded(text);
  return once.includes('%')
    ? [...new Set([once, once.replace(/%[0-9a-f]{2}/gi, ''), decoded(once)])]
    : [once];
}

/** Small letters without accents, and `_` as `-`, as the lists above are written. */
function plainText(text: string): string {
  let plain = text;
  if (/[^ -~]/.test(plain)) {
    // The marks go first: `normalize` puts them in order, and a long run of them takes it very long.
    plain = plain
      .replace(/\p{M}+/gu, '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/ł/gi, 'l');
  }
  return plain.toLowerCase().replaceAll('_', '-');
}

/** One part of a path, in the forms it is compared in. */
interface Part {
  /** As it is written, but for its case and its accents. */
  text: string;
  /** Up to what a server can cut it at: a path parameter (`;`), an ending (`.php`), a query. */
  name: string;
  /** The letters of that and of the whole: what is left of a word however it is dressed up. */
  letters: [cut: string, whole: string];
}

function partOf(text: string): Part {
  const name = (text.replace(/^[ .]+/, '').split(/[.;?#]/, 1)[0] ?? '').trim();
  return { text, name, letters: [lettersOf(name), lettersOf(text)] };
}

const isOneOf = (list: ReadonlySet<string>, part: Part | undefined): boolean =>
  part !== undefined && (list.has(part.name) || list.has(part.letters[0]) || list.has(part.letters[1]));
const hasName = (pattern: RegExp, part: Part): boolean =>
  part.letters.some((letters) => pattern.test(letters));

/** An order's number: letters, digits and dashes, with at least three digits. */
const isOrderNumber = (part: Part | undefined): boolean =>
  part !== undefined && /^[a-z0-9-]+$/.test(part.name) && (part.name.match(/\d/g)?.length ?? 0) >= 3;

/** Whether the text holds each word after the one before it. */
function holdsInOrder(text: string, wanted: string[]): boolean {
  let from = 0;
  for (const word of wanted) {
    const at = text.indexOf(word, from);
    if (at < 0) return false;
    from = at + word.length;
  }
  return true;
}

/** An address by which the engine's guard knows an order, whatever the method. */
function isOrderPath(parts: Part[], reads: boolean): boolean {
  for (const form of [0, 1] as const) {
    const path = `/${parts.map((part) => part.letters[form]).join('/')}/`;
    if (ORDER_PATHS.some((pattern) => pattern.test(path))) return true;
  }
  // Shopify's own checkout, with whatever comes after it.
  if (parts.some((part, at) => hasName(/^checkouts$/, part) && (at === 0 || !reads))) return true;
  // Wix. The mark in front of its name is what tells it from any other shop's own `/api/`.
  const wix = parts.findIndex((part) => /^[^a-z0-9]*-/.test(part.text) && hasName(/^api$/, part));
  if (wix >= 0 && parts.slice(wix + 1).some((part) => hasName(/checkout|order/, part))) return true;
  // PrestaShop's payment modules: the words can be in one part, or in several.
  const all = parts.map((part) => part.letters[1]).join('');
  if (!reads) return holdsInOrder(all, ['module', 'validation']);
  // What is read can be a product called `led-module-validation-kit`. So there the words have to stand
  // as the shop writes them: `/module/<name>/validation`, or all of it in one part.
  const module = parts.findIndex((part) => hasName(/^modules?$/, part));
  return (
    parts.some((part) => hasName(/^module.*validation$/, part)) ||
    (module >= 0 && parts.slice(module + 1).some((part) => hasName(/^validation$/, part)))
  );
}

/**
 * Whether a part is the name of a post under its date: `/blog/2024/payment`, or `/2024/05/payment` at the
 * top of the site. Below any other word a year is not a post's: `/orders/2024/pay`.
 */
function isDated(parts: Part[], at: number): boolean {
  let year = at - 1;
  while (year > at - 3 && /^\d{1,2}$/.test(parts[year]?.name ?? '')) year -= 1;
  if (!/^(?:19|20)\d\d$/.test(parts[year]?.name ?? '')) return false;
  return year === 0 ? year < at - 1 : isOneOf(READING, parts[year - 1]);
}

/** What the parts of a path say a request is for, or null when they say nothing of the kind. */
function purposeOf(parts: Part[], reads: boolean): 'basket' | 'account' | 'checkout' | null {
  if (isOrderPath(parts, reads)) return 'checkout';
  /** Whether it is the name of something to read, and no step of a purchase. What is sent is not sent to be read. */
  const isNamed = (at: number): boolean => reads && (isOneOf(READING, parts[at - 1]) || isDated(parts, at));
  const first = (list: ReadonlySet<string>): number =>
    parts.findIndex((part, at) => isOneOf(list, part) && !isNamed(at));

  const account = first(ACCOUNT);
  let placed = false;
  for (const [at, part] of parts.entries()) {
    const next = parts[at + 1];
    if (isNamed(at)) continue;
    // Only as it is written, and only that one step: neither what is before it nor what follows is excused.
    if (part.text === 'checkout' && next && CHECKOUT_BASKET.has(next.text)) continue;
    const own = account >= 0 && account < at;
    if (isOneOf(PAYING, part) || hasName(PLACES_ORDER, part)) return 'checkout';
    if (isOneOf(ORDER, part) || isOneOf(ORDERS, part)) {
      if (reads) {
        const isOrder = isOneOf(ORDER, part);
        // `/order` and `/bestellung` are where a shop takes the order, and `/orders` where it lists them.
        const isPage = isOrder && (next === undefined || isOneOf(CHECKOUT, part)) && !isOrderNumber(next);
        if (!own && (isPage || isOneOf(ORDER_STEPS, next) || isOneOf(BASKET, next))) return 'checkout';
        placed = true;
        continue;
      }
      // Sending something to an order places it, pays for it or changes it. Only one that is among the
      // customer's own pages, with its number, is known to have been placed.
      if (!own || !/^\d|\d\d/.test(next?.name ?? '')) return 'checkout';
      placed = true;
      continue;
    }
    if (isOneOf(CHECKOUT, part) || hasName(CHECKOUT_NAME, part)) return 'checkout';
    if (isOneOf(PAYMENT, part)) {
      if (!own || (!reads && !isOneOf(PAYMENT_METHOD, part))) return 'checkout';
      continue;
    }
    if (!reads && (isOneOf(BUYING, part) || hasName(BUYING_NAME, part))) return 'checkout';
  }

  if (account >= 0) return 'account';
  const basket = first(BASKET);
  const reading = reads ? parts.findIndex((part) => isOneOf(READING, part)) : -1;
  if (basket >= 0 && (reading < 0 || basket < reading)) return 'basket';
  // "bag" is a kind of product too, so it counts only where a page of its own would be.
  if (reading < 0 && (parts[0]?.name === 'bag' || parts.at(-1)?.name === 'bag')) return 'basket';
  if (BASKET_PATH.test(`/${parts.map((part) => part.letters[0]).join('/')}/`)) return 'basket';
  return placed || first(PERHAPS_ACCOUNT) >= 0 ? 'account' : null;
}
type Purpose = ReturnType<typeof purposeOf>;
const RANK = { basket: 1, account: 2, checkout: 3 } as const;
const stricter = (one: Purpose, other: Purpose): Purpose =>
  (one ? RANK[one] : 0) >= (other ? RANK[other] : 0) ? one : other;

/** What a path is for, and whether it is a file that a page loads. */
function purposeOfPath(raw: string, reads: boolean): { purpose: Purpose; isFile: boolean } {
  let purpose: Purpose = null;
  let isFile = false;
  for (const reading of readings(raw)) {
    // Some servers take a backslash for a slash, and others take it out.
    const plain = plainText(reading);
    for (const path of plain.includes('\\') ? [plain.replaceAll('\\', '/'), plain] : [plain]) {
      const texts = path.split('/').filter((text) => text.trim() !== '');
      /** The path with each `..` followed, as most servers do. */
      const followed: string[] = [];
      let hasDots = false;
      for (const text of texts) {
        const step = text.split(';', 1)[0];
        if (step === '..') followed.pop();
        if (step === '..' || step === '.') hasDots = true;
        else followed.push(text);
      }
      const unfollowed = hasDots ? texts.filter((text) => !/^\.{1,2}(?:;|$)/.test(text)) : followed;
      for (const list of hasDots ? [followed, unfollowed] : [followed]) {
        let parts = list.map(partOf);
        // `/pa-go` has the form of a locale, and is a word for paying.
        if (LOCALE.test(parts[0]?.text ?? '') && !purposeOf(parts.slice(0, 1), reads)) parts = parts.slice(1);
        // Up to a path parameter: `/checkout;x.css` is the checkout to a server that cuts there.
        const file = (list.at(-1) ?? '').split(/[\0;]/, 1)[0]?.trim() ?? '';
        if (reads && ASSET.test(file) && !PROGRAM.test(path)) {
          // Shopify's data has the ending of a script: /cart.js, /cart/add.js, /products/<handle>.js.
          const isData = parts[0]?.name === 'cart' || list.at(-2) === 'products';
          if (!isData || !file.endsWith('.js')) {
            isFile = true;
            if (isOrderPath(parts, reads)) purpose = 'checkout';
            continue;
          }
        }
        purpose = stricter(purpose, purposeOf(parts, reads));
      }
    }
  }
  return { purpose, isFile };
}

/** What one setting of the query is for, by its name and by a value that names a page or an action. */
function purposeOfSetting(name: string, value: string, reads: boolean): Purpose {
  if (BUYING_SETTING.test(lettersOf(name))) return 'checkout';
  if (name === 'add-to-cart') return 'basket';
  if (!SETTINGS.has(name)) return null;
  let purpose: Purpose = null;
  for (const reading of readings(value.replaceAll('+', ' '))) {
    const plain = plainText(reading);
    const letters = lettersOf(plain);
    const parts = plain
      .split(/[/\\.|]/)
      .filter((text) => text.trim() !== '')
      .map(partOf);
    purpose = stricter(purpose, purposeOf(parts, reads));
    if (/addtocart/.test(letters)) purpose = stricter(purpose, 'basket');
    const last = parts.at(-1);
    if (last && hasName(BUYING_NAME, last)) purpose = 'checkout';
    if (name === 'wc-ajax') {
      if (/checkout|order|pay/.test(letters)) purpose = 'checkout';
      else if (letters.includes('cart')) purpose = stricter(purpose, 'basket');
    } else if (name === 'rest-route') {
      if (holdsInOrder(letters, ['wc', 'store', 'checkout'])) purpose = 'checkout';
    } else if (name === 'controller') {
      // PrestaShop's list of a customer's orders. On its own the word is also a page about the shop.
      if (letters === 'history') purpose = stricter(purpose, 'account');
      const isPlaced = reads && purpose === 'account';
      if (/validat(?:e|ion)/.test(letters) || (letters.includes('order') && !isPlaced)) purpose = 'checkout';
    } else continue;
    // Some servers take marks like these out of a value, and letters with them. No page's name has one.
    if (/[<>%]/.test(decoded(value))) purpose = 'checkout';
  }
  return purpose;
}

/**
 * The settings of a query. A name is read decoded once and twice, in small letters, up to a null byte,
 * and with the marks that PHP makes `_` of all as `-`: a space, a point, `_` itself, and a bracket
 * that is not closed. A bracket that is closed ends the name, and what is in it is a value too.
 */
function settingsOf(query: string): [name: string, value: string][] {
  const found: [string, string][] = [];
  // Some servers part settings at `;` as well. A value that holds one is read whole and in pieces.
  const pieces = new Set([...query.split('&'), ...query.split(/[&;]/)]);
  for (const piece of pieces) {
    const at = piece.indexOf('=');
    const value = at < 0 ? '' : piece.slice(at + 1);
    for (const reading of readings((at < 0 ? piece : piece.slice(0, at)).replaceAll('+', ' '))) {
      const [given = ''] = plainText(reading).trimStart().split('\0', 1);
      const open = given.indexOf('[');
      const close = open < 0 ? -1 : given.indexOf(']', open);
      const name = (close < 0 ? given : given.slice(0, open)).replace(/[ .[]/g, '-');
      found.push([name, value]);
      if (close >= 0) found.push([name, given.slice(open + 1, close)]);
    }
  }
  return found;
}

/** What a request is for. `path` is the address as a log or a request has it, with its query or without. */
export function classifyAction(method: string, path: string): Action {
  // It cannot be told, so it is the most that it could be. A read counts as well: some place an order.
  if (path.length > LONGEST) return 'checkout';
  const verb = method.toUpperCase();
  const isWhole = /^[a-z][a-z0-9+.-]*:\/\//i.test(path);
  const address = isWhole ? path.replace(/^[^:]*:\/\/[^/?#\\]*/, '') || '/' : path;
  if (address === '' || address === '*') return 'other';
  const [whole = ''] = address.split('#', 1);
  const mark = whole.indexOf('?');
  const settings = mark === -1 ? [] : settingsOf(whole.slice(mark + 1));
  // WordPress and others let a setting say what the method is, whatever the request's own is.
  const isChanged = settings.some(
    ([name, value]) => name === '-method' && !/^(?:get|head|options)?$/i.test(decoded(value)),
  );
  // Asking what may be asked does nothing.
  if (verb === 'OPTIONS' && !isChanged) return 'other';
  const reads = (verb === 'GET' || verb === 'HEAD') && !isChanged;

  let { purpose, isFile } = purposeOfPath(mark === -1 ? whole : whole.slice(0, mark), reads);
  for (const [name, value] of settings) {
    if (purpose === 'checkout') break;
    purpose = stricter(purpose, purposeOfSetting(name, value, reads));
  }
  if (purpose) return purpose;
  // An address that is none, such as a broken line of a log has, says nothing.
  return reads && !isFile && /^[/?]/.test(address) ? 'discovery' : 'other';
}
