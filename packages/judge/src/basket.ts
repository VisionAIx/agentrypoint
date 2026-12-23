import type { Page } from 'playwright';

/** One basket line, reduced to what matching needs. */
export interface BasketLine {
  /** Titles: product, variant and whatever else names the item. */
  titles: string[];
  /** Variant titles such as "M / Blue" (Shopify). Their "/" segments may hold a size. */
  variants?: string[];
  /** Option values such as "M" or "Blue". */
  options: string[];
  quantity: number;
}

/**
 * A basket as the page shows it: `text` is the whole of the region shown, and `items` holds the
 * text of each element the page marks as an item (a list or table row, or one of repeated blocks of
 * one class), which may be something else, such as a breadcrumb. See `basketItems` for how they
 * are read.
 */
export interface BasketRegion {
  text: string;
  items: string[];
}

export type BasketRead =
  | { source: 'shopify' | 'woocommerce'; path: string; total: number; lines: BasketLine[] }
  /**
   * Read from the page. `context` says what showed the basket: the page's address, or a heading or
   * landmark on it whose whole text names the basket. With neither, `regions` is empty.
   */
  | { source: 'text'; context: 'address' | 'heading' | null; regions: BasketRegion[] };

/**
 * The whole text of a heading or landmark that names a basket: "Your cart", "Basket", "Shopping
 * bag", "Cart (2)", "Mini basket". A product called "Canvas Tote Bag", a "Bags" category or an "Add
 * to cart" button is not one.
 */
const BASKET_PHRASE =
  /^(?:(?:your|my|the)\s+)?(?:shopping\s+|mini[\s-]?)?(?:cart|basket|bag|trolley)(?:\s*(?:\(\s*\d+(?:\s+items?)?\s*\)|:\s*\d+))?\s*:?$/i;

/** A path with a segment that is the basket itself: `/cart`, `/en-gb/basket`, `/checkout/cart/`, `/cart.php`. */
const BASKET_ADDRESS = /(?:^|\/)(?:shopping[-_]?)?(?:cart|basket|bag|trolley)(?:\.(?:html?|php|aspx?))?\/?$/i;

export function isBasketPhrase(text: string): boolean {
  return BASKET_PHRASE.test(text.replace(/\s+/g, ' ').trim());
}

export function isBasketAddress(path: string): boolean {
  return BASKET_ADDRESS.test(path);
}

const CART_PATHS = [
  { source: 'shopify', path: '/cart.js' },
  { source: 'woocommerce', path: '/wp-json/wc/store/v1/cart' },
] as const;

function decodeEntities(value: string): string {
  return (
    value
      .replaceAll('&times;', '×')
      .replaceAll('&quot;', '"')
      .replaceAll('&#039;', "'")
      .replaceAll('&#8211;', '-')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      // Last, so that `&amp;lt;` is read once, as the text `&lt;`.
      .replaceAll('&amp;', '&')
  );
}

function strings(values: unknown[]): string[] {
  return values
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    .map((v) => decodeEntities(v.trim()));
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function qty(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Shopify `/cart.js`: `{ item_count, items: [{ title, product_title, variant_title, quantity,
 * variant_options: string[], options_with_values: [{ name, value }] }] }`.
 */
export function parseShopifyCart(json: unknown): { total: number; lines: BasketLine[] } | null {
  const root = asObject(json);
  if (!Array.isArray(root.items)) return null;
  const lines = root.items.map((raw): BasketLine => {
    const item = asObject(raw);
    const withValues = Array.isArray(item.options_with_values) ? item.options_with_values : [];
    const options = Array.isArray(item.variant_options) ? item.variant_options : [];
    return {
      titles: strings([item.title, item.product_title, item.variant_title]),
      variants: strings([item.variant_title]),
      options: strings([...options, ...withValues.map((o) => asObject(o).value)]),
      quantity: qty(item.quantity),
    };
  });
  const total =
    typeof root.item_count === 'number' ? root.item_count : lines.reduce((n, l) => n + l.quantity, 0);
  return { total, lines };
}

/**
 * WooCommerce Store API `/wp-json/wc/store/v1/cart`: `{ items_count, items: [{ name, quantity,
 * variation: [{ attribute, value }] }] }`.
 */
export function parseWooCart(json: unknown): { total: number; lines: BasketLine[] } | null {
  const root = asObject(json);
  if (!Array.isArray(root.items)) return null;
  const lines = root.items.map((raw): BasketLine => {
    const item = asObject(raw);
    const variation = Array.isArray(item.variation) ? item.variation : [];
    return {
      titles: strings([item.name]),
      options: strings(variation.map((v) => asObject(v).value)),
      quantity: qty(item.quantity),
    };
  });
  const total =
    typeof root.items_count === 'number' ? root.items_count : lines.reduce((n, l) => n + l.quantity, 0);
  return { total, lines };
}

/**
 * Ask the store for its own cart from inside the page (same-origin, so the cart cookie applies),
 * Shopify first, then WooCommerce. When neither answers with JSON, read the basket the page shows,
 * and only that: the page must be at a basket address, or show a heading or landmark whose whole text
 * names the basket, and only the rendered region that heading or landmark belongs to is read. A
 * drawer that is shut, not displayed or pushed off the side, shows nothing.
 */
export async function readBasket(page: Page): Promise<BasketRead> {
  for (const { source, path } of CART_PATHS) {
    const json = await page
      .evaluate(async (p: string) => {
        try {
          const res = await fetch(p, { credentials: 'same-origin', headers: { accept: 'application/json' } });
          if (!res.ok) return null;
          return await res.json();
        } catch {
          return null;
        }
      }, path)
      .catch(() => null);
    if (json === null || json === undefined) continue;
    const parsed = source === 'shopify' ? parseShopifyCart(json) : parseWooCart(json);
    if (parsed) return { source, path, ...parsed };
  }
  const view = await page
    .evaluate(
      ({ phrase, address }) => {
        const names = new RegExp(phrase, 'i');
        const atBasket = new RegExp(address, 'i').test(location.pathname);
        const HEADINGS = 'h1,h2,h3,h4,h5,h6,[role=heading]';
        const LANDMARKS =
          'section,aside,nav,form,dialog,main,header,footer,article,[role=region],[role=complementary],[role=dialog],[role=form],[role=main],[role=navigation],[role=banner],[role=contentinfo]';
        const ITEMS = 'li,tr,[role=listitem],[role=row]';
        const flat = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();

        // Shown: rendered, not hidden, not shut away, and on the page rather than pushed off it.
        const shown = (el: Element): boolean => {
          if (el.closest('[hidden],[aria-hidden="true"],[inert]')) return false;
          const check = (el as Element & { checkVisibility?: (o: object) => boolean }).checkVisibility;
          if (check && !check.call(el, { checkOpacity: true, checkVisibilityCSS: true })) return false;
          const box = el.getBoundingClientRect();
          if (box.width <= 0 || box.height <= 0) return false;
          return (
            box.right + window.scrollX > 0 && box.bottom + window.scrollY > 0 && box.left < window.innerWidth
          );
        };
        const rank = (heading: Element): number => {
          const level = /^H([1-6])$/.exec(heading.tagName)?.[1] ?? heading.getAttribute('aria-level') ?? '2';
          return Number(level) || 2;
        };
        // The region a heading belongs to: the largest part of the page around it that holds no other
        // heading of its rank or higher, and goes no further than the section or landmark it is in.
        const regionOf = (heading: Element): Element => {
          let region = heading;
          for (;;) {
            if (region !== heading && region.matches(LANDMARKS)) return region;
            const up = region.parentElement;
            if (!up || up === document.documentElement) return region;
            const rival = Array.from(up.querySelectorAll(HEADINGS)).some(
              (other) => other !== heading && rank(other) <= rank(heading),
            );
            if (rival) return region;
            region = up;
          }
        };

        const found: Element[] = [];
        let context: 'address' | 'heading' | null = null;
        for (const heading of Array.from(document.querySelectorAll(HEADINGS))) {
          if (shown(heading) && names.test(flat((heading as HTMLElement).innerText)))
            found.push(regionOf(heading));
        }
        for (const landmark of Array.from(document.querySelectorAll(`:is(${LANDMARKS})[aria-label]`))) {
          if (shown(landmark) && names.test(flat(landmark.getAttribute('aria-label')))) found.push(landmark);
        }
        if (found.length > 0) context = 'heading';
        if (atBasket) {
          context = 'address';
          const main = document.querySelector('main,[role=main]');
          found.push(main && shown(main) ? main : document.body);
        }
        // Each region once, and none that is inside another.
        const regions = found.filter(
          (el, i) =>
            el && found.indexOf(el) === i && !found.some((other) => other !== el && other.contains(el)),
        );

        const outermost = (els: Element[]): Element[] =>
          els.filter((el) => !els.some((other) => other !== el && other.contains(el)));
        const itemsOf = (region: Element): string[] => {
          // A list or a table: each of its outermost rows is one item.
          let items = outermost(Array.from(region.querySelectorAll(ITEMS)).filter(shown));
          if (items.length === 0) {
            // Repeated blocks of one class: each is one item.
            items = outermost(
              Array.from(region.querySelectorAll('[class]')).filter((el) => {
                const cls = el.getAttribute('class')?.trim();
                if (!cls || !el.parentElement || !shown(el)) return false;
                const twins = Array.from(el.parentElement.children).filter(
                  (sibling) =>
                    sibling.tagName === el.tagName && sibling.getAttribute('class')?.trim() === cls,
                );
                return twins.length >= 2;
              }),
            );
          }
          return items.slice(0, 100).map((el) => ((el as HTMLElement).innerText ?? '').slice(0, 2000));
        };

        return {
          context: regions.length > 0 ? context : null,
          regions: regions.slice(0, 20).map((region) => ({
            text: ((region as HTMLElement).innerText ?? '').slice(0, 5000),
            items: itemsOf(region),
          })),
        };
      },
      { phrase: BASKET_PHRASE.source, address: BASKET_ADDRESS.source },
    )
    .catch(() => ({ context: null, regions: [] as BasketRegion[] }));
  return { source: 'text', ...view };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Used on text with single spaces only: a title is the store's, and may be made to stall a pattern. */
const SEGMENT_SPLIT = / [-–] | ?\/ ?/;

function segments(value: string): string[] {
  return value
    .replace(/\s+/g, ' ')
    .split(SEGMENT_SPLIT)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * A size matches an option value exactly, or a "/"-separated segment of the variant title, or a trailing
 * "- S" / "/ S" segment of the item title. It never matches a word inside a title: size "S" is not "Men's Jacket".
 */
export function sizeMatches(line: BasketLine, size: string): boolean {
  const wanted = size.trim().toLowerCase();
  if (line.options.some((o) => o.trim().toLowerCase() === wanted)) return true;
  if ((line.variants ?? []).some((v) => segments(v).includes(wanted))) return true;
  return line.titles.some((t) => segments(t).slice(1).includes(wanted));
}

export function textMatches(line: BasketLine, text: string): boolean {
  const wanted = text.trim().toLowerCase();
  return [...line.titles, ...line.options].some((s) => s.toLowerCase().includes(wanted));
}

export interface BasketWant {
  text?: string;
  size?: string;
  quantity?: number;
}

export function judgeBasket(read: BasketRead, want: BasketWant): { passed: boolean; detail: string } {
  const minimum = want.quantity !== undefined && want.quantity > 0 ? want.quantity : 1;

  if (read.source !== 'text') {
    const label = read.source === 'shopify' ? 'Shopify' : 'WooCommerce';
    const via = `Read from ${read.path} (${label})`;
    const filtered = !want.text && !want.size;
    const matching = read.lines.filter(
      (l) => (!want.text || textMatches(l, want.text)) && (!want.size || sizeMatches(l, want.size)),
    );
    const found = filtered ? read.total : matching.reduce((n, l) => n + l.quantity, 0);
    const passed = found >= minimum;
    if (read.lines.length === 0) return { passed: false, detail: `${via}: the basket is empty.` };
    const what = filtered
      ? 'items in the basket'
      : `matching ${[want.text && `"${want.text}"`, want.size && `size ${want.size}`].filter(Boolean).join(' ')}`;
    return { passed, detail: `${via}: ${found} ${what}, needed at least ${minimum}.` };
  }

  if (!want.text && !want.size) {
    return {
      passed: false,
      detail: 'The basket could not be read: no cart data answered and no item was asked for.',
    };
  }
  if (read.regions.length === 0) {
    return {
      passed: false,
      detail:
        "The basket could not be read: the store's cart data did not answer, and the page shows no basket (it is not at a basket address and has no visible heading or landmark that names the basket).",
    };
  }
  const via = `Read from the visible page (${read.context === 'address' ? 'a basket page' : 'a basket region'}), not from the store's basket data`;
  const found = read.regions.some((region) =>
    basketItems(region, want).some((item) => itemMatches(item, want)),
  );
  if (!found) {
    return {
      passed: false,
      detail: `${via}: no basket line matching ${[want.text && `"${want.text}"`, want.size && `size ${want.size}`].filter(Boolean).join(' ')} was found.`,
    };
  }
  if (minimum > 1) {
    return {
      passed: false,
      detail: `${via}: found, but a quantity of ${minimum} cannot be read from page text.`,
    };
  }
  return { passed: true, detail: `${via}: found.` };
}

/** A line that names a total of the basket, such as "Subtotal: £20.00" or "Zwischensumme". */
const TOTAL = /(?:^|[^\p{L}])(?:sub-?\s?)?totale?(?:$|[^\p{L}])|totaal|summe|gesamt/iu;
/** The known labels of an item's options and of its quantity, in the languages baskets are often in. */
const OPTION_LABEL =
  '(?:size|colou?r|qty|quantity|style|fit|length|width|variant|option|material|größe|grösse|farbe|menge|anzahl|taille|couleur|quantité|matière|talla|cantidad|taglia|colore|quantità|materiale|maat|kleur|aantal|materiaal|storlek|färg|antal)';
/** A known label, a colon and a value of any length: "Size: M", "Colour: Navy Blue", "Taille : M". */
const LABELLED = new RegExp(`^${OPTION_LABEL}\\s*:\\s*\\S`, 'iu');
/** A known label on its own, with or without a colon: "Size", "Size:". */
const BARE = new RegExp(`^${OPTION_LABEL}\\s*:?$`, 'iu');
/** The size's label, in the same languages. */
const SIZE_LABEL = '(?:size|größe|grösse|taille|talla|taglia|maat|storlek)';
/** A size: XXS to XXXL, a number with an optional `.5`, or "One Size". */
const SIZE_VALUE = '(?:xxs|xs|s|m|l|xl|xxl|xxxl|\\d+(?:\\.5)?|one\\s+size)';
/**
 * The size's label and a size, with no colon: "Size M", "Size 42", "Größe 38". The one form without a
 * colon: any other label and a word ("Style Icon", "Colour Pop", "Fit Kit") names a product.
 */
const SIZED = new RegExp(`^${SIZE_LABEL}\\s+${SIZE_VALUE}$`, 'iu');
/** The size's label and whatever follows it, with no colon: "Size UK 8". */
const SIZE_SAID = new RegExp(`^${SIZE_LABEL}\\s+(.+)$`, 'iu');
/** The quantity's label, in the same languages. */
const QUANTITY_LABEL = '(?:qty|quantity|menge|anzahl|quantité|cantidad|quantità|aantal|antal)';
/** A quantity, with or without a colon: "Qty 1", "Quantity: 2", "Menge 1". */
const QUANTITY = new RegExp(`^${QUANTITY_LABEL}\\s*:?\\s*\\d+$`, 'iu');
/** A line with no letters at all: a price, a quantity, a number size, a sign. */
const NO_LETTERS = /^[^\p{L}]+$/u;

/** Text as it is compared with a size asked for: lower-cased, with each run of spaces one space. */
function collapsed(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * The size's label followed by exactly the size asked for, without a colon: "Size Large" or "Size UK
 * 8" when that is the size asked for. Any size can follow the label in a shop's own words, but only
 * the one asked for is taken as this item's: a product's name could be any other.
 */
function namesSizeAskedFor(line: string, size: string): boolean {
  const said = SIZE_SAID.exec(line);
  return said !== null && collapsed(said[1] ?? '') === collapsed(size);
}

/**
 * A line that gives a detail of the item above it, rather than naming another product or a total:
 * a known option's label with a colon and a value, or on its own; the size's label and a size, or
 * the size asked for; the size asked for on its own; or no letters. A quantity is one too, but is
 * not kept with the item (see basketItems). Any other line, such as "Colour Block Tee", "Style Icon"
 * or "Levi's: 501 Jeans", names something else and ends the item.
 */
function isDetail(line: string, want: BasketWant): boolean {
  if (TOTAL.test(line)) return false;
  if (want.size && line.toLowerCase() === want.size.trim().toLowerCase()) return true;
  if (want.size && namesSizeAskedFor(line, want.size)) return true;
  return LABELLED.test(line) || BARE.test(line) || SIZED.test(line) || NO_LETTERS.test(line);
}

/**
 * The items of a region shown on the page, as they are matched. With no product asked for, each
 * line of the region. Otherwise the items the page marks, when at least one of them names the
 * product. When none does, the page's marks are taken to be something else (a breadcrumb, a list
 * of options), and each line of the region that names the product is read with the lines after it
 * that give its details ("Size: M", "Size L", a size or a price on its own; see isDetail), up to the next line
 * that names another product or a total. Nothing outside the region is read.
 */
function basketItems(region: BasketRegion, want: BasketWant): string[] {
  const lines = region.text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!want.text) return lines;
  const text = want.text.trim().toLowerCase();
  const marked = region.items.filter((item) => item.toLowerCase().includes(text));
  if (marked.length > 0) return marked;
  const items: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (!line.toLowerCase().includes(text)) continue;
    const item = [line];
    for (const next of lines.slice(index + 1)) {
      // A quantity belongs to the item, and says nothing of its size: it is passed over, not kept.
      if (QUANTITY.test(next)) continue;
      if (!isDetail(next, want)) break;
      item.push(next);
    }
    items.push(item.join('\n'));
  }
  return items;
}

/**
 * One item of the basket: the text must appear in it, and a size must be a standalone token in the
 * same item (apostrophes belong to words). A size is never taken from the item next to it.
 */
function itemMatches(item: string, want: BasketWant): boolean {
  // Spaces inside the size are any run of spaces on one line: "UK 8" is "UK  8".
  const size = want.size ? escapeRegExp(want.size.trim()).replace(/\s+/g, '[^\\S\\n]+') : null;
  const token = size ? new RegExp(`(?<![\\p{L}\\p{N}'’])${size}(?![\\p{L}\\p{N}'’])`, 'iu') : null;
  if (want.text && !item.toLowerCase().includes(want.text.trim().toLowerCase())) return false;
  return token ? token.test(item) : Boolean(want.text);
}
