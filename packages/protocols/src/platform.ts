/**
 * A product as the store's platform gives it to a machine: Shopify's product data beside the
 * product's page, and WooCommerce's Store API. Both are public and answer without a key, and both
 * are what an agent that knows the platform reads instead of the page.
 */
import { type Ask, askFailure } from './ask.ts';
import { isRecord, type Offer, type ProductFacts, textOf } from './facts.ts';

const MOST_VARIANTS = 250;
/** Each variation of a WooCommerce product is a request of its own, so only so many are read. */
const MOST_VARIATIONS = 10;

export type PlatformRead =
  | { state: 'found'; facts: ProductFacts; address: string; note: string | null }
  | { state: 'absent' }
  | { state: 'unknown'; why: string };

const json = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
};

const wholeNumber = (value: unknown): number | null => {
  const number = typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0 ? number : null;
};

/** `/products/<handle>.js`, beside a page whose address ends in `/products/<handle>`. */
export async function readShopify(ask: Ask, productPage: URL): Promise<PlatformRead> {
  const parts = productPage.pathname.replace(/\/+$/, '').split('/');
  if (parts.at(-2) !== 'products' || !parts.at(-1)) return { state: 'absent' };
  const address = `${productPage.origin}${parts.join('/')}.js`;
  let answer: Awaited<ReturnType<Ask>>;
  try {
    answer = await ask(address, { accept: 'application/json' });
  } catch (error) {
    return { state: 'unknown', why: askFailure(error) };
  }
  if (answer.status === 404 || answer.status === 410) return { state: 'absent' };
  if (answer.status !== 200) return { state: 'unknown', why: `it answered ${answer.status}` };
  const value = json(answer.body);
  // Another kind of store may answer this address with a page of its own.
  if (!isRecord(value) || !Array.isArray(value.variants) || typeof value.handle !== 'string') {
    return { state: 'absent' };
  }
  const offers: Offer[] = value.variants
    .slice(0, MOST_VARIANTS)
    .filter(isRecord)
    .map((variant) => ({
      label: textOf(variant.public_title) ?? textOf(variant.title),
      sku: textOf(variant.sku),
      amount: wholeNumber(variant.price),
      currency: null,
      available: typeof variant.available === 'boolean' ? variant.available : null,
    }));
  return {
    state: 'found',
    facts: { source: 'shopify', name: textOf(value.title), offers },
    address,
    note: null,
  };
}

function wooOffer(product: Record<string, unknown>, label: string | null): Offer {
  const prices = isRecord(product.prices) ? product.prices : {};
  return {
    label: label ?? textOf(product.variation),
    sku: textOf(product.sku),
    amount: wholeNumber(prices.price),
    currency: textOf(prices.currency_code, 8)?.toUpperCase() ?? null,
    available: typeof product.is_in_stock === 'boolean' ? product.is_in_stock : null,
  };
}

/**
 * The Store API's product with the page's slug: `<site>/wp-json/wc/store/v1/products?slug=<slug>`,
 * and each of its variations by number. `base` is the site's own address, which the API is under.
 */
export async function readWooCommerce(ask: Ask, base: URL, productPage: URL): Promise<PlatformRead> {
  const slug = productPage.pathname.replace(/\/+$/, '').split('/').at(-1);
  if (!slug) return { state: 'absent' };
  const api = `${base.origin}${base.pathname.replace(/\/+$/, '')}/wp-json/wc/store/v1/products`;
  const address = `${api}?slug=${encodeURIComponent(decodeSlug(slug))}`;
  let answer: Awaited<ReturnType<Ask>>;
  try {
    answer = await ask(address, { accept: 'application/json' });
  } catch (error) {
    return { state: 'unknown', why: askFailure(error) };
  }
  if (answer.status === 404 || answer.status === 410) return { state: 'absent' };
  if (answer.status !== 200) return { state: 'unknown', why: `it answered ${answer.status}` };
  const value = json(answer.body);
  if (!Array.isArray(value)) return { state: 'absent' };
  const [product] = value.filter(isRecord);
  // The API is there and has no product with this slug: the page may be named another way.
  if (!product) return { state: 'unknown', why: 'the Store API has no product with the slug of this page' };
  if (!isRecord(product.prices)) return { state: 'absent' };

  const variations = (Array.isArray(product.variations) ? product.variations : []).filter(isRecord);
  const offers: Offer[] = [];
  for (const variation of variations.slice(0, MOST_VARIATIONS)) {
    const id = wholeNumber(variation.id);
    if (id === null) continue;
    try {
      const one = await ask(`${api}/${id}`, { accept: 'application/json' });
      const read = one.status === 200 ? json(one.body) : undefined;
      if (isRecord(read)) offers.push(wooOffer(read, null));
    } catch {
      // One variation that cannot be read is left out. The others are still what the store said.
    }
  }
  if (variations.length === 0) offers.push(wooOffer(product, null));
  const more = variations.length - MOST_VARIATIONS;
  return {
    state: 'found',
    facts: { source: 'woocommerce', name: textOf(product.name), offers },
    address,
    note: more > 0 ? `${more} more ${more === 1 ? 'variation was' : 'variations were'} not read.` : null,
  };
}

/** A slug as it is written in an address, without its escapes. */
function decodeSlug(slug: string): string {
  try {
    return decodeURIComponent(slug);
  } catch {
    return slug;
  }
}
