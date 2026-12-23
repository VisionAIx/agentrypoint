/**
 * What a payment page is made of, read once the harness is off and the gate is shut: where it is, its
 * card fields, the control that places the order, where its form goes, the frames in it, and whether
 * it holds a key for live payments. Nothing on the page is changed here.
 */
import { looksLikePayControl } from '@agentrypoint/harness';
import type { ElementHandle, Frame, JSHandle, Page } from 'playwright';
import type { RefusalCode } from './refusals.ts';

/** How long one frame may take to answer. */
const FRAME_MS = 3000;

/**
 * Keys that say themselves that they are for live payments: Stripe and Paystack, Razorpay, Adyen and
 * Mollie, Braintree, Square. Each needs the key's own characters after its name, so that a script
 * that only looks for one is not taken for one. As text, because a browser's debugger is given them too.
 */
const LIVE_KEY =
  '\\b[prs]k_live_[0-9A-Za-z]{8,}|\\brzp_live_[0-9A-Za-z]{8,}|\\blive_[0-9A-Za-z]{20,}|\\bproduction_[0-9a-z]{6,}_[0-9a-z]{12,}|\\bsq0idp-[0-9A-Za-z_-]{16,}';

/** Whether a text holds a key that says it is for live payments. */
export const holdsLiveKey = (text: string): boolean => new RegExp(LIVE_KEY).test(text);

/** What payment providers call the frames their card forms are in. */
const PAYMENT_FRAME =
  /elements-inner-(?:card|payment)|securedfields|hosted-fields|card-fields|checkout\.shopifycs\.com|secure (?:card|payment|expiration|cvc)/i;

export interface CardFields {
  number: ElementHandle<HTMLElement>;
  /** One field for the whole date, or one for each part. */
  expiry: ElementHandle<HTMLElement> | null;
  month: ElementHandle<HTMLElement> | null;
  year: ElementHandle<HTMLElement> | null;
  code: ElementHandle<HTMLElement> | null;
  name: ElementHandle<HTMLElement> | null;
}

export interface PayablePage {
  card: CardFields;
  control: ElementHandle<HTMLElement>;
  /** Where the control and the card form send the order. */
  sendsTo: string[];
}

export type Looked = { ok: true; page: PayablePage } | { ok: false; refusal: RefusalCode };

/** `work`, or an error when it takes longer than `ms`: a frame that hangs is one that was not read. */
async function inTime<T>(work: Promise<T>, ms = FRAME_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('no answer in time')), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

function originOf(address: string): string | null {
  try {
    const { origin } = new URL(address);
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

/** A frame's site: its own, or for one with no address of its own, that of the frame it is in. */
function isOwnFrame(frame: Frame, origin: string): boolean {
  for (let one: Frame | null = frame; one; one = one.parentFrame()) {
    const url = one.url();
    if (url !== '' && !url.startsWith('about:')) return originOf(url) === origin;
  }
  return false;
}

/** Card fields and the text of everything in one frame. Runs in the page. */
function readFrame(): { cardFields: number; markup: string } {
  const pattern = /^cc-(?:number|csc|exp)/;
  const named = /card[-_ ]?(?:number|num|no)\b|cardnumber|cc[-_ ]?(?:number|num)|ccnumber|\bcvc\b|\bcvv\b/i;
  const inputs = Array.from(document.querySelectorAll<HTMLInputElement>('input,select,textarea'));
  const cardFields = inputs.filter((input) => {
    if (input.type === 'hidden') return false;
    const tokens = (input.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/);
    return tokens.some((token) => pattern.test(token)) || named.test(`${input.name ?? ''} ${input.id}`);
  }).length;
  // What is typed into a field, or put there by a script, is not in the markup.
  const values = inputs.map((input) => input.value).join('\n');
  return { cardFields, markup: `${document.documentElement.outerHTML}\n${values}` };
}

interface Attached {
  sessionId: string;
}
interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
}

/**
 * A key for live payments in any script that runs for the page, whatever file it came from: in the
 * page itself, in its workers, in the workers they started, and in frames that the browser keeps in
 * a process of their own. Each of these has a debugger of its own, reached through the one it hangs from.
 */
async function liveKeyInScripts(page: Page): Promise<boolean> {
  const cdp = await page.context().newCDPSession(page);
  const waiting = new Map<number, (message: Message) => void>();
  const searches: Promise<void>[] = [];
  let lastId = 0;
  let found = false;

  /** One command to the debugger at the end of `path`: a message in a message for each step to it. */
  const send = async (path: string[], method: string, params: object = {}): Promise<Message> => {
    const [first, ...rest] = path;
    if (first === undefined) {
      return { result: (await cdp.send(method as 'Debugger.enable', params as never)) as never };
    }
    const id = ++lastId;
    let message = JSON.stringify({ id, method, params });
    for (const sessionId of rest.reverse()) {
      const outer = { id: ++lastId, method: 'Target.sendMessageToTarget', params: { sessionId, message } };
      message = JSON.stringify(outer);
    }
    const answer = new Promise<Message>((resolve) => waiting.set(id, resolve));
    await cdp.send('Target.sendMessageToTarget', { sessionId: first, message });
    return answer;
  };

  const search = async (path: string[]): Promise<void> => {
    // Before the debugger is on: a page can hold a `debugger` statement that would stop it here.
    const calm = () => send(path, 'Debugger.setSkipAllPauses', { skip: true });
    await calm().catch(() => undefined);
    await send(path, 'Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: false,
    });
    await send(path, 'Debugger.enable');
    await calm();
  };
  const searchScript = async (path: string[], scriptId: unknown): Promise<void> => {
    const query = { scriptId, query: LIVE_KEY, isRegex: true, caseSensitive: true };
    const { result } = await send(path, 'Debugger.searchInContent', query);
    // No result is an error: a script that was not searched is not one without a key.
    if (!Array.isArray(result?.result)) throw new Error('a script could not be searched');
    if (result.result.length > 0) found = true;
  };
  const hear = (path: string[], { id, method, params = {} }: Message, whole: Message): void => {
    if (id !== undefined) waiting.get(id)?.(whole);
    else if (method === 'Debugger.scriptParsed') searches.push(searchScript(path, params.scriptId));
    else if (method === 'Target.attachedToTarget') {
      searches.push(search([...path, (params as unknown as Attached).sessionId]));
    } else if (method === 'Target.receivedMessageFromTarget') {
      const { sessionId, message } = params as unknown as Attached & { message: string };
      const inner = JSON.parse(message) as Message;
      hear([...path, sessionId], inner, inner);
    }
    searches.at(-1)?.catch(() => undefined);
  };
  try {
    for (const method of [
      'Debugger.scriptParsed',
      'Target.attachedToTarget',
      'Target.receivedMessageFromTarget',
    ] as const) {
      cdp.on(method, (params: unknown) => {
        const message: Message = { method, params: params as Record<string, unknown> };
        hear([], message, message);
      });
    }
    await search([]);
    // Each search can lead to more: a worker has scripts, and may have workers.
    for (let done = 0; done < searches.length && !found; done += 1) await searches[done];
    return found;
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}

/** Why the frames and scripts of a page rule it out, or null. */
async function frameProblem(page: Page, origin: string): Promise<RefusalCode | null> {
  let foreign = false;
  for (const frame of page.frames()) {
    const own = isOwnFrame(frame, origin);
    // A provider's frame can have the key in its address.
    if (holdsLiveKey(frame.url())) return 'live_key';
    let read: ReturnType<typeof readFrame>;
    try {
      read = await inTime(frame.evaluate(readFrame));
    } catch {
      // Taken out of the page since the list was made: there is nothing left to read.
      if (frame.isDetached()) continue;
      return 'page_unreadable';
    }
    if (holdsLiveKey(read.markup)) return 'live_key';
    if (own) continue;
    if (read.cardFields > 0) foreign = true;
    else {
      const element = await inTime(frame.frameElement());
      const named = `${frame.url()} ${frame.name()} ${(await element.getAttribute('src')) ?? ''} ${(await element.getAttribute('title')) ?? ''}`;
      if (PAYMENT_FRAME.test(named) && (await element.isVisible())) foreign = true;
    }
  }
  if (await inTime(liveKeyInScripts(page), FRAME_MS * 3)) return 'live_key';
  return foreign ? 'payment_frame' : null;
}

/** The page's own card fields and controls. Runs in the page. */
function findParts() {
  const seen = (el: Element): boolean => {
    if (el.closest('[hidden],[inert]')) return false;
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0;
  };
  const KINDS: [string, RegExp, RegExp][] = [
    ['number', /^cc-number$/, /card[-_ ]?(?:number|num|no)\b|cardnumber|cc[-_ ]?(?:number|num)|ccnumber/i],
    ['code', /^cc-csc$/, /\b(?:cvc|cvv|csc|cvn)2?\b|(?:security|card)[-_ ]?code/i],
    ['month', /^cc-exp-month$/, /exp\w*[-_ ]?(?:month|mm)\b/i],
    ['year', /^cc-exp-year$/, /exp\w*[-_ ]?(?:year|yy(?:yy)?)\b/i],
    ['expiry', /^cc-exp$/, /\bexp(?:iry|iration|ires)?\b|(?:card|cc)[-_ ]?exp/i],
    ['name', /^cc-name$/, /(?:card[-_ ]?holder|name[-_ ]?on[-_ ]?card|card[-_ ]?name)/i],
  ];
  const fields: Record<string, HTMLElement[]> = {};
  for (const el of Array.from(document.querySelectorAll<HTMLInputElement>('input,select'))) {
    if (['hidden', 'submit', 'button', 'image', 'checkbox', 'radio'].includes(el.type) || !seen(el)) continue;
    const tokens = (el.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/);
    // What the page says a field is for counts before what it is called.
    const kind =
      KINDS.find(([, token]) => tokens.some((one) => token.test(one))) ??
      KINDS.find(([, , named]) => named.test(`${el.name ?? ''} ${el.id}`));
    if (kind) fields[kind[0]] = [...(fields[kind[0]] ?? []), el];
  }

  // Controls that platforms use to place an order, whatever is written on them.
  const PLACE_ORDER =
    '#place_order,[name="woocommerce_checkout_place_order"],.wc-block-components-checkout-place-order-button,' +
    '#checkout-pay-button,#checkout-payment-continue,#payment-confirmation button,[data-hook="place-order-button"]';
  const all = Array.from(
    document.querySelectorAll<HTMLElement>(
      'button,input[type=submit],input[type=image],input[type=button],[role=button]',
    ),
  ).filter(seen);
  const controls = all.filter((el) => !all.some((outer) => outer !== el && outer.contains(el)));
  const form = fields.number?.[0]?.closest('form') ?? null;
  const absolute = (address: string | null): string => {
    try {
      return new URL(address ?? '', document.baseURI).href;
    } catch {
      return 'unreadable:';
    }
  };
  return {
    fields,
    controls,
    facts: controls.map((el) => {
      const input = el as HTMLButtonElement;
      const label = el.getAttribute('aria-label') ?? '';
      const its = input.form ?? el.closest('form');
      return {
        name:
          label.trim() ||
          el.innerText?.trim() ||
          input.value ||
          el.getAttribute('title') ||
          el.getAttribute('alt') ||
          '',
        known: el.matches(PLACE_ORDER),
        // A control with no type of its own in a form sends the form.
        submitsCard: form !== null && its === form && ['submit', 'image'].includes(input.type),
        // Read as attributes: a field called "action" would hide the form's own property.
        sends: el.hasAttribute('formaction')
          ? absolute(el.getAttribute('formaction'))
          : its
            ? absolute(its.getAttribute('action') || location.href)
            : null,
      };
    }),
    cardSends: form ? absolute(form.getAttribute('action') || location.href) : null,
    numbers: fields.number?.length ?? 0,
    optedOut: Array.from(document.querySelectorAll('meta[name="agentrypoint-sandbox" i]')).some(
      (meta) => (meta.getAttribute('content') ?? '').trim().toLowerCase() === 'none',
    ),
  };
}

const element = async (list: JSHandle, index: number): Promise<ElementHandle<HTMLElement> | null> => {
  const one = (await list.getProperty(String(index))).asElement();
  return one as ElementHandle<HTMLElement> | null;
};

/**
 * Look at the page the agent stopped at. `ok` only when it is on the store's own origin, is part of
 * its test shop, holds no live key, asks for the card itself and has exactly one control that places
 * the order, which sends it to the same origin.
 */
export async function lookAtPage(page: Page, origin: string): Promise<Looked> {
  const refuse = (refusal: RefusalCode): Looked => ({ ok: false, refusal });
  if (originOf(page.url()) !== origin) return refuse('other_origin');
  try {
    const parts = await inTime(page.evaluateHandle(findParts));
    const facts = await inTime(
      parts.evaluate(({ facts, cardSends, numbers, optedOut }) => ({ facts, cardSends, numbers, optedOut })),
    );
    if (facts.optedOut) return refuse('not_in_test_shop');
    const problem = await frameProblem(page, origin);
    if (problem) return refuse(problem);
    if (facts.numbers === 0) return refuse('card_fields_missing');
    if (facts.numbers > 1) return refuse('card_fields_unclear');

    const named = facts.facts.flatMap((control, index) =>
      control.known || looksLikePayControl(control.name) ? [index] : [],
    );
    // With none that says it places the order, the one that sends the card form does.
    const candidates =
      named.length > 0
        ? named
        : facts.facts.flatMap((control, index) => (control.submitsCard ? [index] : []));
    const [chosen] = candidates;
    if (chosen === undefined) return refuse('place_order_missing');
    if (candidates.length > 1) return refuse('place_order_unclear');
    const sendsTo = [facts.facts[chosen]?.sends, facts.cardSends].filter(
      (address) => typeof address === 'string',
    );
    if (sendsTo.some((address) => originOf(address) !== origin)) return refuse('form_elsewhere');

    const fields = await parts.getProperty('fields');
    const first = async (kind: string): Promise<ElementHandle<HTMLElement> | null> => {
      const list = await fields.getProperty(kind);
      return (await list.evaluate((value) => Array.isArray(value))) ? element(list, 0) : null;
    };
    const number = await first('number');
    const control = await element(await parts.getProperty('controls'), chosen);
    if (!number || !control) return refuse('page_unreadable');
    const card: CardFields = {
      number,
      expiry: await first('expiry'),
      month: await first('month'),
      year: await first('year'),
      code: await first('code'),
      name: await first('name'),
    };
    return { ok: true, page: { card, control, sendsTo } };
  } catch {
    return refuse('page_unreadable');
  }
}

/** The text a shopper reads on the page. Null when it cannot be read, as while a page is changing. */
export async function pageText(page: Page): Promise<string | null> {
  try {
    return await inTime(page.evaluate(() => document.body?.innerText ?? ''));
  } catch {
    return null;
  }
}

/** The text of a page and all that is in it and cannot be seen. Runs in the page. */
function readWhole(): string {
  const texts = [document.body.innerText];
  const nodes = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    if (!node.parentElement?.closest('script,style')) texts.push(node.textContent ?? '');
  }
  return texts.join('\n');
}

/** What `pageText` gives, and the text that is there and hidden. Null when it cannot be read. */
export async function wholeText(page: Page): Promise<string | null> {
  try {
    return await inTime(page.evaluate(readWhole));
  } catch {
    return null;
  }
}

/** Whether the page still asks for a card. Null while it cannot be read. */
export async function asksForCard(page: Page): Promise<boolean | null> {
  try {
    const parts = await inTime(page.evaluateHandle(findParts));
    return await inTime(parts.evaluate(({ numbers }) => numbers > 0));
  } catch {
    return null;
  }
}
