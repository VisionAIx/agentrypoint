import type { Page } from 'playwright';

/** One basket line, reduced to what matching needs. */
export interface BasketLine {
  /** Titles: product, variant and whatever else names the item. */
  titles: string[];
  /** Option values such as "M" or "Blue". */
  options: string[];
  quantity: number;
}

export type BasketRead =
  | { source: 'shopify' | 'woocommerce'; path: string; total: number; lines: BasketLine[] }
  | { source: 'text'; text: string };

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
  const text = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
  return { source: 'text', text };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A size such as "M" must match a whole value or a whole word, never a substring of "Premium". */
export function sizeMatches(line: BasketLine, size: string): boolean {
  const wanted = size.trim().toLowerCase();
  const word = new RegExp(`(^|[^a-z0-9])${escapeRegExp(wanted)}($|[^a-z0-9])`, 'i');
  return (
    line.options.some((o) => o.toLowerCase() === wanted || word.test(o)) ||
    line.titles.some((t) => t.toLowerCase() === wanted || word.test(t))
  );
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

  const via = 'Read from the visible text of the page (no cart data answered)';
  if (!want.text && !want.size) {
    return { passed: false, detail: `${via}: the basket contents cannot be told from the page text.` };
  }
  const lower = read.text.toLowerCase();
  const textOk = !want.text || lower.includes(want.text.trim().toLowerCase());
  const sizeOk =
    !want.size ||
    new RegExp(`(^|[^a-z0-9])${escapeRegExp(want.size.trim().toLowerCase())}($|[^a-z0-9])`, 'i').test(lower);
  if (!textOk || !sizeOk) {
    return {
      passed: false,
      detail: `${via}: ${!textOk ? `"${want.text}"` : `size ${want.size}`} was not found.`,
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
