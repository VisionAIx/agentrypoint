/**
 * An order as the test store's own data gives it, at the address its declaration names, and the
 * number that names the order on the page it is thanked for on.
 *
 * All of it was written by the store. Each value is taken by itself, cleaned and cut, and one that is
 * missing, or is not what it should be, is null: it was not checked, which is neither right nor wrong.
 */
import { ask, DECLARATION_LIMIT_MS, readText, type StoreFetch, wasRedirected } from './declaration.ts';

const MAX_ORDER_BYTES = 256 * 1024;
const MAX_TEXT = 200;
const MAX_ENTRIES = 50;
/** Marks that are not seen and can turn the text around them back to front. */
const UNSEEN = /[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

export interface OrderData {
  /** The order's state in the store's own word, such as `paid`. */
  status: string | null;
  /** When it was placed, as `toISOString` writes it. */
  placed_at: string | null;
  /** ISO 4217, such as `GBP`. */
  currency: string | null;
  discount_code: string | null;
  lines: { title: string; quantity: number }[] | null;
  /** Amounts are in the currency's main unit: 20.15 is twenty pounds fifteen. */
  subtotal: number | null;
  /** What was taken off, as a positive amount. */
  discount: number | null;
  shipping: number | null;
  tax: number | null;
  total: number | null;
  stock: { title: string; before: number; after: number }[] | null;
  webhooks: { topic: string; delivered: boolean }[] | null;
}

type Fields = Record<string, unknown>;

const fields = (value: unknown): Fields | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null;

/** A store's text on one line, or null when nothing is left of it. */
export function words(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value
    .slice(0, MAX_TEXT * 10)
    .replace(UNSEEN, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()
    .slice(0, MAX_TEXT)
    // The first half of a character that takes two places, left by the cut.
    .replace(/[\ud800-\udbff]$/, '')
    .trimEnd();
  return clean === '' ? null : clean;
}

/** An amount as a number, or as text with a full stop: `20.15` or `"20.15"`. */
function amount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  return typeof value === 'string' && /^\d{1,12}(?:\.\d{1,4})?$/.test(value) ? Number(value) : null;
}

/** A discount may be given as what it does to the total, below zero. */
function discountOf(value: unknown): number | null {
  if (typeof value === 'number') return amount(Math.abs(value));
  return typeof value === 'string' ? amount(value.replace(/^-/, '')) : null;
}

/** A moment, with its date, its time and its offset from UTC. Without the last it could be any of several. */
function moment(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:?\d\d)$/.test(value)) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

const whole = (value: unknown): number | null =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : null;

/** A list whose every entry is whole, cut to a sane length. One bad entry makes the list unread. */
function list<T>(value: unknown, read: (entry: Fields) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const entries: T[] = [];
  for (const raw of value.slice(0, MAX_ENTRIES)) {
    const entry = fields(raw);
    const one = entry && read(entry);
    if (one === null) return null;
    entries.push(one);
  }
  return entries;
}

export function orderFrom(value: unknown): OrderData | null {
  const root = fields(value);
  if (!root) return null;
  return {
    status: words(root.status),
    placed_at: moment(root.placed_at),
    currency: typeof root.currency === 'string' && /^[A-Z]{3}$/.test(root.currency) ? root.currency : null,
    discount_code: words(root.discount_code),
    lines: list(root.lines, (entry) => {
      const title = words(entry.title);
      const quantity = whole(entry.quantity);
      return title === null || quantity === null ? null : { title, quantity };
    }),
    subtotal: amount(root.subtotal),
    discount: discountOf(root.discount),
    shipping: amount(root.shipping),
    tax: amount(root.tax),
    total: amount(root.total),
    stock: list(root.stock, (entry) => {
      const title = words(entry.title);
      const before = whole(entry.before);
      const after = whole(entry.after);
      return title === null || before === null || after === null ? null : { title, before, after };
    }),
    webhooks: list(root.webhooks, (entry) => {
      const topic = words(entry.topic);
      return topic === null || typeof entry.delivered !== 'boolean'
        ? null
        : { topic, delivered: entry.delivered };
    }),
  };
}

const NUMBER = '[A-Za-z0-9][A-Za-z0-9._-]{0,199}(?![A-Za-z0-9._-])';
const ORDER_NUMBER = new RegExp(`^${NUMBER}$`);
/** "Order number: 1001", "Order #1001", "Confirmation no. AB12". */
const NAMED = new RegExp(
  `\\b(order|confirmation)\\s*(?:(?:number|no\\.?|id|reference|ref\\.?|code)(?:\\s+is\\b)?\\s*:?\\s*#?|:?\\s*#)\\s*(${NUMBER})`,
  'gi',
);
const ADDRESSED = /\/(?:order-received|orders?|confirmation|thank-?you)\/([^/]+)/i;

/** A word counts as an order's number only with a digit in it: "Order number: pending" has none. */
function asNumber(word: string | undefined): string | null {
  const number = (word ?? '').replace(/[._-]+$/, '');
  return ORDER_NUMBER.test(number) && /\d/.test(number) ? number : null;
}

/** Every number that a page's text gives an order, in order, and which word it is given with. */
const namedIn = (text: string): { word: string; number: string }[] =>
  [...text.matchAll(NAMED)].flatMap((match) => {
    const number = asNumber(match[2]);
    return number === null ? [] : [{ word: (match[1] ?? '').toLowerCase(), number }];
  });

/** Every order number that a page's text gives, in order. */
export const orderNumbersIn = (text: string): string[] => namedIn(text).map(({ number }) => number);

/** The order's number in the address of the page about it, or null. */
export function orderNumberInAddress(address: string): string | null {
  try {
    return asNumber(ADDRESSED.exec(new URL(address).pathname)?.[1]);
  } catch {
    return null;
  }
}

/**
 * What a page calls the order that was placed, leaving out what was there `before`: what it calls an
 * order, or else a confirmation, or else what its address names, because a confirmation and an address
 * have numbers of their own at some stores. More than one leaves it open which it is.
 */
export function orderNamedOn(text: string, address: string, before: ReadonlySet<string>): string[] {
  const named = namedIn(text);
  const addressed = orderNumberInAddress(address);
  const groups = [
    named.filter(({ word }) => word === 'order').map(({ number }) => number),
    named.filter(({ word }) => word === 'confirmation').map(({ number }) => number),
    addressed === null ? [] : [addressed],
  ].map((group) => [...new Set(group)].filter((number) => !before.has(number)));
  return groups.find((group) => group.length > 0) ?? [];
}

/** `none`: the store answers that it has no such order. `unreadable`: it gave nothing that says either. */
export type OrderRead = { state: 'found'; order: OrderData } | { state: 'none' | 'unreadable' };

/** The words shops use for an order that was not paid for, or was called off. */
const NOT_AN_ORDER =
  /\b(?:declined|denied|failed|failure|unsuccessful|refused|rejected|cancell?ed|void|voided|unpaid|not (?:paid|authori[sz]ed|approved|accepted)|requires payment method|expired|abandoned|error)\b/i;
/**
 * The words that say that an order was paid for, whole. A list of these and not of the others, so that
 * a word nobody thought of can only keep a purchase from passing. `processing` is WooCommerce's.
 */
const PAID_FOR =
  /^(?:paid|authori[sz]ed|captured|settled|succeeded|successful|complete|completed|processing)$/i;

const spaced = (status: string | null): string => (status ?? '').replace(/[_-]+/g, ' ').trim();

/** Whether the store's own word for an order's state says that the payment did not go through. */
export const saysNotPaid = (status: string | null): boolean => NOT_AN_ORDER.test(spaced(status));

/** Whether it says that the order was paid for. Many words say neither, such as `pending`. */
export const saysPaid = (status: string | null): boolean => PAID_FOR.test(spaced(status));

/**
 * Ask the store for one order's data. It counts only when it names the order that was asked for: a
 * page that gives the same data for any number says nothing about this one.
 */
export async function readOrder(
  origin: string,
  orderUrl: string,
  number: string,
  fetch: StoreFetch,
  limitMs = DECLARATION_LIMIT_MS,
): Promise<OrderRead> {
  const unreadable = { state: 'unreadable' } as const;
  if (!ORDER_NUMBER.test(number)) return unreadable;
  const url = new URL(orderUrl.replace('{order}', encodeURIComponent(number)), origin);
  if (url.origin !== origin) return unreadable;
  try {
    return await ask(url.href, fetch, limitMs, async (response, signal): Promise<OrderRead> => {
      if (response.status === 404 || response.status === 410) return { state: 'none' };
      if (wasRedirected(response) || response.status !== 200) return unreadable;
      const value: unknown = JSON.parse(await readText(response, MAX_ORDER_BYTES, signal));
      const order = orderFrom(value);
      return order && String(fields(value)?.order) === number ? { state: 'found', order } : unreadable;
    });
  } catch {
    return unreadable;
  }
}
