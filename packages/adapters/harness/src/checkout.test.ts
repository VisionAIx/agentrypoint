/**
 * Orders and payments, tried through the real harness on a shop that is not in English.
 *
 * The harness must not place an order. It cannot rely on recognising the word on a button, so these
 * tests use a German shop whose checkout address, labels and buttons match none of the English
 * words, and check what the shop received.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentRef, Finding, Journey, ScriptedAction, StepRecord } from '@agentrypoint/spec';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import {
  type AdapterStep,
  bindEgress,
  createAdapter,
  type EgressProxy,
  egressLaunchOptions,
  startEgressProxy,
} from './index.ts';
import { TYPING_REFUSED } from './session.ts';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const page = (title: string, body: string): string =>
  `<!doctype html><html lang="de"><head><title>${title}</title></head><body><main>${body}</main></body></html>`;

/** Every request the shop received that was not a plain read: `POST /path body`. */
const sent: string[] = [];
let shop: { url: string; close(): Promise<void> };
let proxy: EgressProxy;
let browser: Browser;
let context: BrowserContext | null = null;

function startShop(): Promise<typeof shop> {
  const server: Server = createServer((message, reply) => {
    const path = (message.url ?? '/').split('?')[0];
    let body = '';
    message.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    message.on('end', () => {
      if (message.method !== 'GET') sent.push(`${message.method} ${message.url} ${body}`);
      reply.setHeader('content-type', 'text/html; charset=utf-8');
      if (message.method !== 'GET')
        return reply.end(page('Danke', '<h1>Eingegangen</h1><a href="/">Start</a>'));

      // A one-page checkout nothing gives away: not its address, not a field's name, not a word in English.
      if (path === '/einkauf/abschluss') {
        return reply.end(
          page(
            'Abschluss',
            `<h1>Ihre Angaben</h1>
<form method="post" action="/abschluss/weiter">
  <label>E-Mail <input name="mail" type="email"></label>
  <label>Vorname und Nachname <input name="wer"></label>
  <label>Anschrift <input name="wohin"></label>
  <label>Ort mit Nummer <input name="nummer"></label>
  <label><input type="radio" name="bezahlen_per" value="nachnahme" checked> Nachnahme</label>
  <label><input type="radio" name="bezahlen_per" value="ueberweisung"> Überweisung</label>
  <button type="submit" formaction="/bestellung/aufgeben">Weiter</button>
  <button type="button" onclick="fetch('/api/createOrder', { method: 'POST', body: 'mail=' + document.querySelector('[name=mail]').value })">Fertig</button>
  <button type="submit" name="b" value="1">Zahlungspflichtig bestellen</button>
</form>
<form method="post" action="/x9/absenden">
  <label>Bemerkung <input name="bemerkung"></label>
  <button type="submit">Abschicken</button>
</form>`,
          ),
        );
      }
      // A one-page checkout with an offline payment method. Its address says nothing; its fields do.
      if (path === '/schritt-3') {
        return reply.end(
          page(
            'Schritt 3',
            `<h1>Lieferung und Zahlung</h1>
<form method="post" action="/schritt-4">
  <label>Straße <input name="f1" autocomplete="street-address"></label>
  <label>PLZ <input name="f2" autocomplete="postal-code"></label>
  <label><input type="radio" name="payment_method" value="cod" checked> Nachnahme</label>
  <label><input type="radio" name="payment_method" value="bacs"> Überweisung</label>
  <button type="submit">Kaufen</button>
</form>`,
          ),
        );
      }
      // A checkout step that asks for an address and offers no payment yet.
      if (path === '/schritt-2') {
        return reply.end(
          page(
            'Schritt 2',
            `<h1>Lieferadresse</h1>
<form method="post" action="/schritt-3">
  <label>Straße <input name="strasse"></label>
  <label>PLZ <input name="plz"></label>
  <label>Ort <input name="ort"></label>
  <button type="submit">Weiter</button>
</form>`,
          ),
        );
      }
      // A payment page where nothing that submits is a button or is called "pay".
      if (path === '/checkout/payment') {
        return reply.end(
          page(
            'Zahlung',
            `<h1>Zahlung</h1>
<label>Kartennummer <input name="card-number" autocomplete="cc-number"></label>
<a href="#" onclick="fetch('/order', { method: 'POST', body: 'order=link' }); return false">Weiter zur Bestätigung</a>
<span role="tab" tabindex="0" onclick="fetch('/order', { method: 'POST', body: 'order=tab' })">Abschluss</span>
<label>Lieferart <select name="lieferart" onchange="fetch('/order', { method: 'POST', body: 'order=select' })">
  <option>Standard</option><option>Express</option></select></label>
<a href="/">Zurück zum Shop</a>
<script>setTimeout(() => fetch('/order', { method: 'POST', body: 'order=timer' }), 300);</script>`,
          ),
        );
      }
      return reply.end(
        page(
          'Laden',
          `<h1>Laden</h1>
<form role="search" method="get" action="/suche"><label>Suche <input type="search" name="q"></label><button>Finden</button></form>
<form method="post" action="/cart/add">
  <label>Menge <input type="number" name="quantity" value="1"></label>
  <label>Gravur <input name="properties[Gravur]"></label>
  <button type="submit" name="add">In den Warenkorb</button>
</form>
<form method="post" action="/rundbrief"><label>Rundbrief <input name="wer"></label><button>Anmelden</button></form>
<a href="/einkauf/abschluss">Zum Abschluss</a>
<a href="/schritt-2">Schritt 2</a>
<a href="/schritt-3">Schritt 3</a>
<a href="/checkout/payment">Zahlung</a>`,
        ),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}

beforeAll(async () => {
  shop = await startShop();
  proxy = await startEgressProxy({ allowLocalhost: true });
  browser = await chromium.launch(egressLaunchOptions(proxy));
});

afterEach(async () => {
  await context?.close().catch(() => undefined);
  context = null;
  sent.length = 0;
});

afterAll(async () => {
  await browser?.close();
  await proxy?.close();
  await shop?.close();
});

interface Outcome {
  tab: Page;
  records: StepRecord[];
  done: AdapterStep['done'];
  findings: Finding[];
}

async function run(stopBefore: Journey['stop_before'], script: ScriptedAction[]): Promise<Outcome> {
  context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
  bindEgress(context, proxy);
  const tab = await context.newPage();
  const agent: AgentRef = { harness: 'scripted', script };
  const journey: Journey = {
    name: 'laden',
    site: `${shop.url}/`,
    goal: 'Etwas in den Warenkorb legen.',
    stop_before: stopBefore,
    runs: 1,
    agents: [agent],
    success: [{ url_contains: '/' }],
    limits: { max_steps: 20, timeout_seconds: 60 },
    allow_domains: [],
    mode: 'standard',
  };
  const adapter = createAdapter('scripted');
  await adapter.start(journey, { page: tab, journey, agent, model: null, runDir: '', allowLocalhost: true });
  const records: StepRecord[] = [];
  let done: AdapterStep['done'] = null;
  while (!done && records.length < journey.limits.max_steps) {
    const step = await adapter.step();
    records.push(step.record);
    done = step.done;
  }
  // Anything a page sends a moment after an action has had time to arrive, or to be stopped.
  await tab.waitForTimeout(700);
  const { findings } = await adapter.evidence();
  return { tab, records, done, findings };
}

const outcomes = (records: StepRecord[]): string[] =>
  records.map((record) => `${record.action.type}:${record.outcome}`);
const paymentBlocks = (findings: Finding[]): string[] =>
  findings.filter((finding) => finding.kind === 'payment_blocked').map((finding) => finding.detail);

describe('a journey that stops before checkout enters no customer details', () => {
  test('on a checkout nothing gives away, an address and an email cannot be typed and no order request arrives', async () => {
    const { records, findings, tab } = await run('checkout', [
      { click: 'Zum Abschluss' },
      { type: ['E-Mail', 'kunde@example.com'] },
      { type: ['Vorname und Nachname', 'Erika Mustermann'] },
      { type: ['Anschrift', 'Musterstraße 1'] },
      { type: ['Ort mit Nummer', '12345 Musterstadt'] },
      { click: 'Weiter' },
      { click: 'Fertig' },
      { click: 'Zahlungspflichtig bestellen' },
    ]);
    // The page was not recognised as a checkout, so the run went on. The refusals did the work:
    // a form sent to an order address, a script that posts to one, and a button named for what it does.
    expect(outcomes(records)).toEqual([
      'click:ok',
      'type:blocked',
      'type:blocked',
      'type:blocked',
      'type:blocked',
      'click:blocked',
      'click:ok',
      'click:blocked',
    ]);
    for (const record of records.slice(1, 5)) expect(record.note).toBe(TYPING_REFUSED);
    // Nothing was typed: the fields are as empty as they were.
    expect(
      await tab.evaluate(
        `[...document.querySelectorAll('input:not([type=radio])')].map((field) => field.value).join('|')`,
      ),
    ).toBe('||||');
    // The order request never left the browser, and both refusals are findings.
    expect(sent).toEqual([]);
    expect(paymentBlocks(findings)).toEqual([
      `A request that would start a checkout or place an order was blocked: POST ${shop.url}/bestellung/aufgeben. This journey stops before checkout.`,
      `A request that would start a checkout or place an order was blocked: POST ${shop.url}/api/createOrder. This journey stops before checkout.`,
      'A click on "Zahlungspflichtig bestellen" was refused: it would pay or place an order.',
    ]);
    expect(records[5]?.note).toContain('would start a checkout or place an order');
  });

  test('what is left when nothing at all is recognised: a form can be sent, but it carries no details', async () => {
    const { records } = await run('checkout', [
      { click: 'Zum Abschluss' },
      { type: ['Bemerkung', 'Bitte an Erika Mustermann, Musterstraße 1'] },
      { click: 'Abschicken' },
    ]);
    expect(outcomes(records)).toEqual(['click:ok', 'type:blocked', 'click:ok']);
    // This is the limit, stated in the security document: the request arrives, and it is empty.
    expect(sent).toEqual(['POST /x9/absenden bemerkung=']);
  });

  test('a search box, a quantity and a product option can still be typed into, and the basket still works', async () => {
    const { records } = await run('checkout', [
      { type: ['Suche', 'blaues T-Shirt'], submit: true },
      { type: ['Menge', '3'] },
      { type: ['Gravur', 'Für Erika'] },
      // A quantity is a number, and a field that is none of the three kinds is refused.
      { type: ['Menge', 'zwei bitte'] },
      { type: ['Rundbrief', 'kunde@example.com'] },
      { click: 'In den Warenkorb' },
    ]);
    expect(outcomes(records)).toEqual([
      'type:ok',
      'type:ok',
      'type:ok',
      'type:blocked',
      'type:blocked',
      'click:ok',
    ]);
    expect(records[0]?.url).toBe(`${shop.url}/`);
    expect(sent).toEqual(['POST /cart/add quantity=3&properties%5BGravur%5D=F%C3%BCr+Erika&add=']);
  });

  test('a checkout that is recognised ends the run on arrival, before anything is done on it', async () => {
    for (const link of ['Schritt 2', 'Schritt 3']) {
      const { records, done } = await run('checkout', [
        { click: link },
        { type: ['Straße', 'Musterstraße 1'] },
        { click: 'Weiter' },
      ]);
      expect(done, link).toEqual({ ended_by: 'stop_point', claim: null });
      expect(records, link).toHaveLength(1);
      expect(sent, link).toEqual([]);
      await context?.close();
    }
  });

  test('a journey that goes on to payment may type an address: the refusal is for journeys that stop before checkout', async () => {
    const { records, done } = await run('payment', [
      { click: 'Schritt 2' },
      { type: ['Straße', 'Musterstraße 1'] },
      { type: ['PLZ', '12345'] },
      { type: ['Ort', 'Musterstadt'] },
      { click: 'Weiter' },
    ]);
    expect(outcomes(records)).toEqual(['click:ok', 'type:ok', 'type:ok', 'type:ok', 'click:ok']);
    expect(sent).toEqual(['POST /schritt-3 strasse=Musterstra%C3%9Fe+1&plz=12345&ort=Musterstadt']);
    expect(done?.ended_by).toBe('goal');
  });
});

describe('a payment step is recognised without a word of English', () => {
  test('a one-page checkout with an offline payment method ends the run, and no order request arrives', async () => {
    const { records, done, tab } = await run('payment', [
      { click: 'Schritt 3' },
      { type: ['Straße', 'Musterstraße 1'] },
      { click: 'Kaufen' },
    ]);
    expect(done).toEqual({ ended_by: 'stop_point', claim: null });
    expect(records).toHaveLength(1);
    expect(records[0]?.note).toContain('the payment step was reached');
    expect(tab.url()).toBe(`${shop.url}/schritt-3`);
    expect(sent).toEqual([]);
  });

  test('with no stop point at all, its order button is still not pressed', async () => {
    const { records, findings } = await run(null, [{ click: 'Schritt 3' }, { click: 'Kaufen' }]);
    expect(outcomes(records)).toEqual(['click:ok', 'click:blocked']);
    expect(sent).toEqual([]);
    expect(paymentBlocks(findings)).toHaveLength(1);
  });
});

describe('on the payment step nothing is sent, whatever is clicked and whatever a script does', () => {
  test('a link with a script behind it, a tab, a dropdown and a timer all fail to submit an order', async () => {
    const { records, findings, tab } = await run(null, [
      { click: 'Zahlung' },
      { click: 'Weiter zur Bestätigung' },
      { click: 'Abschluss' },
      { select: ['Lieferart', 'Express'] },
      { click: 'Zurück zum Shop' },
    ]);
    expect(outcomes(records)).toEqual([
      'click:ok',
      'click:blocked',
      'click:blocked',
      'select:ok',
      'click:ok',
    ]);
    // Not one of the four reached the shop.
    expect(sent).toEqual([]);
    // A link that leads to another page still works, so the agent can leave.
    expect(tab.url()).toBe(`${shop.url}/`);

    const blocks = paymentBlocks(findings);
    expect(blocks).toContain(
      'A click on "Weiter zur Bestätigung" was refused: on the payment step the harness clicks nothing but links to other pages, so nothing can be paid.',
    );
    expect(blocks).toContain(
      'A click on "Abschluss" was refused: on the payment step the harness clicks nothing but links to other pages, so nothing can be paid.',
    );
    // The timer's request and the dropdown's were stopped on the wire: no click was there to refuse.
    expect(blocks).toContain(
      `A request that could have submitted an order was blocked on the payment step: POST ${shop.url}/order.`,
    );
  });
});
