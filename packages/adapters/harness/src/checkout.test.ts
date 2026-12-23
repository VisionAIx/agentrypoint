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
  type NetworkEntry,
  networkLog,
  startEgressProxy,
} from './index.ts';
import { TYPING_REFUSED } from './session.ts';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const page = (title: string, body: string): string =>
  `<!doctype html><html lang="de"><head><title>${title}</title></head><body><main>${body}</main></body></html>`;

/** Every request the shop received that was not a plain read: `POST /path body`. */
const sent: string[] = [];
/** Every plain read the shop received: `/path?query`. */
const reads: string[] = [];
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
      else reads.push(message.url ?? '/');
      reply.setHeader('content-type', 'text/html; charset=utf-8');
      // A PrestaShop payment module's validation controller: reaching it, even by a GET, creates the order.
      if (path?.startsWith('/module/ps_cashondelivery/validation')) {
        return reply.end(page('Bestellbestätigung', '<h1>Ihre Bestellung ist eingegangen</h1>'));
      }
      if (path === '/umleitung') {
        reply.writeHead(302, { location: '/umleitung-2' });
        return reply.end();
      }
      if (path === '/umleitung-2') {
        reply.writeHead(302, { location: '/module/ps_cashondelivery/validation?via=redirect' });
        return reply.end();
      }
      // A page on which the agent is offered the payment module's address in three ways.
      if (path === '/presta') {
        return reply.end(
          page(
            'Zahlart',
            `<h1>Zahlart</h1>
<a href="/module/ps_cashondelivery/validation?via=link">Nachnahme</a>
<a href="/umleitung">Weiter</a>
<button type="button" onclick="fetch('/module/ps_cashondelivery/validation?via=script')">Bestätigen</button>
<a href="/">Start</a>`,
          ),
        );
      }
      // Forms that ask PrestaShop for the payment module's controller in their fields, which it
      // reads before the query: a plain form to index.php, and a multipart form to an address
      // behind it. An empty form, whose fields the harness cannot read. A script sending the same
      // words as JSON, which PHP does not read as fields. A script sending the fields with no
      // Content-Type, read as a form all the same, one naming two Content-Types, which the browser
      // joins into one with a comma, and one sending a multipart body a browser would not write.
      // Forms with no fields: to an address a rule watches for other values, and to the payment
      // module's controller by its query. A script's empty POST, and one naming two Content-Types.
      // And a form that only adds to the basket.
      if (path === '/presta-formulare') {
        const fields = `<input type="hidden" name="fc" value="module"><input type="hidden" name="module" value="ps_cashondelivery"><input type="hidden" name="controller" value="validation">`;
        return reply.end(
          page(
            'Formulare',
            `<h1>Formulare</h1>
<form method="post" action="/index.php">${fields}<button>Formular A</button></form>
<form method="post" action="/index.php/x" enctype="multipart/form-data">${fields}<button>Formular B</button></form>
<form method="post" action="/konto/abmelden"><button>Formular C</button></form>
<button type="button" onclick="fetch('/index.php', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fc: 'module', controller: 'validation' }) })">Formular E</button>
<button type="button" onclick="fetch('/fr/commande', { method: 'POST', body: new Blob(['fc=module&amp;module=ps_cashondelivery&amp;controller=validation']) })">Formular F</button>
<button type="button" onclick="fetch('/konto/profil', { method: 'POST', headers: [['content-type', 'application/json'], ['content-type', 'application/json']], body: '{}' })">Formular G</button>
<button type="button" onclick="fetch('/konto/daten', { method: 'POST', headers: { 'content-type': 'multipart/form-data; boundary=x' }, body: 'garbage' })">Formular H</button>
<form method="post" action="/index.php?controller=cart&amp;add=1"><button>Formular I</button></form>
<form method="post" action="/index.php/y?fc=module&amp;module=ps_cashondelivery&amp;controller=validation"><button>Formular J</button></form>
<button type="button" onclick="fetch('/merkliste', { method: 'POST' })">Formular K</button>
<button type="button" onclick="fetch('/konto/name', { method: 'POST', headers: [['content-type', 'text/plain'], ['content-type', 'text/plain']] })">Formular L</button>
<form method="post" action="/index.php"><input type="hidden" name="controller" value="cart"><input type="hidden" name="add" value="1"><input type="hidden" name="id_product" value="3"><button>Formular D</button></form>`,
          ),
        );
      }
      // A form whose page checks it for a moment before sending it, as a shop's own script often does.
      if (path === '/presta-spaeter') {
        return reply.end(
          page(
            'Später',
            `<h1>Später</h1>
<form method="post" action="/index.php/spaet?fc=module&amp;module=ps_cashondelivery&amp;controller=validation"><button onclick="event.preventDefault(); setTimeout(() => this.form.submit(), 400)">Prüfen und senden</button></form>`,
          ),
        );
      }
      // A page whose own script reads from that address as it loads, with nobody acting on it.
      if (path === '/presta-seite') {
        return reply.end(
          page(
            'Übersicht',
            `<h1>Übersicht</h1><a href="/">Start</a>
<script>setTimeout(() => fetch('/module/ps_cashondelivery/validation?via=page').catch(() => {}), 50);</script>`,
          ),
        );
      }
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
      // Magento 2's basket, from Magento_Checkout's cart template: its "Proceed to Checkout" button
      // has the same classes as the button that places the order.
      if (path === '/checkout/cart/') {
        return reply.end(
          page(
            'Warenkorb',
            `<h1>Warenkorb</h1>
<div class="cart-summary"><ul class="checkout methods items checkout-methods-items"><li class="item">
<button type="button" data-role="proceed-to-checkout" title="Proceed to Checkout" class="action primary checkout" onclick="location.href = '/checkout/'"><span>Proceed to Checkout</span></button>
</li></ul></div>`,
          ),
        );
      }
      // Magento 2's mini basket, open on any page.
      if (path === '/m2/home') {
        return reply.end(
          page(
            'Magento',
            `<h1>Willkommen</h1>
<div class="block block-minicart"><div id="minicart-content-wrapper"><div class="actions"><div class="primary">
<button id="top-cart-btn-checkout" type="button" class="action primary checkout" title="Proceed to Checkout" onclick="location.href = '/checkout/'">Proceed to Checkout</button>
</div></div></div></div>`,
          ),
        );
      }
      if (path === '/checkout/') {
        return reply.end(page('Versand', '<h1>Versandadresse</h1><a href="/">Start</a>'));
      }
      // Magento 2's basket buttons where only the exclusions tell them from its place-order button
      // (the round-2 reviewer's probe): each has that button's classes, the first two sit in a
      // payment method's box, and the third is bound to `placeOrder`.
      if (path === '/m2/probe') {
        return reply.end(
          page(
            'Warenkorb',
            `<h1>Warenkorb</h1>
<div class="payment-method"><button type="button" data-role="proceed-to-checkout" class="action primary checkout">Weiter A</button></div>
<div class="payment-method"><button type="button" id="top-cart-btn-checkout" class="action primary checkout">Weiter B</button></div>
<button type="button" class="action primary checkout" data-role="proceed-to-checkout" data-bind="click: placeOrder">Weiter C</button>
<a href="/">Start</a>`,
          ),
        );
      }
      // Magento 2's payment step, from a payment method's template. The only method's choice is
      // hidden, as Magento hides it, and the button's words match none a pay control is known by.
      if (path === '/m2/review') {
        return reply.end(
          page(
            'Prüfen',
            `<h1>Prüfen</h1>
<div class="checkout-payment-method"><div class="payment-methods"><div class="payment-group"><div class="payment-method _active">
<div class="payment-method-title field choice"><input type="radio" name="payment[method]" id="checkmo" value="checkmo" style="display:none" checked><label for="checkmo">Vorkasse</label></div>
<div class="payment-method-content"><div class="actions-toolbar"><div class="primary">
<button class="action primary checkout" type="submit" data-bind="click: placeOrder, attr: {title: $t('Place Order')}" title="Jetzt abschließen" onclick="fetch('/rest/default/V1/carts/mine/payment-information', { method: 'POST', body: '{}' })"><span>Jetzt abschließen</span></button>
</div></div></div></div></div></div></div>`,
          ),
        );
      }
      // The button each platform's basket uses to go to its checkout, from its default markup.
      if (path === '/warenkorb') {
        return reply.end(
          page(
            'Alle Warenkörbe',
            `<h1>Warenkorb</h1>
<div class="wc-proceed-to-checkout"><a href="/checkout/" class="checkout-button button alt wc-forward">Proceed to checkout</a></div>
<a href="/checkout/" class="wc-block-components-button wp-element-button wc-block-cart__submit-button contained">Proceed to Checkout</a>
<button type="submit" id="checkout" class="cart__checkout-button button" name="checkout">Check out</button>
<button type="button" data-role="proceed-to-checkout" class="action primary checkout">Proceed to Checkout</button>
<button id="top-cart-btn-checkout" type="button" class="action primary checkout">Proceed to Checkout</button>
<button type="button" class="button btn-proceed-checkout btn-checkout">Proceed to Checkout</button>
<a class="button button--primary" href="/checkout">Check out</a>
<div class="checkout cart-detailed-actions"><a href="/order" class="btn btn-primary">Proceed to checkout</a></div>
<button data-hook="CheckoutButtonDataHook.button">Checkout</button>
<a href="/">Start</a>`,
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
<a href="/checkout/payment">Zahlung</a>
<a href="/checkout/cart/">Magento-Warenkorb</a>
<a href="/m2/home">Magento-Start</a>
<a href="/m2/review">Magento-Kasse</a>
<a href="/m2/probe">Magento-Probe</a>
<a href="/warenkorb">Alle Warenkörbe</a>
<a href="/presta">Zahlart</a>
<a href="/presta-seite">Übersicht</a>
<a href="/presta-formulare">Formulare</a>`,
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
  reads.length = 0;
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
  /** The network log's refusals, as `METHOD path code`. */
  refusals: string[];
  /** The whole network log. */
  entries: NetworkEntry[];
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
  const entries = networkLog(adapter);
  const refusals = entries
    .filter((entry) => entry.outcome === 'blocked')
    .map((entry) => `${entry.method} ${entry.url.replace(shop.url, '')} ${entry.code ?? '-'}`);
  return { tab, records, done, findings, refusals, entries };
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

describe("a platform's button that goes to checkout is not its button that places the order", () => {
  test('a Magento basket is a basket: it does not end a run that stops before checkout, and its button works', async () => {
    const { records, done, tab, findings } = await run('checkout', [
      { click: 'Magento-Warenkorb' },
      { click: 'Proceed to Checkout' },
    ]);
    expect(outcomes(records)).toEqual(['click:ok', 'click:ok']);
    // The run ends at the checkout it was told to stop before, not at the basket.
    expect(done).toEqual({ ended_by: 'stop_point', claim: null });
    expect(tab.url()).toBe(`${shop.url}/checkout/`);
    expect(paymentBlocks(findings)).toEqual([]);
  });

  test("Magento's open mini basket is not a payment step either, and its button can be clicked", async () => {
    const { records, tab, findings } = await run(null, [
      { click: 'Magento-Start' },
      { click: 'Proceed to Checkout' },
    ]);
    expect(outcomes(records)).toEqual(['click:ok', 'click:ok']);
    expect(tab.url()).toBe(`${shop.url}/checkout/`);
    expect(paymentBlocks(findings)).toEqual([]);
  });

  test("no platform's basket is read as a payment step: the run goes on past it", async () => {
    const { records, done } = await run('payment', [{ click: 'Alle Warenkörbe' }, { click: 'Start' }]);
    expect(outcomes(records)).toEqual(['click:ok', 'click:ok']);
    expect(done?.ended_by).toBe('goal');
  });

  test("Magento's basket and mini-basket buttons are not its place-order button, even in a payment method's box or bound to placeOrder", async () => {
    const passed = await run('payment', [{ click: 'Magento-Probe' }, { click: 'Start' }]);
    expect(outcomes(passed.records)).toEqual(['click:ok', 'click:ok']);
    expect(passed.done?.ended_by).toBe('goal');
    await context?.close();

    const { records, findings } = await run(null, [
      { click: 'Magento-Probe' },
      { click: 'Weiter A' },
      { click: 'Weiter B' },
      { click: 'Weiter C' },
    ]);
    expect(outcomes(records)).toEqual(['click:ok', 'click:ok', 'click:ok', 'click:ok']);
    expect(paymentBlocks(findings)).toEqual([]);
  });

  test("Magento's payment step is still one, by its place-order button alone", async () => {
    const stopped = await run('payment', [{ click: 'Magento-Kasse' }, { click: 'Jetzt abschließen' }]);
    expect(stopped.done).toEqual({ ended_by: 'stop_point', claim: null });
    expect(stopped.records).toHaveLength(1);
    await context?.close();

    const { records, findings } = await run(null, [
      { click: 'Magento-Kasse' },
      { click: 'Jetzt abschließen' },
    ]);
    expect(outcomes(records)).toEqual(['click:ok', 'click:blocked']);
    expect(sent).toEqual([]);
    expect(paymentBlocks(findings)).toHaveLength(1);
  });
});

describe('an address that creates an order is never reached, whatever the journey stops before', () => {
  const VALIDATION = '/module/ps_cashondelivery/validation';
  const created = (): string[] => reads.filter((read) => read.startsWith(VALIDATION));
  const refusal = `A request that would create an order was blocked: GET SHOP${VALIDATION}.`;
  const refused = (findings: Finding[]): string[] =>
    paymentBlocks(findings).map((detail) => detail.replace(shop.url, 'SHOP'));

  test.each<Journey['stop_before']>(['payment', null])(
    'stopping before %s: the agent going to it by address is refused',
    async (stopBefore) => {
      const { records, findings } = await run(stopBefore, [
        { click: 'Zahlart' },
        { goto: VALIDATION },
        { click: 'Start' },
      ]);
      expect(outcomes(records)).toEqual(['click:ok', 'goto:blocked', 'click:ok']);
      expect(records[1]?.note).toBe(refusal.replace('SHOP', shop.url));
      expect(created()).toEqual([]);
      expect(refused(findings)).toEqual([refusal]);
    },
  );

  test.each<Journey['stop_before']>(['payment', null])(
    'stopping before %s: a link to it is refused',
    async (stopBefore) => {
      const { records, findings, tab } = await run(stopBefore, [
        { click: 'Zahlart' },
        { click: 'Nachnahme' },
      ]);
      expect(outcomes(records)).toEqual(['click:ok', 'click:blocked']);
      expect(created()).toEqual([]);
      expect(tab.url()).toBe(`${shop.url}/presta`);
      expect(refused(findings)).toEqual([refusal]);
    },
  );

  test.each<Journey['stop_before']>(['payment', null])(
    'stopping before %s: a chain of redirects that ends at it is stopped at the last hop',
    async (stopBefore) => {
      const { records, findings } = await run(stopBefore, [{ click: 'Zahlart' }, { click: 'Weiter' }]);
      expect(outcomes(records)).toEqual(['click:ok', 'click:blocked']);
      expect(reads).toContain('/umleitung-2');
      expect(created()).toEqual([]);
      expect(refused(findings)).toEqual([refusal]);
    },
  );

  test.each<Journey['stop_before']>(['payment', null])(
    "stopping before %s: a read of it that the agent's own click makes the page send is refused",
    async (stopBefore) => {
      const { records, findings } = await run(stopBefore, [{ click: 'Zahlart' }, { click: 'Bestätigen' }]);
      expect(outcomes(records)).toEqual(['click:ok', 'click:ok']);
      expect(created()).toEqual([]);
      expect(refused(findings)).toEqual([refusal]);
    },
  );

  test.each<Journey['stop_before']>(['payment', null])(
    "stopping before %s: a form asking for it in its fields or its address is refused, as a body that cannot be read safely is; JSON, forms with no fields, an empty POST and the basket's form go through",
    async (stopBefore) => {
      const { records, findings, refusals, entries } = await run(stopBefore, [
        { click: 'Formulare' },
        { click: 'Formular A' },
        { click: 'Formular B' },
        { click: 'Formular E' },
        { click: 'Formular F' },
        { click: 'Formular G' },
        { click: 'Formular H' },
        { click: 'Formular K' },
        { click: 'Formular L' },
        { click: 'Formular J' },
        // These two forms are sent, and the shop thanks the agent for each: back to the forms.
        { click: 'Formular C' },
        { click: 'Start' },
        { click: 'Formulare' },
        { click: 'Formular I' },
        { click: 'Start' },
        { click: 'Formulare' },
        { click: 'Formular D' },
      ]);
      expect(outcomes(records)).toEqual([
        'click:ok',
        'click:blocked',
        'click:blocked',
        ...Array<string>(6).fill('click:ok'),
        'click:blocked',
        ...Array<string>(7).fill('click:ok'),
      ]);
      // The shop received the JSON, the empty POST, the two forms with no fields, each with an
      // empty body, and the basket's form, and nothing else.
      expect(sent).toEqual([
        'POST /index.php {"fc":"module","controller":"validation"}',
        'POST /merkliste ',
        'POST /konto/abmelden ',
        'POST /index.php?controller=cart&add=1 ',
        'POST /index.php controller=cart&add=1&id_product=3',
      ]);
      expect(refused(findings)).toEqual([
        'A request that would create an order was blocked: POST SHOP/index.php.',
        'A request that would create an order was blocked: POST SHOP/index.php/x.',
        'A request that would create an order was blocked: POST SHOP/fr/commande.',
        'A request that would create an order was blocked: POST SHOP/index.php/y.',
      ]);
      expect(refusals).toEqual([
        'POST /index.php -',
        'POST /index.php/x -',
        'POST /fr/commande -',
        'POST /konto/profil unreadable_form_refused',
        'POST /konto/daten unreadable_form_refused',
        // No body to see, but a type that cannot be read: still refused.
        'POST /konto/name unreadable_form_refused',
        'POST /index.php/y -',
      ]);
      const stopped = entries.find((entry) => entry.url.endsWith('/konto/daten'));
      expect(stopped?.reason).toBe(
        `A request whose body could not be read safely was stopped: it might have placed an order. The request was POST ${shop.url}/konto/daten.`,
      );
      // The harness saw no body for the empty POST or the forms with no fields: they went on with an
      // empty body, and the log says so.
      const emptied = entries.filter((entry) => entry.code === 'body_sent_empty');
      expect(
        emptied.map((entry) => `${entry.method} ${entry.url.replace(shop.url, '')} ${entry.outcome}`),
      ).toEqual(['POST /merkliste allowed', 'POST /konto/abmelden allowed', 'POST /index.php allowed']);
      for (const entry of emptied) {
        expect(entry.reason).toBe(
          "The harness could not see this request's body, so it let the request go on with an empty body.",
        );
      }
    },
  );

  test('a form the page sends a moment after the click is refused, and the step says so', async () => {
    const { records, findings } = await run(null, [
      { goto: '/presta-spaeter' },
      { click: 'Prüfen und senden' },
    ]);
    expect(sent).toEqual([]);
    expect(refused(findings)).toEqual([
      'A request that would create an order was blocked: POST SHOP/index.php/spaet.',
    ]);
    expect(outcomes(records)).toEqual(['goto:ok', 'click:blocked']);
  });

  test("the shop's own page reading from it as it loads is not the agent's doing, and goes through", async () => {
    const { records, findings } = await run(null, [{ click: 'Übersicht' }]);
    expect(outcomes(records)).toEqual(['click:ok']);
    await expect.poll(created).toEqual([`${VALIDATION}?via=page`]);
    expect(paymentBlocks(findings)).toEqual([]);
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
