/**
 * What the basket held when a run ended, from the store's own cart data and never from what a page
 * says. It is evidence beside the verdict: no check is decided here, and a basket that cannot be read
 * this way gives no snapshot rather than an empty one.
 *
 * Everything in the cart data was written by the store, so each value is taken by itself, cleaned and
 * cut, and one that is not what it should be is null.
 */
import type { BasketSnapshot, BasketSnapshotLine, Money } from '@agentrypoint/spec';
import type { Page } from 'playwright';
import { asObject, type CartData, decodeEntities, qty, readCartData } from './basket.ts';

const MAX_LINES = 20;
const MAX_TEXT = 200;
const MAX_ID = 100;
const MAX_ADDRESS = 2000;
/** Marks that are not seen and can turn the text around them back to front. */
const UNSEEN = /[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

/** A store's text on one line, cut at `most` characters. Null when nothing is left of it. */
function words(value: unknown, most = MAX_TEXT): string | null {
  if (typeof value !== 'string') return null;
  const clean = decodeEntities(value.slice(0, most * 10))
    .replace(UNSEEN, '')
    .replace(/[\p{Cc}\s]+/gu, ' ')
    .trim()
    .slice(0, most)
    // The first half of a character that takes two places, left by the cut.
    .replace(/[\ud800-\udbff]$/, '')
    .trimEnd();
  return clean === '' ? null : clean;
}

/** An id as text. One too long to be an id is not cut: a part of an id is another product's. */
function idOf(value: unknown): string | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  return typeof value === 'string' && value.length <= MAX_ID ? words(value, MAX_ID) : null;
}

function currencyOf(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : null;
}

/** Shopify gives every price in hundredths, in a currency with no smaller unit too. */
function shopifyMoney(hundredths: unknown, currency: unknown): Money | null {
  if (typeof hundredths !== 'number' || !Number.isFinite(hundredths) || hundredths < 0) return null;
  return { amount: Math.round(hundredths) / 100, currency: currencyOf(currency) };
}

/** WooCommerce gives a price as text in the currency's smallest unit, and says how small that is. */
function wooMoney(price: unknown, from: Record<string, unknown>): Money | null {
  const unit = from.currency_minor_unit;
  if (typeof price !== 'string' || !/^\d{1,15}$/.test(price)) return null;
  if (typeof unit !== 'number' || !Number.isInteger(unit) || unit < 0 || unit > 8) return null;
  return { amount: Number(price) / 10 ** unit, currency: currencyOf(from.currency_code) };
}

/** A site by its host, with `www.` taken off, and its port. Null for anything that is no web address. */
function siteOf(url: URL): string | null {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  // http and https on their usual ports are one site.
  return `${url.hostname.replace(/^www\./, '')}:${port === '80' ? '443' : port}`;
}

/**
 * A product's address, when it is on the tested site. Its query string is dropped, because it can
 * hold anything the shopper's visit put there; a Shopify variant's number is what names the variant.
 */
function addressOf(value: unknown, cart: CartData, site: string): string | null {
  if (typeof value !== 'string' || value === '' || value.length > MAX_ADDRESS) return null;
  let url: URL;
  try {
    url = new URL(value, cart.page);
    if (siteOf(url) === null || siteOf(url) !== siteOf(new URL(site))) return null;
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  const variant = cart.source === 'shopify' ? url.searchParams.get('variant') : null;
  url.hash = '';
  url.search = variant !== null && /^\d{1,20}$/.test(variant) ? `variant=${variant}` : '';
  return url.href;
}

function shopifyLine(
  item: Record<string, unknown>,
  root: Record<string, unknown>,
): Omit<BasketSnapshotLine, 'url'> | null {
  const title = words(item.product_title) ?? words(item.title);
  const variant = words(item.variant_title);
  if (title === null) return null;
  return {
    title,
    // What Shopify calls the only form of a product that has no variants.
    variant: variant === 'Default Title' ? null : variant,
    quantity: qty(item.quantity),
    unit_price: shopifyMoney(item.final_price ?? item.price, root.currency),
    product_id: idOf(item.product_id),
    variant_id: idOf(item.variant_id ?? item.id),
  };
}

/**
 * The tax on one, from the line's own subtotal and tax, which are both before any coupon. A price that is
 * neither of the two they come to, give or take the smallest unit, does not show which way it is given.
 */
function wooTax(
  price: Money | null,
  quantity: number,
  line: Record<string, unknown>,
): BasketSnapshotLine['unit_tax'] {
  const subtotal = wooMoney(line.line_subtotal, line);
  const tax = wooMoney(line.line_subtotal_tax, line);
  if (price === null || subtotal === null || tax === null || tax.amount === 0 || quantity === 0)
    return undefined;
  const units = 10 ** Number(line.currency_minor_unit);
  const [without, on] = [(subtotal.amount * units) / quantity, (tax.amount * units) / quantity];
  const [out, included] = [without, without + on].map((one) => Math.abs(price.amount * units - one)) as [
    number,
    number,
  ];
  if (Math.min(out, included) > 1) return undefined;
  return { amount: Math.round(on) / units, included: included < out };
}

function wooLine(item: Record<string, unknown>): Omit<BasketSnapshotLine, 'url'> | null {
  const title = words(item.name);
  if (title === null) return null;
  const chosen = (Array.isArray(item.variation) ? item.variation : [])
    .slice(0, 10)
    .map((entry) => words(asObject(entry).value))
    .filter((value) => value !== null);
  const prices = asObject(item.prices);
  // The line's id is the variation's own when the product has them, and nothing here names its product.
  const isVariation = item.type === 'variation' || chosen.length > 0;
  const quantity = qty(item.quantity);
  const unit_price = wooMoney(prices.price, prices);
  const unit_tax = wooTax(unit_price, quantity, asObject(item.totals));
  return {
    title,
    variant: words(chosen.join(' / ')),
    quantity,
    unit_price,
    ...(unit_tax && { unit_tax }),
    product_id: isVariation ? null : idOf(item.id),
    variant_id: isVariation ? idOf(item.id) : null,
  };
}

/** Cart data as a snapshot, or null when it is not a basket or holds lines and none can be read. */
export function snapshotOf(cart: CartData, site: string): BasketSnapshot | null {
  // Read for the checks only: which of its prices is the one the shopper sees has not been settled.
  if (cart.source === 'bigcommerce') return null;
  const root = asObject(cart.json);
  if (!Array.isArray(root.items)) return null;
  const lines: BasketSnapshotLine[] = [];
  for (const raw of root.items.slice(0, MAX_LINES)) {
    const item = asObject(raw);
    const line = cart.source === 'shopify' ? shopifyLine(item, root) : wooLine(item);
    if (line === null || line.quantity === 0) continue;
    const { product_id, variant_id, ...rest } = line;
    const url = addressOf(cart.source === 'shopify' ? item.url : item.permalink, cart, site);
    lines.push({ ...rest, url, product_id, variant_id });
  }
  if (lines.length === 0 && root.items.length > 0) return null;
  const totals = asObject(root.totals);
  return {
    source: cart.source,
    lines,
    total:
      cart.source === 'shopify'
        ? shopifyMoney(root.total_price, root.currency)
        : wooMoney(totals.total_price, totals),
  };
}

/** Ask the store what the basket holds, from inside the page. Null when it gives none that is read for one. */
export async function readBasketSnapshot(page: Page, site: string): Promise<BasketSnapshot | null> {
  const cart = await readCartData(page);
  return cart && snapshotOf(cart, site);
}
