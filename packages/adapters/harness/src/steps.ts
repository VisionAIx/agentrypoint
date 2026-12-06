/**
 * Where in a purchase journey a page is, and which controls would pay. Pure: no browser.
 *
 * Both feed safety rules. `stop_before` ends a run when its step is reached, and the harness
 * refuses any click or submit that would pay, whatever the model asked for.
 */
import type { Journey } from '@agentrypoint/spec';

export type JourneyStep = 'basket' | 'checkout' | 'payment';

/** What the page itself shows about payment, read by the observer. */
export interface StepFacts {
  /** Visible card-number, expiry or security-code fields. */
  cardFields: number;
  /** Visible frames from a payment provider's card form. */
  paymentFrames: number;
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
  /\bjetzt (?:kaufen|bezahlen)\b/,
  /\b(?:zahlungspflichtig|kostenpflichtig) bestellen\b/,
  /^bezahlen$/,
  // French
  /^payer\b/,
  /\b(?:passer|valider) (?:la |ma )?commande\b/,
  /\bacheter maintenant\b/,
  // Spanish
  /^pagar\b/,
  /\brealizar (?:el )?pedido\b/,
  /\bcomprar ahora\b/,
  // Italian
  /^paga\b/,
  /\bacquista ora\b/,
  // Dutch
  /^betalen$/,
  /\bbestelling plaatsen\b/,
  /\bnu kopen\b/,
];

/**
 * True when a control's accessible name says that using it would pay or place an order.
 * Name matching covers English and a few common phrases in other languages; the rule that a
 * submit on the payment step is always refused does not depend on language.
 */
export function looksLikePayControl(name: string): boolean {
  const text = name.replace(/\s+/g, ' ').trim().toLowerCase();
  if (text === '') return false;
  return PAY_PATTERNS.some((pattern) => pattern.test(text));
}

const CHECKOUT_SEGMENTS = new Set(['checkout', 'checkouts', 'onestepcheckout', 'onepagecheckout']);
const PAYMENT_SEGMENTS = new Set(['payment', 'payments', 'pay', 'payment-method', 'order-pay']);
const BASKET_SEGMENTS = new Set(['cart', 'basket', 'shopping-cart', 'shopping-bag', 'trolley']);
const LOCALE = /^[a-z]{2}(?:-[a-z]{2})?$/;

/** The journey step an address belongs to, or null. */
export function stepFromUrl(address: string): JourneyStep | null {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  const segments = url.pathname.toLowerCase().split('/').filter(Boolean);
  const last = segments.at(-1);
  const inCheckout = segments.some((segment) => CHECKOUT_SEGMENTS.has(segment));

  if (segments.includes('order-pay')) return 'payment';
  if (inCheckout) {
    if (segments.some((segment) => PAYMENT_SEGMENTS.has(segment))) return 'payment';
    if (/(?:^|[?&])step=pay/i.test(url.search.slice(1))) return 'payment';
    return 'checkout';
  }
  if (last !== undefined && BASKET_SEGMENTS.has(last)) return 'basket';
  // "bag" is also a product category, so it counts only as the whole path: /bag or /en-gb/bag.
  if (
    last === 'bag' &&
    (segments.length === 1 || (segments.length === 2 && LOCALE.test(segments[0] ?? '')))
  ) {
    return 'basket';
  }
  return null;
}

/** The step a page is at. Card fields on the page mean payment, whatever the address says. */
export function detectStep(address: string, facts: StepFacts): JourneyStep | null {
  if (facts.cardFields > 0 || facts.paymentFrames > 0) return 'payment';
  return stepFromUrl(address);
}

const RANK: Record<JourneyStep, number> = { basket: 1, checkout: 2, payment: 3 };

/** True when the run must end: the page is at the stop point or beyond it. */
export function reachedStop(stopBefore: Journey['stop_before'], step: JourneyStep | null): boolean {
  if (stopBefore === null || step === null) return false;
  return RANK[step] >= RANK[stopBefore];
}
