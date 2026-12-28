/**
 * What one interface of a store says about a product, in one shape, so that two can be compared.
 * A price is in the currency's smallest unit: pence, cents.
 */

/** Where the facts were read: the product's page, a platform's own product data, or a UCP catalogue. */
export type Source = 'page' | 'shopify' | 'woocommerce' | 'ucp';

export const SOURCE_NAMES: Record<Source, string> = {
  page: 'the structured data on the page',
  shopify: "Shopify's product data",
  woocommerce: "WooCommerce's product data",
  ucp: 'the UCP catalogue',
};

/** One thing that can be bought: a product with no choices, or one size or colour of it. */
export interface Offer {
  /** What the interface calls it: `M`, `Size: M`, `Blue cotton t-shirt - M`. */
  label: string | null;
  sku: string | null;
  amount: number | null;
  /** Null where the interface gives none, as Shopify's product data does not. */
  currency: string | null;
  available: boolean | null;
}

export interface ProductFacts {
  source: Source;
  name: string | null;
  offers: Offer[];
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Text from a store as far as a length that a line can hold, or null when it is not text. */
export function textOf(value: unknown, most = 200): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text === '' ? null : text.slice(0, most);
}

/** How many digits a currency has after its point: two for most, none for the yen. */
function currencyDigits(currency: string | null): number {
  if (!currency || !/^[A-Za-z]{3}$/.test(currency)) return 2;
  try {
    const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
      .maximumFractionDigits;
    return digits ?? 2;
  } catch {
    return 2;
  }
}

/**
 * A price written with a point, such as `18.00`, in the currency's smallest unit. Null when it is
 * not a plain number: a price with a comma or a symbol is not guessed at.
 */
export function minorUnits(price: unknown, currency: string | null): number | null {
  const text = typeof price === 'number' ? String(price) : typeof price === 'string' ? price.trim() : '';
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(text)) return null;
  return Math.round(Number(text) * 10 ** currencyDigits(currency));
}

/** A price in its smallest unit as it is written: `18.00 GBP`, or `18.00` where no currency is known. */
export function money(amount: number, currency: string | null): string {
  const digits = currencyDigits(currency);
  const written = (amount / 10 ** digits).toFixed(digits);
  return currency ? `${written} ${currency.toUpperCase()}` : written;
}
