import type { Page } from 'playwright';
import { BASKET_NAME, HELD_PATTERNS, type HeldLine } from './held.ts';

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
 * are read. `lines` holds what the page shows as held in the basket: a row of a table of products,
 * or a block with a control that removes it or sets how many. `empty` is the page saying that the
 * basket is.
 */
export interface BasketRegion {
  text: string;
  items: string[];
  lines?: HeldLine[];
  empty?: boolean;
}

/** A platform whose own cart data can be read. */
export type CartSource = 'shopify' | 'woocommerce' | 'bigcommerce';

export type BasketRead =
  | { source: CartSource; path: string; total: number; lines: BasketLine[] }
  /**
   * Read from the page. `context` says what showed the basket: the page's address, or a heading or
   * landmark on it whose whole text names the basket. With neither, `regions` is empty.
   */
  | { source: 'text'; context: 'address' | 'heading' | null; regions: BasketRegion[] };

/**
 * The whole text of a heading or landmark that names a basket: "Your cart", "Basket", "Shopping
 * bag", "Cart (2)", "Mini basket", "Ihr Warenkorb". A product called "Canvas Tote Bag", a "Bags"
 * category or an "Add to cart" button is not one.
 */
const BASKET_PHRASE = new RegExp(
  `^(?:(?:your|my|the|ihr|mein|dein|votre|mon|ton|tu|su|mi|il tuo|il mio|je|jouw|uw|mijn|din|twój)\\s+)?(?:shopping\\s+|mini[\\s-]?)?${BASKET_NAME}(?:\\s*(?:\\(\\s*\\d+(?:\\s+items?)?\\s*\\)|:\\s*\\d+))?\\s*:?$`,
  'i',
);

/**
 * A path whose last segment is the basket itself: `/cart`, `/en-gb/basket`, `/checkout/cart/`,
 * `/cart.php`, `/view_cart`, `/warenkorb`.
 */
const BASKET_ADDRESS = new RegExp(
  `(?:^|\\/)(?:(?:shopping|view|my|your)[-_]?)?${BASKET_NAME}(?:\\.(?:html?|php|aspx?))?\\/?$`,
  'i',
);

export function isBasketPhrase(text: string): boolean {
  return BASKET_PHRASE.test(text.replace(/\s+/g, ' ').trim());
}

export function isBasketAddress(path: string): boolean {
  return BASKET_ADDRESS.test(path);
}

/** Where each platform gives its cart, in the order they are asked. `query` is what is asked for there. */
const CART_PATHS: readonly { source: CartSource; path: string; query?: string }[] = [
  { source: 'shopify', path: '/cart.js' },
  { source: 'woocommerce', path: '/wp-json/wc/store/v1/cart' },
  {
    source: 'bigcommerce',
    path: '/api/storefront/carts',
    // Without this the lines come with no options, and a size could never be matched.
    query: '?include=lineItems.physicalItems.options,lineItems.digitalItems.options',
  },
];

const CART_LABELS: Record<CartSource, string> = {
  shopify: 'Shopify',
  woocommerce: 'WooCommerce',
  bigcommerce: 'BigCommerce',
};

/** The store's own cart data, as it answered. The checks and the snapshot are both read from it. */
export interface CartData {
  source: CartSource;
  path: string;
  /** The address of the page it was asked from, which its relative addresses belong to. */
  page: string;
  json: unknown;
}

export function decodeEntities(value: string): string {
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

export function asObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

export function qty(value: unknown): number {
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

/** The kinds of line a BigCommerce cart has, each a list of its own. */
const BIGCOMMERCE_KINDS = ['physicalItems', 'digitalItems', 'giftCertificates', 'customItems'] as const;

/** An id as text, since BigCommerce gives some as numbers. Null for none, which it may give as 0. */
function lineId(value: unknown): string | null {
  return (typeof value === 'string' || typeof value === 'number') && value !== '' && value !== 0
    ? String(value)
    : null;
}

/**
 * BigCommerce Storefront API `/api/storefront/carts`: a list of carts, `[{ lineItems: { physicalItems:
 * [{ id, productId, parentId, name, quantity, options: [{ name, value }] }], digitalItems,
 * giftCertificates, customItems } }]`. An empty list is an empty basket.
 *
 * A product that comes inside another, as in a pick list, has a line of its own whose `parentId` names
 * the other. The shopper put one thing in the basket, so the part is not a line here.
 */
export function parseBigCommerceCarts(json: unknown): { total: number; lines: BasketLine[] } | null {
  if (!Array.isArray(json)) return null;
  const lines: BasketLine[] = [];
  for (const cart of json) {
    const kinds = asObject(asObject(cart).lineItems);
    if (!BIGCOMMERCE_KINDS.some((kind) => Array.isArray(kinds[kind]))) return null;
    const items = BIGCOMMERCE_KINDS.flatMap((kind) => {
      const list = kinds[kind];
      return (Array.isArray(list) ? list : []).map((raw) => ({ kind, item: asObject(raw) }));
    });
    const idsOf = (item: Record<string, unknown>) => [lineId(item.id), lineId(item.productId)];
    const named = new Set(items.flatMap(({ item }) => idsOf(item)));
    for (const { kind, item } of items) {
      const parent = lineId(item.parentId);
      // A parent that is no other line, or is the line itself, makes it no part of anything here.
      if (parent !== null && named.has(parent) && !idsOf(item).includes(parent)) continue;
      const options = Array.isArray(item.options) ? item.options : [];
      lines.push({
        titles: strings([item.name]),
        options: strings(options.map((option) => asObject(option).value)),
        // A gift certificate has no quantity: each is a line of its own.
        quantity: kind === 'giftCertificates' ? 1 : qty(item.quantity),
      });
    }
  }
  return { total: lines.reduce((n, l) => n + l.quantity, 0), lines };
}

const PARSERS: Record<CartSource, (json: unknown) => { total: number; lines: BasketLine[] } | null> = {
  shopify: parseShopifyCart,
  woocommerce: parseWooCart,
  bigcommerce: parseBigCommerceCarts,
};

const parseCart = ({ source, json }: Pick<CartData, 'source' | 'json'>) => PARSERS[source](json);

/**
 * Ask the store for its own cart from inside the page (same-origin, so the cart cookie applies),
 * Shopify first, then WooCommerce, then BigCommerce. Null when none answers with a cart.
 */
export async function readCartData(page: Page): Promise<CartData | null> {
  for (const { source, path, query = '' } of CART_PATHS) {
    const json: unknown = await page
      .evaluate(async (p: string) => {
        try {
          const res = await fetch(p, { credentials: 'same-origin', headers: { accept: 'application/json' } });
          if (!res.ok) return null;
          return await res.json();
        } catch {
          return null;
        }
      }, path + query)
      .catch(() => null);
    if (json === null || json === undefined) continue;
    if (parseCart({ source, json })) return { source, path, page: page.url(), json };
  }
  return null;
}

/**
 * The basket as the store's own cart data gives it. When the store gives none, read the basket the
 * page shows, and only that: the page must be at a basket address, or show a heading or landmark
 * whose whole text names the basket, and only the rendered region that heading or landmark belongs
 * to is read. A drawer that is shut, not displayed or pushed off the side, shows nothing.
 */
export async function readBasket(page: Page, onCart?: (cart: CartData | null) => void): Promise<BasketRead> {
  const cart = await readCartData(page);
  onCart?.(cart);
  const parsed = cart && parseCart(cart);
  if (parsed) return { source: cart.source, path: cart.path, ...parsed };
  const view = await page
    .evaluate(
      ({ phrase, address, held }) => {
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

        // What the page shows as held in the basket. A page also shows what is not: products it
        // recommends, lines saved for later, sums. So a line is a row under a product table's own
        // columns, or a block that names something with a price and has a control that removes it
        // or sets how many; and nothing that can be added to the basket is in it already.
        const pattern = (source: string): RegExp => new RegExp(source, 'iu');
        const REMOVES = pattern(held.removes);
        const ADDS = pattern(held.adds);
        const QUANTITY = pattern(held.quantity);
        const COLUMN = pattern(held.column);
        const SUM = pattern(held.sum);
        const EMPTY = pattern(held.empty);
        const ROWS = 'li,tr,article,[role=listitem],[role=row]';
        // Lines are compared with each other, so a page made of thousands is read only so far.
        const MOST = 200;
        const textOf = (el: Element): string => flat((el as HTMLElement).innerText);
        const nameOf = (el: Element): string =>
          flat(el.getAttribute('aria-label')) ||
          textOf(el) ||
          flat(el.getAttribute('title')) ||
          (el instanceof HTMLInputElement ? flat(el.value) : '') ||
          flat(el.querySelector('img[alt]')?.getAttribute('alt'));
        const isQuantity = (el: Element): boolean =>
          QUANTITY.test(
            [
              ...['name', 'id', 'class', 'aria-label', 'title'].map((name) => el.getAttribute(name) ?? ''),
              ...Array.from((el as HTMLInputElement).labels ?? []).map((label) => label.textContent ?? ''),
            ].join(' '),
          );
        const numberIn = (el: Element): number | null => {
          const said =
            el instanceof HTMLInputElement || el instanceof HTMLSelectElement
              ? el.value
              : (el.getAttribute('aria-valuenow') ?? textOf(el));
          return /^\s*\d{1,6}\s*$/.test(said) ? Number(said) : null;
        };
        const heldIn = (region: Element): HeldLine[] => {
          const controls = Array.from(
            region.querySelectorAll('button,a,input[type=submit],input[type=button],[role=button]'),
          ).filter(shown);
          const removers = controls.filter((el) => REMOVES.test(nameOf(el))).slice(0, MOST);
          const adders = controls.filter((el) => ADDS.test(nameOf(el))).slice(0, MOST);
          const fields = Array.from(
            region.querySelectorAll(
              'input:not([type=hidden]):not([type=submit]):not([type=button]),select,[role=spinbutton]',
            ),
          )
            .filter((el) => shown(el) && isQuantity(el))
            .slice(0, MOST);
          /** It names something, and shows a number beside the words on its controls. */
          const names = (el: Element): boolean => {
            let text = textOf(el);
            const spoken = Array.from(el.querySelectorAll('button,select'));
            for (const control of [...removers.filter((r) => el.contains(r)), ...spoken])
              text = text.replace(textOf(control), ' ');
            text = text.replace(QUANTITY, ' ');
            return /\p{L}{2}/u.test(text) && /\d/.test(text);
          };
          const lines = new Map<Element, number | null>();
          const add = (el: Element, quantity: number | null): void => {
            if (adders.some((control) => el.contains(control)) || SUM.test(textOf(el))) return;
            lines.set(el, lines.get(el) ?? quantity);
          };

          // The rows of a table whose own columns are a product's.
          for (const table of Array.from(region.querySelectorAll('table')).filter(shown)) {
            const rows = Array.from(table.rows).slice(0, MOST);
            const head =
              table.tHead?.rows[0] ??
              rows.find(
                (row) => row.cells.length > 1 && Array.from(row.cells).every((c) => c.tagName === 'TH'),
              );
            if (!head) continue;
            const columns = Array.from(head.cells).map(textOf);
            if (!columns.some((column) => COLUMN.test(column))) continue;
            const counted = columns.findIndex((column) => QUANTITY.test(column));
            for (const row of rows) {
              if (row === head || row.closest('thead,tfoot') || !shown(row) || !names(row)) continue;
              const cell = counted < 0 ? undefined : row.cells[counted];
              const field = fields.find((el) => row.contains(el));
              add(row, field ? numberIn(field) : cell ? numberIn(cell) : null);
            }
          }

          // Blocks with a control of their own: one that removes the line or, on a page with none, one
          // that sets how many.
          for (const [kind, marks] of [removers, fields].entries()) {
            if (kind === 1 && removers.length > 0) break;
            const alone = (el: Element, mark: Element): boolean =>
              !marks.some((other) => other !== mark && el.contains(other));
            for (const mark of marks) {
              // The largest part of the region that has this control and no other line's.
              let own = mark;
              const around: Element[] = [];
              while (own.parentElement && own.parentElement !== region && alone(own.parentElement, mark)) {
                own = own.parentElement;
                around.push(own);
              }
              const block = around.find(names);
              if (!block) continue;
              // The item it is part of: a row or a list item, or one of repeated blocks of one class.
              const item = around
                .slice(around.indexOf(block))
                .find(
                  (el) =>
                    el.matches(ROWS) ||
                    Array.from(el.parentElement?.children ?? []).some(
                      (twin) =>
                        twin !== el &&
                        twin.tagName === el.tagName &&
                        flat(twin.getAttribute('class')) !== '' &&
                        flat(twin.getAttribute('class')) === flat(el.getAttribute('class')),
                    ),
                );
              const field = fields.find((el) => own.contains(el));
              add(item ?? block, field ? numberIn(field) : null);
            }
          }
          const all = Array.from(lines.keys());
          return all
            .filter((el) => lines.get(el) !== 0 && !all.some((other) => other !== el && other.contains(el)))
            .map((el) => ({
              text: ((el as HTMLElement).innerText ?? '').slice(0, 2000),
              quantity: lines.get(el) ?? null,
            }));
        };

        return {
          context: regions.length > 0 ? context : null,
          regions: regions.slice(0, 20).map((region) => ({
            text: ((region as HTMLElement).innerText ?? '').slice(0, 5000),
            items: itemsOf(region),
            lines: heldIn(region),
            empty: EMPTY.test(((region as HTMLElement).innerText ?? '').slice(0, 5000)),
          })),
        };
      },
      { phrase: BASKET_PHRASE.source, address: BASKET_ADDRESS.source, held: HELD_PATTERNS },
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

/** What the check found. `unread` when it could not look: nobody then knows what the basket holds. */
export interface BasketVerdict {
  passed: boolean;
  detail: string;
  unread?: true;
}

/** How a basket nobody could read is reported, word for word at the start. */
const NOT_READ = 'The basket could not be read:';

/**
 * How many the lines come to in the part of the page that holds the most, or null when none holds
 * any. Parts are never added up: an open mini basket beside the basket page shows the same basket.
 * Not `exact` when a line shows no quantity: it is then at least one.
 */
function mostHeld(
  regions: readonly BasketRegion[],
  counts: (line: HeldLine) => boolean,
): { found: number; exact: boolean } | null {
  const held = regions
    .map((region) => (region.empty ? [] : (region.lines ?? []).filter(counts)))
    .filter((lines) => lines.length > 0)
    .map((lines) => ({
      found: lines.reduce((n, line) => n + (line.quantity ?? 1), 0),
      exact: lines.every((line) => line.quantity !== null),
    }));
  return held.sort((a, b) => b.found - a.found)[0] ?? null;
}

export function judgeBasket(read: BasketRead, want: BasketWant): BasketVerdict {
  const minimum = want.quantity !== undefined && want.quantity > 0 ? want.quantity : 1;
  const asked = [want.text && `"${want.text}"`, want.size && `size ${want.size}`].filter(Boolean).join(' ');

  if (read.source !== 'text') {
    const via = `Read from ${read.path} (${CART_LABELS[read.source]})`;
    const filtered = !want.text && !want.size;
    const matching = read.lines.filter(
      (l) => (!want.text || textMatches(l, want.text)) && (!want.size || sizeMatches(l, want.size)),
    );
    const found = filtered ? read.total : matching.reduce((n, l) => n + l.quantity, 0);
    const passed = found >= minimum;
    if (read.lines.length === 0) return { passed: false, detail: `${via}: the basket is empty.` };
    const what = filtered ? 'items in the basket' : `matching ${asked}`;
    return { passed, detail: `${via}: ${found} ${what}, needed at least ${minimum}.` };
  }

  if (read.regions.length === 0) {
    return {
      passed: false,
      unread: true,
      detail: `${NOT_READ} the store's cart data did not answer, and the page shows no basket (it is not at a basket address and has no visible heading or landmark that names the basket).`,
    };
  }
  const via = `Read from the visible page (${read.context === 'address' ? 'a basket page' : 'a basket region'}), not from the store's basket data`;

  if (!want.text && !want.size) {
    const most = mostHeld(read.regions, () => true);
    if (!most) {
      if (read.regions.some((region) => region.empty))
        return { passed: false, detail: `${via}: the basket is empty.` };
      return {
        passed: false,
        unread: true,
        detail: `${NOT_READ} the store's cart data did not answer, and nothing on the basket the page shows could be told to be a line of it.`,
      };
    }
    const count = `${most.exact ? '' : 'at least '}${most.found} ${most.found === 1 ? 'item' : 'items'} in the basket`;
    const detail = `${via}: ${count}, needed at least ${minimum}.`;
    if (most.found >= minimum) return { passed: true, detail };
    if (most.exact) return { passed: false, detail };
    return {
      passed: false,
      unread: true,
      detail: `${NOT_READ} the page shows ${count} and not how many of each, and at least ${minimum} were asked for.`,
    };
  }

  const found = read.regions.some((region) =>
    basketItems(region, want).some((item) => itemMatches(item, want)),
  );
  if (!found) {
    return { passed: false, detail: `${via}: no basket line matching ${asked} was found.` };
  }
  if (minimum > 1) {
    const most = mostHeld(read.regions, (line) => itemMatches(line.text, want));
    if (most && (most.exact || most.found >= minimum)) {
      return {
        passed: most.found >= minimum,
        detail: `${via}: ${most.found} matching ${asked}, needed at least ${minimum}.`,
      };
    }
    return {
      passed: false,
      unread: true,
      detail: `${NOT_READ} the page shows ${asked} in the basket and not how many, and at least ${minimum} were asked for.`,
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
