/**
 * The product a page describes to a machine: schema.org's `Product`, written as JSON-LD in the page.
 * It is what a search index or an assistant can read of a product without rendering the page.
 *
 * The page is the store's, so it is read as untrusted text: the blocks are found by plain searches,
 * never by a pattern that could be made slow, and everything is read only as far as a limit.
 */
import { isRecord, minorUnits, type Offer, type ProductFacts, textOf } from './facts.ts';

const MOST_BLOCKS = 50;
const LONGEST_TAG = 2000;
const LONGEST_BLOCK = 512 * 1024;
const DEEPEST = 12;
const MOST_OFFERS = 250;

export interface PageProduct {
  /** How many JSON-LD blocks the page has. */
  blocks: number;
  /** How many of them are not JSON. */
  unreadable: number;
  product: ProductFacts | null;
  /** What an assistant would miss, in words. */
  problems: string[];
}

/** The text of each JSON-LD block of the page. */
function jsonLdBlocks(html: string): string[] {
  const blocks: string[] = [];
  const open = /<script\b/gi;
  const close = /<\/script/gi;
  let from = 0;
  while (blocks.length < MOST_BLOCKS) {
    open.lastIndex = from;
    const start = open.exec(html);
    if (!start) break;
    const tagEnd = html.indexOf('>', start.index);
    // No tag is closed after this point, so there is no further block either.
    if (tagEnd === -1) break;
    close.lastIndex = tagEnd + 1;
    const end = close.exec(html);
    if (!end) break;
    from = end.index + 1;
    const tag = html.slice(start.index, tagEnd);
    if (tag.length > LONGEST_TAG) continue;
    const type = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const value = (type?.[1] ?? type?.[2] ?? type?.[3] ?? '').trim().toLowerCase();
    if (value !== 'application/ld+json' && !value.startsWith('application/ld+json;')) continue;
    blocks.push(html.slice(tagEnd + 1, end.index));
  }
  return blocks;
}

/** The last word of a type or a value: `Product` of `https://schema.org/Product`. */
const lastWord = (value: string): string =>
  value.slice(Math.max(value.lastIndexOf('/'), value.lastIndexOf(':')) + 1);

function isType(node: Record<string, unknown>, wanted: string): boolean {
  const type = node['@type'];
  const types = Array.isArray(type) ? type : [type];
  return types.some((entry) => typeof entry === 'string' && lastWord(entry) === wanted);
}

/** The first product in what a block holds: at its top, in its graph, or as the page's main thing. */
function findProduct(node: unknown, depth: number): Record<string, unknown> | null {
  if (depth > DEEPEST) return null;
  if (Array.isArray(node)) {
    for (const item of node.slice(0, 200)) {
      const found = findProduct(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (!isRecord(node)) return null;
  if (isType(node, 'Product') || isType(node, 'ProductGroup')) return node;
  return findProduct(node['@graph'], depth + 1) ?? findProduct(node.mainEntity, depth + 1);
}

const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : value === undefined ? [] : [value];

const IN_STOCK = new Set([
  'instock',
  'limitedavailability',
  'onlineonly',
  'instoreonly',
  'preorder',
  'presale',
  'backorder',
  'madetoorder',
]);
const OUT_OF_STOCK = new Set(['outofstock', 'soldout', 'discontinued', 'reserved']);

function availability(value: unknown): boolean | null {
  if (typeof value !== 'string') return null;
  const word = lastWord(value.trim()).toLowerCase();
  if (IN_STOCK.has(word)) return true;
  if (OUT_OF_STOCK.has(word)) return false;
  return null;
}

/** The offers under `offers`, with the name and number of what they are for where they give none. */
function offersOf(
  value: unknown,
  label: string | null,
  sku: string | null,
  out: Offer[],
  depth: number,
): void {
  if (depth > DEEPEST) return;
  for (const entry of list(value)) {
    if (out.length >= MOST_OFFERS) return;
    if (!isRecord(entry)) continue;
    const inner = list(entry.offers);
    if (isType(entry, 'AggregateOffer') && inner.length > 0) {
      offersOf(inner, label, sku, out, depth + 1);
      continue;
    }
    const [specification] = list(entry.priceSpecification);
    const priced = isRecord(specification) ? specification : {};
    const currency = textOf(entry.priceCurrency ?? priced.priceCurrency, 8)?.toUpperCase() ?? null;
    out.push({
      label: textOf(entry.name) ?? label,
      sku: textOf(entry.sku) ?? sku,
      amount: minorUnits(entry.price ?? priced.price ?? entry.lowPrice, currency),
      currency,
      available: availability(entry.availability),
    });
  }
}

/** `1 of 4 offers has no currency.`: how many offers lack something. */
const lacking = (n: number, of: number, what: string): string =>
  `${n} of ${of} offers ${n === 1 ? 'has' : 'have'} ${what}.`;

export function readPageProduct(html: string): PageProduct {
  const blocks = jsonLdBlocks(html);
  let unreadable = 0;
  let found: Record<string, unknown> | null = null;
  for (const block of blocks) {
    if (block.length > LONGEST_BLOCK) {
      unreadable += 1;
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(block);
    } catch {
      unreadable += 1;
      continue;
    }
    found ??= findProduct(value, 0);
  }
  if (!found) return { blocks: blocks.length, unreadable, product: null, problems: [] };

  const offers: Offer[] = [];
  offersOf(found.offers, null, textOf(found.sku), offers, 0);
  // A product written as a group: each variant is a product with offers of its own.
  for (const variant of list(found.hasVariant)) {
    if (!isRecord(variant)) continue;
    offersOf(variant.offers, textOf(variant.name), textOf(variant.sku), offers, 0);
  }

  const problems: string[] = [];
  const total = offers.length;
  if (total === 0) problems.push('The product has no offer, so no price and no availability can be read.');
  const without = (missing: (offer: Offer) => boolean): number => offers.filter(missing).length;
  const noPrice = without((offer) => offer.amount === null);
  const noCurrency = without((offer) => offer.currency === null);
  const noStock = without((offer) => offer.available === null);
  if (noPrice > 0) problems.push(lacking(noPrice, total, 'no price that can be read as a number'));
  if (noCurrency > 0) problems.push(lacking(noCurrency, total, 'no currency'));
  if (noStock > 0) {
    const one = noStock === 1;
    problems.push(
      `${noStock} of ${total} offers ${one ? 'does' : 'do'} not say whether ${one ? 'it is' : 'they are'} in stock.`,
    );
  }
  return {
    blocks: blocks.length,
    unreadable,
    product: { source: 'page', name: textOf(found.name), offers },
    problems,
  };
}
