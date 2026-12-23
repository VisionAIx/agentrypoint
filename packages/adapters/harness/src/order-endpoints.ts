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
 * The table is matched loosely, so that however a shop's server rewrites an address, an order
 * address is refused. The path and every value an entry tests are read three ways (`readings`): as
 * the server gives them, decoded once; with every `%XX` deleted; and decoded twice. Each reading is
 * compared by its skeleton (`skeleton`): lower-cased, without accents, and with every character that
 * is not a letter deleted, so a hyphen, a null byte, `\0`, a digit, a space or a final newline
 * changes nothing. A parameter's value matches when its skeleton contains the entry's words, in
 * order, and PrestaShop's validation path when the whole path's skeleton contains `module` and then
 * `validation`. Every other path entry is compared segment by segment, a segment's skeleton equal to
 * the entry's word, so that a product whose slug merely contains "order" is not refused. A request
 * matches if any reading does.
 *
 * What that covers, exactly: a server that deletes characters other than letters, cuts a value or
 * embeds it in a longer one can only turn a value that already contains the word into the word, so
 * such rewriting can cause a false refusal, never a missed order. A server that deletes letters as
 * well could make the word from a value that does not contain it: WordPress's `sanitize_text_field`
 * strips tags and deletes `%XX` until none is left. So a value of a parameter an entry names that
 * holds `<`, `>` or `%` once decoded matches that entry outright (`UNJUDGEABLE`). Rewriting that
 * invents letters or changes them is not covered.
 *
 * A parameter's name is not read loosely: it is read as PHP reads it (`phpName`). Nor is Wix's
 * `/_api/` read as a skeleton, which would be any shop's own `/api/`: its first segment is an exact
 * step (`=`). The segment, decoded once and decoded twice, lower-cased, with every character deleted
 * that is not a letter, a digit or `_`, whole and cut at its first `;`, must be `_api` in one of
 * those readings (`exactReadings`). That keeps the underscore that tells Wix apart. It covers a
 * server that deletes other characters, decodes once more or drops a path parameter; not one that
 * deletes a letter, a digit or the underscore. The entry does not create orders: it is not one of
 * the addresses refused on every journey, only on a journey that stops before the checkout.
 *
 * One decision takes time in proportion to the path's length: each distinct segment is read once,
 * and `**` remembers, for each segment, whether the steps after it match there or later.
 */

/**
 * A path, segment by segment. Each way is a list of steps matched against consecutive segments'
 * skeletons: a word the skeleton equals, several separated by `|`, a word ending in `*` that the
 * skeleton starts with (where the platform's own address goes on after the word), `~word` for a
 * skeleton that contains the word, `*` for any one segment, `**` for any number of them, `@locale`
 * for a language segment (two or four letters) and `$` for the end of the path. `=word` is exact
 * about the characters that tell a platform apart: the segment decoded once or twice, lower-cased,
 * with everything but letters, digits and `_` deleted, whole or cut at its first `;`, equals the word
 * (Wix's `_api`, whose skeleton `api` would take any shop's own `/api/`).
 */
export interface SegmentRule {
  /** Whether a way starts at the path's first segment or anywhere in it. */
  at: 'start' | 'anywhere';
  ways: string[][];
}

export interface OrderEndpoint {
  platform: string;
  /** What the address does. */
  what: string;
  /** The path, segment by segment, without the query: for example `/cart`. */
  segments?: SegmentRule;
  /** Words the skeleton of the whole path contains, in order, separated by spaces. */
  pathContains?: string;
  /**
   * Parameters the query or the form must carry, by lower-case name as PHP gives it, in any order
   * and among any others. Each is a list of ways, each of words separated by spaces: a value given
   * for that name matches when a reading's skeleton contains one way's words, in order. With a path
   * rule, both must match.
   */
  query?: Record<string, string[]>;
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
    segments: {
      at: 'start',
      ways: [['checkouts'], ['@locale', 'checkouts'], ['checkout', '$'], ['@locale', 'checkout', '$']],
    },
    source:
      'shopify.dev: Checkout (checkout addresses are /checkouts/...); themes send customers to /checkout',
    confirmed: true,
  },
  {
    platform: 'Shopify',
    what: 'The cart form submitted with its "checkout" button, which starts a checkout',
    segments: {
      at: 'start',
      ways: [
        ['cart', '$'],
        ['@locale', 'cart', '$'],
      ],
    },
    body: /(?:^|&)checkout=/i,
    source: 'shopify.dev: themes, cart template ("a button with name=checkout" in the cart form)',
    confirmed: true,
  },
  {
    platform: 'Shopify',
    what: 'Accelerated checkout buttons ("Buy it now", wallets), which create a checkout directly',
    segments: { at: 'start', ways: [['wallets', 'checkouts*']] },
    source: 'Seen in the requests of Shopify dynamic checkout buttons; not in the public reference',
    confirmed: false,
  },
  {
    platform: 'WooCommerce',
    what: 'The classic checkout form, sent by script',
    query: { 'wc-ajax': ['checkout', 'completeorder'] },
    createsOrder: true,
    source: 'WooCommerce core, WC_AJAX: the "checkout" endpoint of wc-ajax',
    confirmed: true,
  },
  {
    platform: 'WooCommerce',
    what: 'The Store API checkout, used by the block checkout, which places the order',
    segments: {
      at: 'anywhere',
      ways: [
        ['wpjson', 'wc', 'store', 'checkout*'],
        ['wpjson', 'wc', 'store', 'v', 'checkout*'],
      ],
    },
    createsOrder: true,
    source: 'WooCommerce Store API documentation: POST /wc/store/v1/checkout',
    confirmed: true,
  },
  {
    platform: 'WooCommerce',
    what: 'The Store API checkout, asked for by the rest_route parameter, which places the order',
    query: { rest_route: ['wc store checkout'] },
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
    segments: { at: 'anywhere', ways: [['orderpay']] },
    source: 'WooCommerce core: the order-pay endpoint of the checkout page',
    confirmed: true,
  },
  {
    platform: 'Magento and Adobe Commerce',
    what: 'The REST calls that place the order: with the payment, or on their own',
    segments: {
      at: 'anywhere',
      ways: [
        ['v', 'guestcarts', '*', 'paymentinformation|order'],
        ['v', 'carts', 'mine', 'paymentinformation|order'],
      ],
    },
    createsOrder: true,
    source: 'developer.adobe.com/commerce: REST tutorial "Order processing", create an order',
    confirmed: true,
  },
  {
    platform: 'Magento and Adobe Commerce',
    what: 'The REST calls that save an address or a payment method before the order is placed',
    segments: {
      at: 'anywhere',
      ways: [
        ['v', 'guestcarts', '*', 'setpaymentinformation|shippinginformation|billingaddress'],
        ['v', 'carts', 'mine', 'setpaymentinformation|shippinginformation|billingaddress'],
      ],
    },
    source: 'developer.adobe.com/commerce: REST tutorial "Order processing", create an order',
    confirmed: true,
  },
  {
    platform: 'Magento and Adobe Commerce',
    what: 'The GraphQL mutation that places the order',
    segments: { at: 'anywhere', ways: [['graphql', '$']] },
    body: /\bplaceOrder\b|\bsetPaymentMethodAndPlaceOrder\b/,
    createsOrder: true,
    source: 'developer.adobe.com/commerce: GraphQL, placeOrder mutation',
    confirmed: true,
  },
  {
    platform: 'Magento and Adobe Commerce',
    what: 'PayPal Express placing the order, on a read as well; what follows is only its parameters',
    segments: { at: 'anywhere', ways: [['paypal', 'express|payflowexpress', 'placeorder']] },
    createsOrder: true,
    source:
      'Magento 2 core: Magento\\Paypal\\Controller\\Express\\AbstractExpress\\PlaceOrder, execute(), used by Express and Payflowexpress',
    confirmed: true,
  },
  {
    platform: 'Magento 1',
    what: 'The one-page checkout saving the order itself',
    segments: { at: 'anywhere', ways: [['checkout', 'onepage', 'saveorder']] },
    createsOrder: true,
    source: 'Magento 1 core: Mage_Checkout_OnepageController, saveOrderAction',
    confirmed: true,
  },
  {
    platform: 'Magento 1',
    what: 'The one-page checkout saving an address, a shipping method or a payment method',
    segments: { at: 'anywhere', ways: [['checkout', 'onepage', 'save*']] },
    source: 'Magento 1 core: Mage_Checkout_OnepageController, the save actions',
    confirmed: true,
  },
  {
    platform: 'BigCommerce',
    what: 'The storefront call that creates the order from a checkout',
    segments: { at: 'anywhere', ways: [['api', 'storefront', 'checkouts', '*', 'orders']] },
    createsOrder: true,
    source: 'developer.bigcommerce.com: REST Storefront API, Checkouts, create an order',
    confirmed: true,
  },
  {
    platform: 'BigCommerce',
    what: 'The storefront calls that add an address to a checkout and read or create orders',
    segments: { at: 'anywhere', ways: [['api', 'storefront', 'orders|checkout|checkouts']] },
    source: 'developer.bigcommerce.com: REST Storefront API, Checkouts and Orders',
    confirmed: true,
  },
  {
    platform: 'BigCommerce',
    what: 'The built-in one-page checkout submitting the order',
    segments: { at: 'anywhere', ways: [['internalapi', 'v', 'checkout']] },
    createsOrder: true,
    source:
      'Seen in the requests of the BigCommerce optimised one-page checkout; not in the public reference',
    confirmed: false,
  },
  {
    platform: 'PrestaShop',
    what: 'The order (checkout) controller',
    query: { controller: ['order'] },
    source: 'devdocs.prestashop-project.org: front controllers, OrderController',
    confirmed: true,
  },
  {
    platform: 'PrestaShop',
    what: "A payment module's validation controller, which creates the order",
    // The whole path, not segment by segment: the Dispatcher's friendly-address rule puts both words
    // in one segment (`module-x-validation`), and it decodes the path before cutting it at `?`.
    pathContains: 'module validation',
    createsOrder: true,
    source: 'devdocs.prestashop-project.org: payment modules, the validation front controller',
    confirmed: true,
  },
  {
    platform: 'PrestaShop',
    what: "A payment module's validation controller, asked for by a parameter, which creates the order",
    // Whatever `fc` or the path says. PrestaShop takes the controller from a form's fields, from the
    // query and from its routes, and checks them unevenly: a form's `controller=?` fails its check,
    // the `module/{module}` route then sets fc=module, and the controller falls back to the query's.
    query: { controller: ['validation'] },
    createsOrder: true,
    source:
      'devdocs.prestashop-project.org: payment modules, the validation front controller (index.php?fc=module)',
    confirmed: true,
  },
  {
    platform: 'PrestaShop',
    what: "PrestaShop Checkout's controller, which is named validate and creates the order, on a read as well",
    // By its segments: the module's own files are below `/modules/ps_checkout/`, and a page loads them.
    segments: {
      at: 'anywhere',
      ways: [['module', 'pscheckout', 'validate'], ['modulepscheckoutvalidate']],
    },
    createsOrder: true,
    source: 'PrestaShopCorp/ps_checkout: controllers/front/validate.php, which runs CreateOrderProcessor',
    confirmed: true,
  },
  {
    platform: 'PrestaShop',
    what: "PrestaShop Checkout's validate controller, asked for by a parameter, which creates the order",
    // Whatever `module` says, for the reason that `validation` is refused whatever `fc` says.
    query: { controller: ['validate'] },
    createsOrder: true,
    source: 'PrestaShopCorp/ps_checkout: controllers/front/validate.php, which runs CreateOrderProcessor',
    confirmed: true,
  },
  {
    platform: 'PrestaShop',
    what: "PrestaShop Checkout's payment controller, which takes an approved payment and creates the order, on a read as well",
    segments: {
      at: 'anywhere',
      ways: [['module', 'pscheckout', 'payment'], ['modulepscheckoutpayment']],
    },
    createsOrder: true,
    source: 'PrestaShopCorp/ps_checkout: controllers/front/payment.php, postProcess() and createOrder()',
    confirmed: true,
  },
  {
    platform: 'PrestaShop',
    what: "PrestaShop Checkout's payment controller, asked for by parameters, which creates the order",
    // With its module's name: of another module, `payment` is the page that shows how to pay.
    query: { module: ['pscheckout'], controller: ['payment'] },
    createsOrder: true,
    source: 'PrestaShopCorp/ps_checkout: controllers/front/payment.php, postProcess() and createOrder()',
    confirmed: true,
  },
  {
    platform: 'Wix',
    what: 'Creating an order from a checkout',
    segments: { at: 'anywhere', ways: [['checkout|checkouts', '*', 'createorder*']] },
    createsOrder: true,
    source: 'dev.wix.com: eCommerce Checkout API, Create Order From Checkout',
    confirmed: true,
  },
  {
    platform: 'Squarespace',
    what: 'The call that submits the order',
    segments: { at: 'anywhere', ways: [['api', '*', 'commerce', 'orders*']] },
    createsOrder: true,
    source: 'Seen in the requests of Squarespace Commerce checkout; not in the public reference',
    confirmed: false,
  },
  {
    platform: 'Squarespace',
    what: 'The checkout page',
    segments: { at: 'anywhere', ways: [['api', '*', 'commerce', 'checkout*']] },
    source: 'Seen in the requests of Squarespace Commerce checkout; not in the public reference',
    confirmed: false,
  },
  // `_api` keeps its underscore (an exact step): as a skeleton it would be `api`, and take a shop's
  // own `/api/` calls whose names merely hold "order" or "checkout".
  {
    platform: 'Wix',
    what: "The site's own checkout and order calls",
    segments: { at: 'anywhere', ways: [['=_api', '**', '~checkout|order']] },
    source:
      'Seen in the requests of Wix stores. The on-site /_api/ addresses are not documented and are matched broadly',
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

/** The order words as skeletons: `zur-kasse` is `zurkasse`, and a segment's skeleton must equal one. */
const ORDER_SKELETONS = new Set([...ORDER_SEGMENTS].map(skeleton));

/** Words run together in a segment's skeleton that place or confirm an order: `place-order`, `createOrder`. */
const ORDER_WORDS =
  /(?:place|create|submit|complete|confirm|save|finali[sz]e)order|order(?:create|submit|place|confirm|complete)|paymentinformation/;

/**
 * Text lower-cased, without accents and with every character that is not a letter deleted: a
 * hyphen, an underscore, a null byte, `\0`, a digit, a space, a newline, `%` and every other mark.
 * `zam%C3%B3wienie` decoded is `zamowienie`, and `valid-ation` is `validation`.
 */
export function skeleton(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/gi, 'l')
    .toLowerCase()
    .replace(/[^a-z]/g, '');
}

/**
 * The three readings of a value or a path as its server gives it (decoded once, or as PHP gives a
 * multipart value): as given, with every `%XX` deleted (as WordPress's `sanitize_text_field` does),
 * and decoded once more. Each can only be wider than what a server that deletes, cuts or embeds reads.
 */
export function readings(given: string): string[] {
  return [given, given.replace(/%[0-9a-f]{2}/gi, ''), decodedOnce(given)];
}

/** True when the text holds each word, in order, each after the one before it. */
function containsInOrder(text: string, words: string): boolean {
  let from = 0;
  for (const word of words.split(' ')) {
    const at = text.indexOf(word, from);
    if (at < 0) return false;
    from = at + word.length;
  }
  return true;
}

/**
 * Markup or a percent sign in a value as its server has it (decoded once). Some servers delete such
 * characters together with letters: WordPress's `sanitize_text_field` strips tags and deletes `%XX`
 * until none is left. Such a value cannot be judged by its letters.
 */
const UNJUDGEABLE = /[<>%]/;

/**
 * A value matches one of an entry's ways when one of its readings' skeletons holds that way's words,
 * and matches any entry when it holds markup or a percent sign (`UNJUDGEABLE`): no platform's action
 * or controller name holds one.
 */
function valueMatches(ways: string[], value: string): boolean {
  if (UNJUDGEABLE.test(value)) return true;
  return readings(value).some((reading) => {
    const letters = skeleton(reading);
    return ways.some((words) => containsInOrder(letters, words));
  });
}

/**
 * A path segment in one reading: its plain text, lower-cased and without accents, and its skeleton;
 * and, where they are known, the readings an exact step compares (`exact`).
 */
interface Segment {
  plain: string;
  skeleton: string;
  exact?: string[];
}

/** `compute`, worked out once for each text: a long path that repeats a segment costs no more for it. */
function once<T>(compute: (text: string) => T): (text: string) => T {
  const known = new Map<string, T>();
  return (text) => {
    let value = known.get(text);
    if (value === undefined) {
      value = compute(text);
      known.set(text, value);
    }
    return value;
  };
}

/**
 * What an exact step compares, from a segment's decoded readings: each lower-cased with every
 * character deleted that is not a letter, a digit or `_`, both whole and cut at its first `;` (a
 * path parameter, which some servers drop). The characters that tell a platform apart (Wix's
 * underscore) are kept. A server that deletes any other character is covered; one that deletes a
 * letter, a digit or `_` is not.
 */
function exactReadings(decoded: string[]): string[] {
  return decoded
    .flatMap((text) => [text, text.split(';', 1)[0] ?? text])
    .map((text) => text.toLowerCase().replace(/[^\p{L}\p{N}_]/gu, ''));
}

/** Lower-cased and without accents, nothing deleted: how a basket word is recognised. */
function plainText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/gi, 'l')
    .toLowerCase();
}

/**
 * The path's segments in each reading, split after decoding and before it, so that `%2F` counts
 * either way. `rawPath` is the path as written in the address. An exact step compares a segment
 * decoded once and twice (`exactReadings`). A segment split before decoding is one of the address's
 * own, so both are known in every reading. One split after decoding is known decoded once and
 * twice in the first reading (the path decoded once), and decoded twice in the third.
 */
function pathLists(rawPath: string, pathReadings: string[]): Segment[][] {
  // Each distinct text is read once, however often the path repeats it.
  const letters = once((text) => ({ plain: plainText(text), skeleton: skeleton(text) }));
  const segment = (text: string, exact: string[] | undefined): Segment => ({ ...letters(text), exact });
  const exactOnceAndTwice = once((text) => exactReadings([text, decodedOnce(text)]));
  const exactTwice = once((text) => exactReadings([text]));
  // The address's own segments: each decoded once, then read every way, once for all three readings.
  const own = once((part) => {
    const decoded = decodedOnce(part);
    return { readings: readings(decoded), exact: exactOnceAndTwice(decoded) };
  });
  const raw = rawPath.split('/').map(own);
  const lists: Segment[][] = [];
  // A list the same as one already kept would only be matched again, to the same end.
  const keep = (list: Segment[]): void => {
    if (!lists.some((kept) => sameSegments(kept, list))) lists.push(list);
  };
  pathReadings.forEach((reading, index) => {
    const exactAfter = (text: string): string[] | undefined =>
      index === 0 ? exactOnceAndTwice(text) : index === 2 ? exactTwice(text) : undefined;
    const after: Segment[] = [];
    for (const text of reading.split('/')) if (text !== '') after.push(segment(text, exactAfter(text)));
    keep(after);
    const before: Segment[] = [];
    for (const part of raw) {
      const text = part.readings[index] ?? '';
      if (text !== '') before.push(segment(text, part.exact));
    }
    keep(before);
  });
  return lists;
}

/** Two lists of segments that any way matches alike: the same text, read the same, in the same order. */
function sameSegments(one: Segment[], other: Segment[]): boolean {
  if (one.length !== other.length) return false;
  for (let index = 0; index < one.length; index++) {
    const a = one[index] as Segment;
    const b = other[index] as Segment;
    if (a.plain !== b.plain || a.skeleton !== b.skeleton || a.exact !== b.exact) return false;
  }
  return true;
}

/** A step of a way, read once from how the table writes it (see `SegmentRule`). */
type Step =
  | { kind: 'one' }
  | { kind: 'many' }
  | { kind: 'end' }
  | { kind: 'locale' }
  | { kind: 'exact'; word: string }
  | { kind: 'contains'; words: string[] }
  | { kind: 'words'; whole: string[]; starts: string[] };

function readStep(step: string): Step {
  if (step === '*') return { kind: 'one' };
  if (step === '**') return { kind: 'many' };
  if (step === '$') return { kind: 'end' };
  if (step === '@locale') return { kind: 'locale' };
  if (step.startsWith('=')) return { kind: 'exact', word: step.slice(1) };
  if (step.startsWith('~')) return { kind: 'contains', words: step.slice(1).split('|') };
  const words = step.split('|');
  return {
    kind: 'words',
    whole: words.filter((word) => !word.endsWith('*')),
    starts: words.filter((word) => word.endsWith('*')).map((word) => word.slice(0, -1)),
  };
}

/** Each way's steps, read once. */
const STEPS = new WeakMap<string[], Step[]>();

function stepsOf(way: string[]): Step[] {
  let steps = STEPS.get(way);
  if (steps === undefined) {
    steps = way.map(readStep);
    STEPS.set(way, steps);
  }
  return steps;
}

/** Whether one segment matches a step that takes one segment. */
function stepMatches(step: Step, segment: Segment): boolean {
  const letters = segment.skeleton;
  switch (step.kind) {
    case 'one':
      return true;
    // An exact step: one of the segment's exact readings, never its skeleton.
    case 'exact':
      return segment.exact?.includes(step.word) ?? false;
    case 'locale':
      return letters.length === 2 || letters.length === 4;
    case 'contains':
      for (const word of step.words) if (letters.includes(word)) return true;
      return false;
    case 'words':
      if (step.whole.includes(letters)) return true;
      for (const word of step.starts) if (letters.startsWith(word)) return true;
      return false;
    default:
      return false;
  }
}

/**
 * True when the way's steps match the segments from the first, or from any one. Every step takes one
 * segment, except `$`, which takes none, and `**`, which takes any number. Whether the steps after a
 * `**` match from a given segment or a later one is worked out once and kept, so the time taken
 * grows with the path's length, not with its square, however many segments `**` could take.
 */
function wayMatches(steps: Step[], list: Segment[], anywhere: boolean): boolean {
  const count = list.length;
  /** For a `**` step and a segment: 0 not yet known, 1 the steps after it match there or later, 2 not. */
  let known: Uint8Array | null = null;
  const from = (first: number, at: number): boolean => {
    let position = at;
    for (let index = first; index < steps.length; index++) {
      const step = steps[index] as Step;
      if (step.kind === 'end') return position === count;
      if (step.kind === 'many') return fromHereOrLater(index, position);
      const segment = list[position];
      if (segment === undefined || !stepMatches(step, segment)) return false;
      position++;
    }
    return true;
  };
  const fromHereOrLater = (index: number, at: number): boolean => {
    known ??= new Uint8Array(steps.length * (count + 1));
    const row = index * (count + 1);
    let position = at;
    let found = false;
    for (; position <= count; position++) {
      const seen = known[row + position] ?? 0;
      if (seen !== 0) {
        found = seen === 1;
        break;
      }
      if (from(index + 1, position)) {
        found = true;
        break;
      }
    }
    // Every segment walked over has the answer of the one the walk stopped at.
    for (let walked = at; walked <= Math.min(position, count); walked++) known[row + walked] = found ? 1 : 2;
    return found;
  };
  if (!anywhere) return from(0, 0);
  for (let at = 0; at < count; at++) if (from(0, at)) return true;
  return false;
}

/** True when one of the rule's ways matches the segments, from the start or anywhere. */
function segmentsMatch(rule: SegmentRule, list: Segment[]): boolean {
  return rule.ways.some((way) => wayMatches(stepsOf(way), list, rule.at === 'anywhere'));
}

/** Lower-case, percent-decoded and without accents, so `zam%C3%B3wienie` reads as `zamowienie`. */
export function plainSegment(segment: string): string {
  let text = segment;
  try {
    text = decodeURIComponent(segment);
  } catch {
    // Not valid percent-encoding: use it as it is.
  }
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/gi, 'l')
    .toLowerCase();
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

const utf8 = new TextDecoder();

/**
 * Text percent-decoded once, as a server decodes it: `%76` is `v`, and `%2576` is `%76`, not `v`.
 * Bytes that are not UTF-8 become U+FFFD, and an incomplete `%` is kept as it is.
 */
export function decodedOnce(text: string): string {
  if (!text.includes('%')) return text;
  return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
    const bytes = run.slice(1).split('%');
    // One byte below 0x80 is that character, as UTF-8 decodes it, without the decoder's cost.
    if (bytes.length === 1) {
      const byte = Number.parseInt(bytes[0] ?? '', 16);
      if (byte < 0x80) return String.fromCharCode(byte);
    }
    return utf8.decode(Uint8Array.from(bytes, (hex) => Number.parseInt(hex, 16)));
  });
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

/** An address read for the table: its path in every reading, and its query's parameters. */
export interface ReadAddress {
  /** The path, decoded once. */
  path: string;
  /** The skeleton of the whole path, in each reading. */
  wholes: string[];
  /** The path's segments, in each reading, split before decoding and after it: each list once. */
  lists: Segment[][];
  /** The query's parameters in order, each name as PHP gives it and each value decoded once. */
  params: Param[];
  /** The parameters written out again as `name=value&...`, decoded, for the rules known by a body. */
  query: string;
}

/**
 * Read an address for the table: the path decoded once and in its other readings, the query split
 * into parameters (`+` is a space) and each decoded once. Null for an address that cannot be read.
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
  const path = decodedOnce(url.pathname);
  const pathReadings = readings(path);
  return {
    path: path.replaceAll('\0', ''),
    wholes: pathReadings.map(skeleton),
    lists: pathLists(url.pathname, pathReadings),
    params,
    query: params.map(([name, value]) => `${name}=${value}`).join('&'),
  };
}

/**
 * A body as its server may read it: the raw text, the text decoded once as a form's, and, when it
 * parses as JSON, every string in it as JSON decodes it, so that `placeOrder` is `placeOrder`.
 * An entry known by its body matches if any of these does.
 */
function bodyTexts(body: string | null | undefined): string[] {
  const text = body ?? '';
  return [text, decodedOnce(text.replace(/\+/g, ' ')), ...jsonStrings(text)];
}

/**
 * Every string in a text that parses as JSON, each name and each value, decoded. Walked without
 * recursion, so that a body nested however deep is read whole and cannot throw. None for a text
 * that does not parse: its raw text is read all the same.
 */
function jsonStrings(text: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const found: string[] = [];
  const pending: unknown[] = [parsed];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === 'string') {
      found.push(value);
    } else if (Array.isArray(value)) {
      for (const item of value) pending.push(item);
    } else if (value !== null && typeof value === 'object') {
      for (const [name, item] of Object.entries(value)) {
        found.push(name);
        pending.push(item);
      }
    }
  }
  return found;
}

/**
 * True when the address matches the entry's path and every parameter it names, from the query or
 * from the fields of the body: PrestaShop reads a form's fields before the query, and WordPress
 * reads both.
 */
function addressMatches(entry: OrderEndpoint, read: ReadAddress, fields: Param[]): boolean {
  const { segments, pathContains } = entry;
  if (segments && !read.lists.some((list) => segmentsMatch(segments, list))) return false;
  if (pathContains && !read.wholes.some((whole) => containsInOrder(whole, pathContains))) return false;
  const given = [...read.params, ...fields];
  for (const [name, ways] of Object.entries(entry.query ?? {})) {
    if (!given.some(([key, said]) => key === name && valueMatches(ways, said))) return false;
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
  const texts = bodyTexts(body);
  const fields = formFields(body, type) ?? [];
  for (const entry of ORDER_ENDPOINTS) {
    if (!addressMatches(entry, read, fields)) continue;
    const { body: rule } = entry;
    if (rule && !texts.some((text) => rule.test(text))) continue;
    return { platform: entry.platform, what: entry.what };
  }
  // Magento adds to the basket at /checkout/cart/add: what comes after a basket word is a basket
  // action, so only the part of the path after the last one is looked at. A basket word is known by
  // its plain text, never loosely: reading more segments as the basket would hide order words.
  for (const list of read.lists) {
    let from = 0;
    for (const [index, segment] of list.entries()) if (BASKET_SEGMENTS.has(segment.plain)) from = index + 1;
    const after = list.slice(from);
    if (after.some(({ skeleton: s }) => ORDER_SKELETONS.has(s) || ORDER_WORDS.test(s))) {
      return { platform: 'any shop', what: 'An address whose path names a checkout, an order or a payment' };
    }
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
