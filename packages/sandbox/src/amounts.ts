/**
 * The amounts a payment page shows a shopper, read from its text before anything is paid, so that the
 * order can be compared with what the shopper was told. Pure: text in, numbers out. An amount that is
 * not there, or is there twice with two values, is null.
 */
export const AMOUNT_FIELDS = ['subtotal', 'discount', 'shipping', 'tax', 'total'] as const;
export type AmountField = (typeof AMOUNT_FIELDS)[number];

export type ShownAmounts = Record<AmountField, number | null> & { currency: string | null };

/** In this order: "Subtotal" and "Total tax" are not the total. */
const LABELS: [AmountField, RegExp][] = [
  ['subtotal', /^(?:sub-?\s?total|items? total|basket total|cart total)\b/i],
  ['discount', /^(?:discount|promotion|promo code|voucher|coupon)\b/i],
  ['shipping', /^(?:shipping|delivery|postage)\b/i],
  ['tax', /^(?:(?:includes?|including|incl\.?)\s+)?(?:total |sales |estimated )?(?:vat|tax|gst)\b/i],
  ['total', /^(?:(?:order|grand|your) )?total\b/i],
];

/** Signs that belong to one currency. "$", "¥" and "kr" belong to several, so they name none. */
const SIGNS: Record<string, string> = { '£': 'GBP', '€': 'EUR', '₹': 'INR', '₩': 'KRW', zł: 'PLN' };
const CODES = 'GBP|EUR|USD|CAD|AUD|NZD|CHF|SEK|NOK|DKK|PLN|CZK|JPY|INR|SGD|HKD|ZAR|AED|SAR|BRL|MXN';
const DIGITS = "\\d(?:[\\d.,'\\u2019\\u00a0\\u202f ]*\\d)?";
const MARK = `[£€$¥₹₩]|zł|kr|${CODES}`;
const MONEY = new RegExp(
  `(?:(${MARK})\\s?(${DIGITS}))|(?:(${DIGITS})\\s?(${MARK}))|(\\d[\\d,]*[.,]\\d{2})(?![\\d%])`,
  'g',
);

/** `1,234.50`, `1.234,50` and `1'234.50` as a number. */
function numberFrom(written: string): number {
  const text = written.replace(/[^\d.,]/g, '');
  const last = Math.max(text.lastIndexOf('.'), text.lastIndexOf(','));
  // Three digits after the last mark are thousands: "1,234". One or two are the smaller unit.
  if (last < 0 || text.length - last - 1 === 3) return Number(text.replace(/[.,]/g, ''));
  return Number(`${text.slice(0, last).replace(/[.,]/g, '')}.${text.slice(last + 1)}`);
}

interface Found {
  value: number;
  currency: string | null;
}

function moneyIn(text: string): Found | null {
  const match = [...text.matchAll(MONEY)].at(-1);
  if (!match) return null;
  const mark = match[1] ?? match[4];
  const value = numberFrom(match[2] ?? match[3] ?? match[5] ?? '');
  if (!Number.isFinite(value)) return null;
  const code = mark !== undefined && /^[A-Z]{3}$/.test(mark) ? mark : (SIGNS[mark ?? ''] ?? null);
  return { value, currency: code };
}

const FREE = /^[^\d]*\bfree\b/i;

export function shownAmounts(text: string): ShownAmounts {
  const lines = text
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '');
  const values = new Map<AmountField, Set<number>>();
  const currencies = new Set<string>();
  for (const [index, line] of lines.entries()) {
    const label = LABELS.find(([, pattern]) => pattern.test(line));
    if (!label) continue;
    const [field] = label;
    // The amount is on the label's line, or alone on the next one, as in a list of names and values.
    const next = lines[index + 1] ?? '';
    const alone = LABELS.some(([, pattern]) => pattern.test(next)) || next.length > 24 ? '' : next;
    let found = moneyIn(line) ?? moneyIn(alone);
    if (!found && field === 'shipping' && FREE.test(line)) found = { value: 0, currency: null };
    if (!found) continue;
    values.set(field, (values.get(field) ?? new Set()).add(found.value));
    if (found.currency) currencies.add(found.currency);
  }
  const only = <T>(set: Set<T> | undefined): T | null => (set?.size === 1 ? ([...set][0] ?? null) : null);
  return {
    subtotal: only(values.get('subtotal')),
    discount: only(values.get('discount')),
    shipping: only(values.get('shipping')),
    tax: only(values.get('tax')),
    total: only(values.get('total')),
    currency: only(currencies),
  };
}
