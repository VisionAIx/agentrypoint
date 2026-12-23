/**
 * The fixed script that places the test order. No model has a part in it: it is the same few actions
 * every time, on a page it has looked at, with a card and a name that are written here and nowhere else.
 */
import type { ElementHandle, Page } from 'playwright';
import { type ShownAmounts, shownAmounts } from './amounts.ts';
import type { DeclarationRead } from './declaration.ts';
import type { PageGate } from './gate.ts';
import { orderNamedOn, orderNumberInAddress, orderNumbersIn } from './order.ts';
import { asksForCard, type CardFields, lookAtPage, pageText, wholeText } from './page.ts';
import type { FAILURES, RefusalCode } from './refusals.ts';

/** The published test card. It is the number of no real card. */
const TEST_CARD = '4242424242424242';
const TEST_CODE = '123';
/** The same number however it is spaced, in a text or in an address. */
const CARD_WRITTEN = new RegExp([...TEST_CARD].join('(?:[\\s+._-]|%20|%2B)*'), 'gi');

/** A text without the card's number. */
export const withoutCard = (text: string): string => text.replace(CARD_WRITTEN, '(the test card)');

/**
 * Who every test order is from. The address is at example.com, which is kept for examples, so
 * nothing the store sends reaches anybody.
 */
export const TEST_SHOPPER = {
  name: 'Test Shopper',
  email: 'shopper@example.com',
  address: '1 Test Street',
  city: 'Testford',
  postcode: 'TE5 7ER',
} as const;

const FIELD_MS = 5000;
const LOOK_EVERY_MS = 100;
/** How long a page that was turned away from another origin has to send its order to the store after all. */
const TURNED_AWAY_MS = 1000;
/** How long an order's number must stand on the page, after the store's last answer, to be believed. */
const STEADY_MS = 500;
/** A page that says the payment did not go through. In English only: the order's data has the last word. */
const DECLINED =
  /\b(?:card|payment|transaction)\b[^.!?\n]{0,60}\b(?:declined|refused|rejected|failed|unsuccessful|not (?:accepted|approved|authori[sz]ed|processed|taken))\b/i;

export type Paid =
  /** `declined`: the page has an order number, and says too that the payment did not go through. */
  | { status: 'placed'; number: string; shown: ShownAmounts; declined: boolean }
  | { status: 'refused'; reason: RefusalCode; shown: ShownAmounts | null }
  | { status: 'failed'; reason: keyof typeof FAILURES | 'sent_elsewhere'; shown: ShownAmounts | null };

async function put(field: ElementHandle<HTMLElement> | null, ...values: string[]): Promise<void> {
  if (!field) return;
  if (await field.evaluate((el) => el.tagName === 'SELECT')) {
    // "12", "2028" and "28" are all ways to write a date in a list.
    const options = await field.evaluate((el) =>
      Array.from((el as unknown as HTMLSelectElement).options).map((one) => [one.value, one.text.trim()]),
    );
    const wanted = options.find((option) => values.some((value) => option.includes(value)));
    if (wanted?.[0] !== undefined) await field.selectOption(wanted[0], { timeout: FIELD_MS });
    return;
  }
  await field.fill(values[0] ?? '', { timeout: FIELD_MS });
}

/** December of the year after next: always to come, and never so far that a store doubts it. */
async function fillCard(card: CardFields): Promise<void> {
  const year = String(new Date().getUTCFullYear() + 2);
  const short = year.slice(2);
  await put(card.number, TEST_CARD);
  if (card.expiry) {
    const long = await card.expiry.evaluate((el) => {
      const input = el as HTMLInputElement;
      return /y{4}/i.test(`${input.placeholder} ${input.labels?.[0]?.textContent ?? ''}`);
    });
    await put(card.expiry, `12/${long ? year : short}`);
  }
  await put(card.month, '12');
  const shortYear = await card.year?.evaluate((el) => (el as HTMLInputElement).maxLength === 2);
  await put(card.year, ...(shortYear ? [short, year] : [year, short]));
  await put(card.code, TEST_CODE);
  await put(card.name, TEST_SHOPPER.name);
}

/** Every order number in a page's text and in its address. */
function orderNumbersOn(page: Page, text: string): string[] {
  const addressed = orderNumberInAddress(page.url());
  return [...orderNumbersIn(text), ...(addressed === null ? [] : [addressed])];
}

export interface PayRequest {
  page: Page;
  gate: PageGate;
  /** The origin that declared itself a test store. */
  origin: string;
  /** Reads the declaration again. */
  declared: () => Promise<DeclarationRead>;
  /** Whether data that the store's pages have read held a key for live payments. */
  liveKeySeen: () => boolean;
  /** How long the order page may take. */
  orderPageMs: number;
  signal: AbortSignal;
  /** Called just before the control is pressed. From here on the store may hold an order. */
  onPress: () => void;
}

/**
 * Look at the page, fill in the card, ask the store once more whether it is a test store, look
 * again, and press the one control that places the order, once. The gate is shut until the press and
 * is shut again when this returns, however it returns.
 */
export async function pay(request: PayRequest): Promise<Paid> {
  const { page, gate, origin, signal } = request;
  const stop = (): void => gate.shut();
  signal.addEventListener('abort', stop, { once: true });
  try {
    const first = await lookAtPage(page, origin);
    if (!first.ok) return { status: 'refused', reason: first.refusal, shown: null };
    const shown = shownAmounts((await pageText(page)) ?? '');
    await fillCard(first.page.card);

    // The page may have changed while the card went in, and the store may no longer say it is a test
    // store. Both are asked last of all, so that nothing comes between the answers and the press.
    const again = await request.declared();
    if (!again.ok) return { status: 'refused', reason: again.refusal, shown };
    const second = await lookAtPage(page, origin);
    if (!second.ok) return { status: 'refused', reason: second.refusal, shown };
    if (request.liveKeySeen()) return { status: 'refused', reason: 'live_key', shown };
    const text = await wholeText(page);
    if (text === null) return { status: 'refused', reason: 'page_unreadable', shown };
    const before = new Set(orderNumbersOn(page, text));
    if (signal.aborted) return { status: 'failed', reason: 'run_failed', shown };

    gate.open(second.page.sendsTo);
    request.onPress();
    try {
      // One press. Playwright waits for the control to be there to press, and presses it once.
      await second.page.control.click({ timeout: FIELD_MS, noWaitAfter: true });
    } catch {
      if (!gate.sent && !gate.turnedAway) return { status: 'failed', reason: 'not_pressed', shown };
    }
    return await orderPage(request, shown, before);
  } finally {
    gate.shut();
    signal.removeEventListener('abort', stop);
  }
}

/**
 * Wait for the page that thanks for the order, and read its number. Nothing is pressed again. The
 * number must be one that was not there `before` the press, and must stand while nothing that was sent
 * is without an answer: a page can say thank you before the store has.
 */
async function orderPage(
  { page, gate, orderPageMs, signal }: PayRequest,
  shown: ShownAmounts,
  before: ReadonlySet<string>,
): Promise<Paid> {
  const ends = performance.now() + orderPageMs;
  let turnedAwayAt: number | null = null;
  /** The numbers that were there at the last look, and since when. */
  let last = '';
  let since = 0;
  let text = '';
  while (performance.now() < ends && !signal.aborted) {
    if (gate.turnedAway) {
      turnedAwayAt ??= performance.now();
      if (performance.now() - turnedAwayAt > TURNED_AWAY_MS) break;
    }
    let numbers: string[] = [];
    // A page that still asks for the card is not the one that says thank you, whatever it says.
    if (gate.sent && (await asksForCard(page)) === false) {
      text = (await pageText(page)) ?? text;
      numbers = orderNamedOn(text, page.url(), before);
    }
    const [number, ...more] = numbers;
    const now = numbers.join(' ');
    if (now !== last) {
      last = now;
      since = performance.now();
    } else if (number !== undefined && Math.min(gate.answeredFor, performance.now() - since) >= STEADY_MS) {
      const declined = DECLINED.test(text);
      if (more.length === 0) return { status: 'placed', number, shown, declined };
      return { status: 'failed', reason: declined ? 'payment_declined' : 'order_unclear', shown };
    }
    await new Promise((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
  }
  const elsewhere = gate.heldBack.some(
    (held) => held.why === 'another_origin' && (held.navigation || held.method !== 'GET'),
  );
  if (!gate.sent) {
    if (elsewhere) return { status: 'refused', reason: 'sent_elsewhere', shown };
    return { status: 'failed', reason: 'not_sent', shown };
  }
  if (gate.turnedAway) return { status: 'failed', reason: 'sent_elsewhere', shown };
  if (gate.unanswered) return { status: 'failed', reason: 'unanswered', shown };
  // Read once more: a page that still asks for the card can say why.
  text = (await pageText(page)) ?? text;
  return { status: 'failed', reason: DECLINED.test(text) ? 'payment_declined' : 'no_order_page', shown };
}
