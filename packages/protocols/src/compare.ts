/**
 * Whether a store's interfaces say the same of a product. An assistant may read any one of them, so
 * where two disagree, some shopper is told a price or a stock level that the store does not mean.
 *
 * Nothing here says which interface is right. It says which say what.
 */
import { money, type Offer, type ProductFacts, type Source } from './facts.ts';

export type DifferenceCode = 'price_differs' | 'currency_differs' | 'availability_differs';

export interface Difference {
  code: DifferenceCode;
  /** What the offer is called, by the first interface that names it. */
  offer: string;
  sku: string | null;
  /** Each thing that is said, and the interfaces that say it. */
  says: { value: string; sources: Source[] }[];
}

export interface Comparison {
  /** The interfaces that gave the product. */
  sources: Source[];
  /** How many offers two or more of them gave. */
  compared: number;
  differences: Difference[];
}

/** An offer's name without the product's name or the name of the choice before it: `m` for `Size: M`. */
function plainLabel(label: string): string {
  return label
    .toLowerCase()
    .replace(/^.* - /, '')
    .replace(/^[a-z ]{1,30}:\s*/, '')
    .trim();
}

interface Matched {
  name: string;
  sku: string | null;
  by: Map<Source, Offer>;
}

/** The offers of every interface, put together where they are the same offer. */
function match(all: ProductFacts[]): Matched[] {
  // With one offer each, they are the same offer, whatever each calls it.
  if (all.every((facts) => facts.offers.length === 1)) {
    const by = new Map(all.map((facts) => [facts.source, facts.offers[0] as Offer]));
    const first = [...by.values()];
    const sku = first.find((offer) => offer.sku)?.sku ?? null;
    return [
      {
        name: first.find((offer) => offer.label)?.label ?? sku ?? 'the product',
        sku,
        by,
      },
    ];
  }
  const bySku = new Map<string, Matched>();
  const byLabel = new Map<string, Matched>();
  const matched: Matched[] = [];
  // Those with a number first, so that one with only a name can find the offer it names.
  const offers = all.flatMap((facts) => facts.offers.map((offer) => ({ source: facts.source, offer })));
  for (const { source, offer } of [
    ...offers.filter((entry) => entry.offer.sku),
    ...offers.filter((entry) => !entry.offer.sku),
  ]) {
    const sku = offer.sku?.toLowerCase() ?? null;
    const label = offer.label ? plainLabel(offer.label) : null;
    let found =
      (sku !== null ? bySku.get(sku) : undefined) ?? (sku === null && label ? byLabel.get(label) : undefined);
    if (!found) {
      found = { name: offer.label ?? offer.sku ?? 'an offer', sku: offer.sku, by: new Map() };
      matched.push(found);
    } else if (offer.label && found.name === found.sku) {
      // Known by its number alone so far: the first interface that names it gives its name.
      found.name = offer.label;
    }
    // Two offers of one interface under one number: the first is the one that is compared.
    if (!found.by.has(source)) found.by.set(source, offer);
    if (sku !== null) bySku.set(sku, found);
    if (label && !byLabel.has(label)) byLabel.set(label, found);
  }
  return matched;
}

/** The things said, each with the interfaces that say it, in the order they were first said. */
function grouped<T>(by: Map<Source, Offer>, read: (offer: Offer) => T | null, words: (value: T) => string) {
  const groups = new Map<T, Source[]>();
  for (const [source, offer] of by) {
    const value = read(offer);
    if (value === null) continue;
    groups.set(value, [...(groups.get(value) ?? []), source]);
  }
  return [...groups].map(([value, sources]) => ({ value: words(value), sources }));
}

export function compareFacts(all: ProductFacts[]): Comparison {
  const given = all.filter((facts) => facts.offers.length > 0);
  const sources = given.map((facts) => facts.source);
  if (given.length < 2) return { sources, compared: 0, differences: [] };

  const differences: Difference[] = [];
  let compared = 0;
  for (const { name, sku, by } of match(given)) {
    if (by.size < 2) continue;
    compared += 1;
    const currencies = grouped(by, (offer) => offer.currency, String);
    // An interface that gives no currency is read in the one the others give.
    const currency = currencies.length === 1 ? (currencies[0]?.value ?? null) : null;
    const prices = grouped(
      by,
      (offer) => offer.amount,
      (amount) => money(amount, currency),
    );
    const stock = grouped(
      by,
      (offer) => offer.available,
      (available) => (available ? 'in stock' : 'out of stock'),
    );
    if (currencies.length > 1)
      differences.push({ code: 'currency_differs', offer: name, sku, says: currencies });
    if (prices.length > 1) differences.push({ code: 'price_differs', offer: name, sku, says: prices });
    if (stock.length > 1) differences.push({ code: 'availability_differs', offer: name, sku, says: stock });
  }
  return { sources, compared, differences };
}
