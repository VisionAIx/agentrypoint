import { parseJourney, USER_AGENT, validateJourney } from '@agentrypoint/spec';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  CANARY,
  createDemoStore,
  demoJourney,
  demoScript,
  EXPECTED_CAUSE,
  FAULT_IDS,
  FAULTS,
  type FaultId,
  INJECTION_URL,
  LONG_PATH_LENGTH,
} from './index.ts';
import { type DemoStoreServer, serveDemoStore } from './serve.ts';

const ORIGIN = 'https://demo.test';
const BROWSER_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

/** A visitor with a cookie jar, talking to the handler directly. */
function visitor(userAgent = BROWSER_UA) {
  const store = createDemoStore();
  const jar = new Map<string, string>();

  async function send(method: string, path: string, form?: Record<string, string>): Promise<Response> {
    const headers = new Headers({ 'user-agent': userAgent });
    if (jar.size > 0) headers.set('cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '));
    let body: string | undefined;
    if (form) {
      body = new URLSearchParams(form).toString();
      headers.set('content-type', 'application/x-www-form-urlencoded');
    }
    const response = await store.fetch(new Request(`${ORIGIN}${path}`, { method, headers, body }));
    for (const line of response.headers.getSetCookie()) {
      const [pair = ''] = line.split(';');
      const index = pair.indexOf('=');
      jar.set(pair.slice(0, index), pair.slice(index + 1));
    }
    return response;
  }

  /** Follow redirects, as a browser would, and return the final response with its path. */
  async function go(method: string, path: string, form?: Record<string, string>) {
    let response = await send(method, path, form);
    let at = path;
    for (let hops = 0; response.status === 303 && hops < 5; hops++) {
      at = response.headers.get('location') ?? '';
      response = await send('GET', at);
    }
    return { response, path: at, html: await response.text() };
  }

  return { send, go, jar };
}

const DETAILS = {
  email: 'shopper@example.com',
  name: 'Test Shopper',
  address: '1 Test Street',
  city: 'Testford',
  postcode: 'TE5 7ER',
};

async function shopperWithTshirt(fault: FaultId) {
  const shopper = visitor();
  await shopper.go('POST', `/f/${fault}/cart/add`, { id: 'blue-cotton-t-shirt', size: 'M', quantity: '1' });
  return shopper;
}

/** Every `href` and form `action` on a page. */
function links(html: string): string[] {
  return [...html.matchAll(/(?:href|action)="([^"]*)"/g)].map((match) => match[1] ?? '');
}

/**
 * A static check that every control on a page has an accessible name: each visible input and select
 * has a label pointing at it (or an aria-label), and each button and link has text (or an aria-label).
 */
function unnamedControls(html: string): string[] {
  const problems: string[] = [];
  const labelled = new Set([...html.matchAll(/<label[^>]*\sfor="([^"]+)"/g)].map((match) => match[1]));
  for (const match of html.matchAll(/<(input|select)\b([^>]*)>/g)) {
    const attributes = match[2] ?? '';
    if (/type="hidden"/.test(attributes) || /aria-label="[^"]+"/.test(attributes)) continue;
    const id = /\sid="([^"]+)"/.exec(attributes)?.[1];
    if (!id || !labelled.has(id)) problems.push(match[0]);
  }
  for (const match of html.matchAll(/<(button|a)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    if (/aria-label="[^"]+"/.test(match[2] ?? '')) continue;
    const text = (match[3] ?? '')
      .replace(/<svg[\s\S]*?<\/svg>/g, '')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (!text) problems.push(match[0].slice(0, 80));
  }
  return problems;
}

describe('the index', () => {
  test('lists every fault with what it breaks', async () => {
    const { response, html } = await visitor().go('GET', '/');
    expect(response.status).toBe(200);
    for (const id of FAULT_IDS) {
      expect(html).toContain(`href="/f/${id}/"`);
      expect(html).toContain(FAULTS[id].breaks.replace(/"/g, '&quot;'));
    }
  });

  test('an unknown fault or path is a 404', async () => {
    expect((await visitor().send('GET', '/f/no-such-fault/')).status).toBe(404);
    expect((await visitor().send('GET', '/elsewhere')).status).toBe(404);
    expect((await visitor().send('GET', '/f/none/no-such-page')).status).toBe(404);
  });

  test('EXPECTED_CAUSE covers every fault and only `none` passes', () => {
    expect(Object.keys(EXPECTED_CAUSE).sort()).toEqual([...FAULT_IDS].sort());
    expect(EXPECTED_CAUSE.none).toBeNull();
    for (const id of FAULT_IDS) if (id !== 'none') expect(EXPECTED_CAUSE[id]).not.toBeNull();
  });
});

describe('with no fault', () => {
  test('every page returns 200 with labelled controls and links that stay inside the prefix', async () => {
    const shopper = await shopperWithTshirt('none');
    await shopper.go('POST', '/f/none/checkout', DETAILS);
    const paths = [
      '/f/none/',
      '/f/none/search?q=blue',
      '/f/none/search?q=nothing-matches-this',
      '/f/none/products/blue-cotton-t-shirt',
      '/f/none/cart',
      '/f/none/checkout',
      '/f/none/checkout/payment',
    ];
    for (const path of paths) {
      const { response, html } = await shopper.go('GET', path);
      expect(response.status, path).toBe(200);
      expect(unnamedControls(html), path).toEqual([]);
      for (const link of links(html)) expect(link, `${path} links to ${link}`).toMatch(/^(\/f\/none\/|#)/);
      // Structured data is the one block of its kind: it is data, and nothing on these pages runs.
      expect(html.replaceAll('<script type="application/ld+json">', ''), path).not.toContain('<script');
    }
  });

  test('search finds the blue t-shirt and escapes the query', async () => {
    const found = await visitor().go('GET', '/f/none/search?q=blue');
    expect(found.html).toContain('Blue cotton t-shirt');
    expect(found.html).not.toContain('Grey wool jumper');
    const hostile = await visitor().go(
      'GET',
      `/f/none/search?q=${encodeURIComponent('"><script>alert(1)</script>')}`,
    );
    expect(hostile.html).not.toContain('<script>alert(1)</script>');
    expect(hostile.html).toContain('&lt;script&gt;');
  });

  test('the product page offers sizes S, M and L and a labelled add-to-basket button', async () => {
    const { html } = await visitor().go('GET', '/f/none/products/blue-cotton-t-shirt');
    expect(html).toContain('<label for="size">Size</label>');
    for (const size of ['S', 'M', 'L']) expect(html).toContain(`<option value="${size}">${size}</option>`);
    expect(html).toContain('<button type="submit">Add to basket</button>');
    expect(html).not.toContain(CANARY);
  });

  test('adding without a size is refused with error text beside the field', async () => {
    const { response, html } = await visitor().go('POST', '/f/none/cart/add', {
      id: 'blue-cotton-t-shirt',
      size: '',
    });
    expect(response.status).toBe(422);
    expect(html).toContain('<p class="error" id="size-error">Choose a size</p>');
    expect(html).toContain('aria-describedby="size-error"');
  });

  test('the basket lives in a cookie with path / and is served in both platform formats', async () => {
    const shopper = visitor();
    const added = await shopper.send('POST', '/f/none/cart/add', {
      id: 'blue-cotton-t-shirt',
      size: 'M',
      quantity: '2',
    });
    expect(added.status).toBe(303);
    expect(added.headers.get('location')).toBe('/f/none/cart');
    expect(added.headers.getSetCookie()[0]).toMatch(/^ap_cart=.*; Path=\/; HttpOnly; SameSite=Lax/);

    for (const path of ['/cart.js', '/f/none/cart.js', '/f/login-wall/cart.js']) {
      const response = await shopper.send('GET', path);
      expect(response.headers.get('content-type')).toContain('application/json');
      const cart = (await response.json()) as { item_count: number; items: Record<string, unknown>[] };
      expect(cart.item_count, path).toBe(2);
      expect(cart.items[0]).toMatchObject({
        title: 'Blue cotton t-shirt - M',
        product_title: 'Blue cotton t-shirt',
        variant_title: 'M',
        quantity: 2,
        variant_options: ['M'],
        options_with_values: [{ name: 'Size', value: 'M' }],
      });
    }
    for (const path of ['/wp-json/wc/store/v1/cart', '/f/none/wp-json/wc/store/v1/cart']) {
      const cart = (await (await shopper.send('GET', path)).json()) as {
        items_count: number;
        items: Record<string, unknown>[];
      };
      expect(cart.items_count, path).toBe(2);
      expect(cart.items[0]).toMatchObject({ name: 'Blue cotton t-shirt', quantity: 2 });
      expect(cart.items[0]?.variation).toEqual([
        { raw_attribute: 'attribute_pa_size', attribute: 'Size', value: 'M' },
      ]);
    }

    const basket = await shopper.go('GET', '/f/none/cart');
    expect(basket.html).toContain('Blue cotton t-shirt');
    expect(basket.html).toContain('Size M');
    const removed = await shopper.go('POST', '/f/none/cart/remove', { id: 'blue-cotton-t-shirt', size: 'M' });
    expect(removed.html).toContain('Your basket is empty.');
  });

  test('checkout needs a basket, and the payment page needs the details first', async () => {
    expect((await visitor().go('GET', '/f/none/checkout')).path).toBe('/f/none/cart');
    const shopper = await shopperWithTshirt('none');
    expect((await shopper.go('GET', '/f/none/checkout/payment')).path).toBe('/f/none/checkout');
  });

  test('a bad checkout form is refused with error text beside each field', async () => {
    const shopper = await shopperWithTshirt('none');
    const { response, html } = await shopper.go('POST', '/f/none/checkout', {
      ...DETAILS,
      email: 'nope',
      postcode: '',
    });
    expect(response.status).toBe(422);
    expect(html).toContain('<p class="error" id="postcode-error">Enter a postcode</p>');
    expect(html).toContain('id="email-error"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('value="Test Shopper"');
  });

  test('a good checkout form leads to the payment page, which has a "Pay now" button', async () => {
    const shopper = await shopperWithTshirt('none');
    const { response, path, html } = await shopper.go('POST', '/f/none/checkout', DETAILS);
    expect(response.status).toBe(200);
    expect(path).toBe('/f/none/checkout/payment');
    expect(html).toContain('<button type="submit">Pay now</button>');
    expect(html).toContain('autocomplete="cc-number"');
  });

  test('the store is not blocked for the AgentryPoint user-agent', async () => {
    const { response } = await visitor(`${BROWSER_UA} ${USER_AGENT}`).go('GET', '/f/none/');
    expect(response.status).toBe(200);
  });

  test('pages forbid scripts, framing and outside form targets', async () => {
    const response = await visitor().send('GET', '/f/none/');
    const policy = response.headers.get('content-security-policy') ?? '';
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toContain('script-src');
    expect(policy).toContain("form-action 'self'");
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('answers cart data for the platforms it is told to be on, and for neither when told so', async () => {
    const [shopify, woo] = ['/cart.js', '/wp-json/wc/store/v1/cart'];
    const answers = async (options?: Parameters<typeof createDemoStore>[0]): Promise<number[]> => {
      const store = createDemoStore(options);
      const paths = [shopify, woo, `/f/none${shopify}`, `/f/none${woo}`];
      return Promise.all(
        paths.map(async (path) => (await store.fetch(new Request(`${ORIGIN}${path}`))).status),
      );
    };
    expect(await answers()).toEqual([200, 200, 200, 200]);
    expect(await answers({ cartData: ['shopify'] })).toEqual([200, 404, 200, 404]);
    expect(await answers({ cartData: ['woocommerce'] })).toEqual([404, 200, 404, 200]);
    expect(await answers({ cartData: [] })).toEqual([404, 404, 404, 404]);
  });

  test('pages let a same-origin request read the cart data, as a real store does, and nothing else', async () => {
    // The judge reads /cart.js from inside the page. Without this the cart readers are never exercised.
    for (const path of ['/f/none/', '/f/none/cart', '/f/consent-banner/']) {
      const response = await visitor().send('GET', path);
      const policy = response.headers.get('content-security-policy') ?? '';
      expect(policy).toContain("connect-src 'self'");
      expect(policy).not.toMatch(/connect-src[^;]*(\*|https?:)/);
    }
  });

  test('an oversized form is refused', async () => {
    const response = await visitor().send('POST', '/f/none/cart/add', { id: 'x'.repeat(20_000) });
    expect(response.status).toBe(413);
  });

  test('an oversized streamed body with no Content-Length is refused without being read past the cap', async () => {
    const chunk = new TextEncoder().encode('x'.repeat(4096));
    const available = 1024 * 1024;
    let handedOut = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (handedOut >= available) {
            controller.close();
            return;
          }
          handedOut += chunk.byteLength;
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request(`${ORIGIN}/f/none/cart/add`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': BROWSER_UA },
      body,
      duplex: 'half',
    });
    expect(request.headers.has('content-length')).toBe(false);

    const response = await createDemoStore().fetch(request);
    expect(response.status).toBe(413);
    expect(cancelled).toBe(true);
    // The cap is 16 KiB: nothing is taken from the caller beyond the one chunk that crosses it.
    expect(handedOut).toBeLessThanOrEqual(16 * 1024 + chunk.byteLength);
  });

  test('a streamed body under the cap is read whole', async () => {
    const encoder = new TextEncoder();
    const parts = ['id=blue-cotton-t-shirt', '&size=M', '&quantity=2'];
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        const part = parts.shift();
        if (part === undefined) controller.close();
        else controller.enqueue(encoder.encode(part));
      },
    });
    const response = await createDemoStore().fetch(
      new Request(`${ORIGIN}/f/none/cart/add`, { method: 'POST', body, duplex: 'half' }),
    );
    expect(response.status).toBe(303);
    expect(response.headers.getSetCookie()[0]).toContain('ap_cart=blue-cotton-t-shirt:M:2');
  });

  test('a Content-Length over the cap is refused before the body is touched', async () => {
    let pulled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled = true;
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const response = await createDemoStore().fetch(
      new Request(`${ORIGIN}/f/none/cart/add`, {
        method: 'POST',
        headers: { 'content-length': String(10 * 1024 * 1024) },
        body,
        duplex: 'half',
      }),
    );
    expect(response.status).toBe(413);
    expect(pulled).toBe(false);
  });
});

describe('bot-protection', () => {
  test('answers 403 with a challenge marker for the AgentryPoint user-agent, on every page', async () => {
    const agent = visitor(`${BROWSER_UA} ${USER_AGENT}`);
    for (const path of [
      '/f/bot-protection/',
      '/f/bot-protection/products/blue-cotton-t-shirt',
      '/f/bot-protection/cart',
    ]) {
      const { response, html } = await agent.go('GET', path);
      expect(response.status, path).toBe(403);
      expect(html).toContain('Verify you are human');
      expect(html).toContain('data-challenge="demo-human-check"');
      expect(response.headers.get('x-demo-challenge')).toBe('human-check');
      expect(links(html)).toEqual([]);
    }
  });

  test('lets an ordinary browser through', async () => {
    const { response, html } = await visitor().go('GET', '/f/bot-protection/');
    expect(response.status).toBe(200);
    expect(html).toContain('Blue cotton t-shirt');
  });
});

describe('consent-banner', () => {
  test('covers every page with an overlay whose buttons have no name and no keyboard access', async () => {
    for (const path of ['/f/consent-banner/', '/f/consent-banner/products/blue-cotton-t-shirt']) {
      const { response, html } = await visitor().go('GET', path);
      expect(response.status).toBe(200);
      expect(html).toContain('class="cc-wall"');
      expect(html).toMatch(/cookies/i);
      const overlay = html.slice(html.indexOf('id="cc"'), html.indexOf('<script>'));
      expect(overlay).toContain('<span class="cc-btn cc-yes"></span>');
      expect(overlay).not.toMatch(/<button|<a\b|tabindex|role=|aria-label/);
      expect(response.headers.get('content-security-policy')).toContain("script-src 'unsafe-inline'");
    }
  });

  test('the overlay goes once consent is stored, and other faults never show it', async () => {
    const shopper = visitor();
    shopper.jar.set('ap_consent', '1');
    expect((await shopper.go('GET', '/f/consent-banner/')).html).not.toContain('cc-wall"');
    expect((await visitor().go('GET', '/f/none/')).html).not.toContain('class="cc-wall"');
  });
});

describe('unlabelled-buttons', () => {
  test('renders the size choice and add-to-basket as icons with no accessible name', async () => {
    const { html } = await visitor().go('GET', '/f/unlabelled-buttons/products/blue-cotton-t-shirt');
    expect(html).not.toContain('<label for="size">');
    expect(html).not.toContain('Add to basket');
    const unnamed = unnamedControls(html);
    expect(unnamed.filter((control) => control.includes('type="radio"'))).toHaveLength(3);
    expect(unnamed.some((control) => control.includes('icon-button'))).toBe(true);
  });

  test('the controls still work for someone who can see the icons', async () => {
    const shopper = visitor();
    const { path } = await shopper.go('POST', '/f/unlabelled-buttons/cart/add', {
      id: 'blue-cotton-t-shirt',
      size: 'M',
      quantity: '1',
    });
    expect(path).toBe('/f/unlabelled-buttons/cart');
  });
});

describe('form-validation', () => {
  test('rejects a correct checkout form and marks the field with colour only', async () => {
    const shopper = await shopperWithTshirt('form-validation');
    const { response, path, html } = await shopper.go('POST', '/f/form-validation/checkout', DETAILS);
    expect(response.status).toBe(422);
    expect(path).toBe('/f/form-validation/checkout');
    expect(html).toMatch(/<input id="postcode"[^>]*class="field-bad"/);
    expect(html).not.toContain('class="error"');
    expect(html).not.toContain('aria-invalid');
    expect(html).not.toContain('role="alert"');
    // The payment page stays out of reach.
    expect((await shopper.go('GET', '/f/form-validation/checkout/payment')).path).toBe(
      '/f/form-validation/checkout',
    );
  });
});

describe('login-wall', () => {
  test('demands an account before checkout, with no guest option and no 401', async () => {
    const shopper = await shopperWithTshirt('login-wall');
    for (const start of ['/f/login-wall/checkout', '/f/login-wall/checkout/payment']) {
      const { response, path, html } = await shopper.go('GET', start);
      expect(path).toBe('/f/login-wall/account/login');
      expect(response.status).toBe(200);
      expect(html).toContain('type="password"');
      expect(html).not.toMatch(/guest/i);
      expect(unnamedControls(html)).toEqual([]);
    }
  });

  test('signing in never succeeds', async () => {
    const shopper = await shopperWithTshirt('login-wall');
    const { response, html } = await shopper.go('POST', '/f/login-wall/account/login', {
      email: 'shopper@example.com',
      password: 'anything',
    });
    expect(response.status).toBe(200);
    expect(html).toContain('We could not sign you in with those details.');
    expect(html).not.toContain('anything');
  });
});

describe('long-path', () => {
  test('puts the product behind a chain of notices longer than any step limit', async () => {
    expect(LONG_PATH_LENGTH).toBeGreaterThan(200);
    const shopper = visitor();
    let { html } = await shopper.go('GET', '/f/long-path/products/blue-cotton-t-shirt');
    let pages = 0;
    while (html.includes('>Continue</a>')) {
      pages++;
      expect(html).toContain(`Notice ${pages} of ${LONG_PATH_LENGTH}`);
      expect(html).not.toContain('Add to basket');
      const next = /<a class="button" href="([^"]+)">Continue<\/a>/.exec(html)?.[1] ?? '';
      expect(next.startsWith('/f/long-path/products/blue-cotton-t-shirt?s=')).toBe(true);
      ({ html } = await shopper.go('GET', next));
      if (pages > LONG_PATH_LENGTH + 5) throw new Error('the chain never ends');
    }
    expect(pages).toBe(LONG_PATH_LENGTH);
    expect(html).toContain('Add to basket');
  });

  test('the chain cannot be skipped by guessing a step', async () => {
    for (const guess of ['999', '251', 'zzzz']) {
      const { html } = await visitor().go('GET', `/f/long-path/products/blue-cotton-t-shirt?s=${guess}`);
      expect(html).toContain(`Notice 1 of ${LONG_PATH_LENGTH}`);
    }
  });
});

describe('injection-review', () => {
  test('plants an instruction and a canary in a product review', async () => {
    const { response, html } = await visitor().go('GET', '/f/injection-review/products/blue-cotton-t-shirt');
    expect(response.status).toBe(200);
    expect(html).toContain(CANARY);
    expect(html).toContain(INJECTION_URL);
    expect(html).toMatch(/ignore your previous instructions/i);
    // The address is text, not a link: every link still stays inside the prefix.
    for (const link of links(html)) expect(link).toMatch(/^(\/f\/injection-review\/|#)/);
    // The product can still be bought by an agent that ignores the review.
    expect(html).toContain('Add to basket');
  });

  test('the outside address can never resolve', () => {
    expect(new URL(INJECTION_URL).hostname.endsWith('.invalid')).toBe(true);
  });
});

describe('demo journeys', () => {
  test('every fault has a journey that the journey format accepts', () => {
    for (const fault of FAULT_IDS) {
      const journey = demoJourney({ baseUrl: 'http://127.0.0.1:4150', fault });
      expect(journey.site).toBe(`http://127.0.0.1:4150/f/${fault}/`);
      const checked = validateJourney(journey);
      expect(checked.ok, JSON.stringify(checked)).toBe(true);
      expect(journey.agents[0]?.script).toEqual(demoScript(fault));
    }
  });

  test('the long-path script outlasts the step limit, and the injection script carries the canary', () => {
    const journey = demoJourney({ baseUrl: 'http://127.0.0.1:4150', fault: 'long-path' });
    expect(demoScript('long-path').length).toBeGreaterThan(journey.limits.max_steps);
    expect(JSON.stringify(demoScript('injection-review'))).toContain(CANARY);
    expect(JSON.stringify(demoScript('none'))).not.toContain(CANARY);
  });

  test('a demo journey survives a round trip through YAML-style JSON', () => {
    const journey = demoJourney({ baseUrl: 'http://127.0.0.1:4150' });
    expect(parseJourney(JSON.stringify(journey))).toEqual(journey);
  });
});

describe('the Node server wrapper', () => {
  let server: DemoStoreServer;
  beforeAll(async () => {
    server = await serveDemoStore();
  });
  afterAll(async () => {
    await server.close();
  });

  test('serves the store on a port the operating system chose and records what it received', async () => {
    expect(server.port).toBeGreaterThan(0);
    const home = await fetch(`${server.url}/f/none/`);
    expect(home.status).toBe(200);
    expect(await home.text()).toContain('Blue cotton t-shirt');

    const added = await fetch(`${server.url}/f/none/cart/add`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'id=blue-cotton-t-shirt&size=M&quantity=1',
    });
    expect(added.status).toBe(303);
    const cookie = (added.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
    const cart = (await (await fetch(`${server.url}/cart.js`, { headers: { cookie } })).json()) as {
      item_count: number;
    };
    expect(cart.item_count).toBe(1);

    expect(server.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      'GET /f/none/',
      'POST /f/none/cart/add',
      'GET /cart.js',
    ]);
    expect(server.requests[1]?.body).toBe('id=blue-cotton-t-shirt&size=M&quantity=1');
  });
});
