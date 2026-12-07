/**
 * Where in a purchase journey a page is, and which controls would pay. Pure: no browser.
 *
 * Both feed safety rules. `stop_before` ends a run when its step is reached, and the harness
 * refuses any click or submit that would pay, whatever the model asked for.
 *
 * A step is recognised from several signals, and any one is enough. Most do not depend on the
 * language of the shop: the fields a page asks for, the way it offers payment methods, the
 * controls and addresses the common platforms use. The words in an address and on a button are
 * signals too, in English and the main European languages, but they are not the gate.
 */
import type { Journey } from '@agentrypoint/spec';
import { plainSegment } from './order-endpoints.ts';

export type JourneyStep = 'basket' | 'checkout' | 'payment';

/** What the page itself shows about checkout and payment, read by the observer. */
export interface StepFacts {
  /** Visible card-number, expiry or security-code fields. */
  cardFields: number;
  /** Visible frames from a payment provider's card form. */
  paymentFrames: number;
  /** Visible controls that choose a payment method. Absent means none. */
  paymentMethods?: number;
  /** Visible controls a platform uses to place the order. Absent means none. */
  placeOrderControls?: number;
  /** How many different kinds of address field the page asks for. Absent means none. */
  addressFields?: number;
  /** Visible forms that are sent to a checkout or order address. Absent means none. */
  checkoutForms?: number;
}

const PAY_PATTERNS: RegExp[] = [
  // English
  /\bpay\b/,
  /\bpaypal\b/,
  /\bplace (?:your |my |the |an )?order\b/,
  /\bcomplete (?:your |my |the )?(?:purchase|order|payment)\b/,
  /\b(?:confirm|submit) (?:your |my |the )?(?:order|purchase|payment)\b/,
  /\bbuy (?:it )?now\b/,
  /\border now\b/,
  /^purchase(?: now)?$/,
  // German
  /\bjetzt (?:kaufen|bezahlen|bestellen)\b/,
  /\b(?:zahlungspflichtig|kostenpflichtig) bestellen\b/,
  /^(?:bezahlen|bestellen|kaufen)$/,
  /\bbestellung (?:abschicken|absenden|aufgeben|abschlie(?:ss|ß)en)\b/,
  /\bkauf abschlie(?:ss|ß)en\b/,
  // French
  /^payer\b/,
  /^commander$/,
  /\b(?:passer|valider|confirmer) (?:la |ma )?commande\b/,
  /\bacheter maintenant\b/,
  // Spanish
  /^pagar\b/,
  /\b(?:realizar|confirmar|finalizar) (?:el |mi )?pedido\b/,
  /\bcomprar ahora\b/,
  /\bfinalizar compra\b/,
  // Portuguese
  /\b(?:finalizar|confirmar) (?:a )?(?:compra|encomenda)\b/,
  // Italian
  /^paga\b/,
  /\bacquista ora\b/,
  /\b(?:conferma|invia|completa) (?:l')?ordine\b/,
  // Dutch
  /^(?:betalen|bestellen)$/,
  /\bbestelling plaatsen\b/,
  /\bnu kopen\b/,
  // Swedish, Danish, Norwegian
  /\b(?:slutf(?:ö|o)r|genomf(?:ö|o)r) k(?:ö|o)p\b/,
  /\bbetal nu\b/,
  /\bgennemf(?:ø|o)r (?:k(?:ø|o)b|ordre)\b/,
  // Polish
  /\bkupuj(?:ę|e) i p(?:ł|l)ac(?:ę|e)(?:$|\s)/,
  /\bzamawiam\b/,
];

/**
 * True when a control's accessible name says that using it would pay or place an order.
 * The name is one signal among several; a control a platform uses to place the order is refused
 * whatever it is called, and so is any submit on the payment step.
 */
export function looksLikePayControl(name: string): boolean {
  const text = name.replace(/\s+/g, ' ').trim().toLowerCase();
  if (text === '') return false;
  return PAY_PATTERNS.some((pattern) => pattern.test(text));
}

const CHECKOUT_SEGMENTS = new Set([
  'checkout',
  'checkouts',
  'onestepcheckout',
  'onepagecheckout',
  // German, French, Spanish, Portuguese, Italian, Dutch, Scandinavian, Finnish, Polish, Czech
  'kasse',
  'zur-kasse',
  'bestellen',
  'bestellung',
  'commande',
  'commander',
  'caisse',
  'finalizar-compra',
  'finalizar-pedido',
  'realizar-pedido',
  'tramitar-pedido',
  'pedido',
  'encomenda',
  'cassa',
  'ordine',
  'afrekenen',
  'bestelling',
  'kassa',
  'til-kassen',
  'kassen',
  'tilaus',
  'zamowienie',
  'objednavka',
  'pokladna',
]);
const PAYMENT_SEGMENTS = new Set([
  'payment',
  'payments',
  'pay',
  'payment-method',
  'order-pay',
  'zahlung',
  'bezahlung',
  'bezahlen',
  'zahlungsart',
  'paiement',
  'pago',
  'pagamento',
  'betaling',
  'betalen',
  'betalning',
  'maksu',
  'platnosc',
  'platba',
]);
const BASKET_SEGMENTS = new Set([
  'cart',
  'basket',
  'shopping-cart',
  'shopping-bag',
  'trolley',
  'warenkorb',
  'panier',
  'carrito',
  'cesta',
  'carrinho',
  'carrello',
  'winkelwagen',
  'winkelmand',
  'varukorg',
  'kundvagn',
  'handlekurv',
  'kurv',
  'ostoskori',
  'koszyk',
  'kosik',
]);
const LOCALE = /^[a-z]{2}(?:-[a-z]{2})?$/;
/**
 * A shopper's own account, where past orders and saved payment methods live. ("customer" is not
 * one: OroCommerce's checkout is at /customer/checkout, and Magento's account pages also say
 * "account".)
 */
const ACCOUNT_SEGMENTS = new Set([
  'account',
  'accounts',
  'my-account',
  'myaccount',
  // German, French, Spanish, Portuguese, Italian, Dutch, Scandinavian, Polish, Czech, Finnish
  'konto',
  'mein-konto',
  'kundenkonto',
  'compte',
  'mon-compte',
  'cuenta',
  'mi-cuenta',
  'conta',
  'minha-conta',
  'il-mio-account',
  'mio-account',
  'mijn',
  'mijn-account',
  'mijnaccount',
  'mitt-konto',
  'min-konto',
  'moje-konto',
  'muj-ucet',
  'oma-tili',
]);
/** The checkout words that are also the word for one order, which has a page of its own once placed. */
const ORDER_WORDS = new Set([
  'bestellung',
  'commande',
  'pedido',
  'encomenda',
  'ordine',
  'bestelling',
  'tilaus',
  'zamowienie',
  'objednavka',
]);

/** An order's number: one word of letters, digits and dashes, with at least three digits in it. */
function isOrderNumber(segment: string | undefined): boolean {
  if (segment === undefined || !/^[a-z0-9][a-z0-9_-]*$/.test(segment)) return false;
  return (segment.match(/\d/g)?.length ?? 0) >= 3;
}

/**
 * An account page, or the page of an order already placed: none of the steps of a purchase.
 *
 * An account word counts only before the first checkout word (or with none): after it, it is a
 * step of the checkout, such as signing in. And paying for an order already placed is a payment
 * step, so a payment word after the checkout word wins over both rules. (`order-pay` is decided
 * before this is asked.)
 */
function isPastOrder(segments: string[]): boolean {
  const checkout = segments.findIndex((segment) => CHECKOUT_SEGMENTS.has(segment));
  if (checkout >= 0 && segments.slice(checkout + 1).some((segment) => PAYMENT_SEGMENTS.has(segment))) {
    return false;
  }
  const before = checkout >= 0 ? segments.slice(0, checkout) : segments;
  if (before.some((segment) => ACCOUNT_SEGMENTS.has(segment))) return true;
  return segments.some((segment, index) => ORDER_WORDS.has(segment) && isOrderNumber(segments[index + 1]));
}

/** The journey step an address belongs to, or null. */
export function stepFromUrl(address: string): JourneyStep | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const segments = url.pathname.split('/').filter(Boolean).map(plainSegment);
  // WooCommerce's page for paying an order already placed, wherever it is.
  if (segments.includes('order-pay')) return 'payment';
  // "Bestellung", "commande" and "pedido" name a checkout and also an order of the past.
  if (isPastOrder(segments)) return null;
  const last = segments.at(-1);
  const inCheckout = segments.some((segment) => CHECKOUT_SEGMENTS.has(segment));

  if (inCheckout) {
    if (segments.some((segment) => PAYMENT_SEGMENTS.has(segment))) return 'payment';
    if (/(?:^|[?&])step=pay/i.test(url.search.slice(1))) return 'payment';
    // On Magento the basket lives under /checkout/cart.
    if (last !== undefined && BASKET_SEGMENTS.has(last)) return 'basket';
    return 'checkout';
  }
  // A payment page at an address of its own, such as /paiement or /zahlung.
  if (last !== undefined && PAYMENT_SEGMENTS.has(last) && last !== 'pay') return 'payment';
  if (last !== undefined && BASKET_SEGMENTS.has(last)) return 'basket';
  // PrestaShop's checkout is at /order. Only as the whole path: /order/123 is an order's page.
  if (
    last === 'order' &&
    (segments.length === 1 || (segments.length === 2 && LOCALE.test(segments[0] ?? '')))
  ) {
    return 'checkout';
  }
  // "bag" is also a product category, so it counts only as the whole path: /bag or /en-gb/bag.
  if (
    last === 'bag' &&
    (segments.length === 1 || (segments.length === 2 && LOCALE.test(segments[0] ?? '')))
  ) {
    return 'basket';
  }
  return null;
}

/**
 * The step a page is at. What the page shows counts for more than what its address says: card
 * fields, a choice of payment method or a platform's place-order control mean payment, and a page
 * that asks for an address is a checkout, whatever language it is in.
 */
export function detectStep(address: string, facts: StepFacts): JourneyStep | null {
  if (
    facts.cardFields > 0 ||
    facts.paymentFrames > 0 ||
    (facts.paymentMethods ?? 0) > 0 ||
    (facts.placeOrderControls ?? 0) > 0
  ) {
    return 'payment';
  }
  const fromUrl = stepFromUrl(address);
  if (fromUrl === 'payment') return 'payment';
  if (fromUrl === 'checkout' || (facts.addressFields ?? 0) >= 2 || (facts.checkoutForms ?? 0) > 0) {
    return 'checkout';
  }
  return fromUrl;
}

const RANK: Record<JourneyStep, number> = { basket: 1, checkout: 2, payment: 3 };

/** True when the run must end: the page is at the stop point or beyond it. */
export function reachedStop(stopBefore: Journey['stop_before'], step: JourneyStep | null): boolean {
  if (stopBefore === null || step === null) return false;
  return RANK[step] >= RANK[stopBefore];
}

/** True for a journey that stops before any customer details are needed: it enters none. */
export function stopsBeforeCheckout(stopBefore: Journey['stop_before']): boolean {
  return stopBefore === 'basket' || stopBefore === 'checkout';
}
