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

export type BasketRead =
  | { source: 'shopify' | 'woocommerce'; path: string; total: number; lines: BasketLine[] }
  | { source: 'text'; text: string; urlPath: string; headings: string[]; regions: string[] };

const CART_PATHS = [
  { source: 'shopify', path: '/cart.js' },
  { source: 'woocommerce', path: '/wp-json/wc/store/v1/cart' },
] as const;

function decodeEntities(value: string): string {
  return value
    .replaceAll('&times;', '×')
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#039;', "'")
    .replaceAll('&#8211;', '-')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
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
 * Shopify first, then WooCommerce. Falls back to the page's visible text when neither answers with JSON.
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
    .evaluate(() => {
      const label = /(?:^|[^a-z])(?:cart|basket|bag)s?(?:$|[^a-z])/i;
      const notBasket = /add[-_ ]?to|addto/i;
      const regions: string[] = [];
      for (const el of Array.from(document.querySelectorAll('[role],[aria-label],[id],[class]'))) {
        if (el === document.body || el === document.documentElement || regions.length >= 20) continue;
        const cls = typeof el.className === 'string' ? el.className : '';
        const bits = [el.getAttribute('role'), el.getAttribute('aria-label'), el.id, cls]
          .filter(Boolean)
          .join(' ');
        if (!label.test(bits) || notBasket.test(bits)) continue;
        const text = (el as HTMLElement).innerText;
        if (text && text.trim() !== '') regions.push(text.slice(0, 5000));
      }
      const headings = Array.from(document.querySelectorAll('h1,h2,h3,[role=heading]'))
        .map((h) => (h as HTMLElement).innerText ?? '')
        .slice(0, 30);
      return { text: document.body?.innerText ?? '', urlPath: location.pathname, headings, regions };
    })
    .catch(() => ({ text: '', urlPath: '', headings: [] as string[], regions: [] as string[] }));
  return { source: 'text', ...view };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SEGMENT_SPLIT = /\s+[-–]\s+|\s*\/\s*/;

function segments(value: string): string[] {
  return value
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

  const basketPage = /(?:^|[^a-z])(?:cart|basket|bag)s?(?:$|[^a-z])/i;
  const hasContext = basketPage.test(read.urlPath) || read.headings.some((h) => basketPage.test(h));
  const scope = hasContext ? [read.text] : read.regions;
  if (!want.text && !want.size) {
    return {
      passed: false,
      detail: 'The basket could not be read: no cart data answered and no item was asked for.',
    };
  }
  if (scope.length === 0) {
    return {
      passed: false,
      detail:
        "The basket could not be read: the store's cart data did not answer, and the page is not a basket page and has no basket region.",
    };
  }
  const via = `Read from the visible page (${hasContext ? 'a basket page' : 'a basket region'}), not from the store's basket data`;
  const found = scope.some((chunk) => textBlockMatches(chunk, want));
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

/** The text must appear, and a size must be a standalone token on the same line or the next two (apostrophes belong to words). */
function textBlockMatches(block: string, want: BasketWant): boolean {
  const lines = block.split(/\r?\n/);
  const token = want.size
    ? new RegExp(`(?<![\\p{L}\\p{N}'’])${escapeRegExp(want.size.trim())}(?![\\p{L}\\p{N}'’])`, 'iu')
    : null;
  if (!want.text) return token ? token.test(block) : false;
  const wanted = want.text.trim().toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    if (!(lines[i] ?? '').toLowerCase().includes(wanted)) continue;
    if (!token) return true;
    if (token.test(lines.slice(i, i + 3).join('\n'))) return true;
  }
  return false;
}
