import {
  createDemoStore,
  type DemoStoreOptions,
  PLANTED_DIFFERENCES,
  PRODUCTS,
} from '@agentrypoint/demo-store';
import { USER_AGENT } from '@agentrypoint/spec';
import { describe, expect, it } from 'vitest';
import type { Answer, Ask, AskInit } from './ask.ts';
import { checkProtocols, type ProtocolReport, type Row, type RowId } from './check.ts';
import { money } from './facts.ts';

const ORIGIN = 'https://demo.example';
const AGENT_PROFILE = 'https://agent.example/profiles/shopping.json';

interface Call {
  method: string;
  address: string;
  agent: string;
  body: string | undefined;
}

/** Requests answered by the demo store itself, with no connection made. */
function demoAsk(options: DemoStoreOptions = {}): { ask: Ask; calls: Call[]; sent: () => number } {
  const store = createDemoStore(options);
  const calls: Call[] = [];
  const ask: Ask = async (address, init = {}) => {
    calls.push({ method: init.method ?? 'GET', address, agent: USER_AGENT, body: init.body });
    if (new URL(address).origin !== ORIGIN) throw new Error('not the demo store');
    const response = await store.fetch(
      new Request(address, {
        method: init.method ?? 'GET',
        headers: {
          ...init.headers,
          accept: init.accept ?? '*/*',
          'user-agent': USER_AGENT,
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: init.body }),
      }),
    );
    return { status: response.status, headers: response.headers, body: await response.text(), cut: false };
  };
  return { ask, calls, sent: () => calls.length };
}

type Reply = { status?: number; headers?: Record<string, string>; body?: string };
/** Requests answered from a list: `GET /path` or `POST https://host/path`. Anything else is a 404. */
function fakeAsk(
  routes: Record<string, Reply | ((init: AskInit) => Reply)>,
  origin = 'https://shop.example',
) {
  const calls: Call[] = [];
  const ask: Ask = async (address, init = {}) => {
    const url = new URL(address);
    const method = init.method ?? 'GET';
    calls.push({ method, address, agent: USER_AGENT, body: init.body });
    const route =
      routes[`${method} ${address}`] ??
      (url.origin === origin ? routes[`${method} ${url.pathname}${url.search}`] : undefined);
    const reply = typeof route === 'function' ? route(init) : (route ?? { status: 404, body: 'Not found' });
    const answer: Answer = {
      status: reply.status ?? 200,
      headers: new Headers(reply.headers),
      body: reply.body ?? '',
      cut: false,
    };
    return answer;
  };
  return { ask, calls, sent: () => calls.length };
}

const rowOf = (report: ProtocolReport, id: RowId): Row => {
  const found = report.rows.find((entry) => entry.id === id);
  if (!found) throw new Error(`no row ${id}`);
  return found;
};
const statuses = (report: ProtocolReport): Record<string, string> =>
  Object.fromEntries(report.rows.map((entry) => [entry.id, entry.status]));

const shirt = PRODUCTS.find((product) => product.handle === 'blue-cotton-t-shirt');
if (!shirt) throw new Error('the demo store has no blue cotton t-shirt');
const productOf = (shop: string): string => `${ORIGIN}/f/${shop}/products/${shirt.handle}`;

describe('checkProtocols on the demo store', () => {
  it('reads every interface of a store whose interfaces agree, and finds nothing wrong', async () => {
    const { ask, calls, sent } = demoAsk();
    const report = await checkProtocols({
      site: `${ORIGIN}/`,
      product: productOf('none'),
      agentProfile: AGENT_PROFILE,
      ask,
      sent,
    });
    expect(statuses(report)).toEqual({
      home: 'ok',
      robots: 'ok',
      product_page: 'ok',
      platform_data: 'ok',
      ucp_profile: 'ok',
      ucp_catalogue: 'ok',
      agreement: 'ok',
      acp: 'unknown',
      llms_txt: 'absent',
    });
    expect(report.differences).toEqual([]);
    expect(report.reached).toBe(true);
    expect(report.site).toBe(`${ORIGIN}/`);
    expect(report.product).toBe(productOf('none'));
    const sizes = shirt.sizes.length;
    expect(rowOf(report, 'product_page').summary).toBe(
      `"${shirt.title}": ${sizes} offers, each with a price, a currency and whether it is in stock.`,
    );
    expect(rowOf(report, 'platform_data').summary).toBe(
      `Shopify's product data gives ${sizes} offers and WooCommerce's Store API gives ${sizes} offers.`,
    );
    expect(rowOf(report, 'ucp_profile').summary).toBe(
      'Version 2026-08-25; over mcp; offers catalogue search and catalogue lookup; no payment handler.',
    );
    expect(rowOf(report, 'ucp_catalogue').summary).toBe(`Gives the product with ${sizes} variants.`);
    expect(rowOf(report, 'agreement').summary).toBe(
      `${sizes} offers read the same in the structured data on the page, Shopify's product data, WooCommerce's product data and the UCP catalogue.`,
    );
    expect(rowOf(report, 'robots').summary).toBe('No robots.txt (404). Nothing is asked of any agent.');
    expect(rowOf(report, 'acp').summary).toBe('Cannot be told from outside.');

    // Every request went to the store, and the one message sent was the catalogue call.
    expect(report.requests).toBe(calls.length);
    expect(calls.every((call) => new URL(call.address).origin === ORIGIN)).toBe(true);
    const posts = calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0]?.address).toBe(`${ORIGIN}/api/ucp/mcp`);
    expect(JSON.parse(posts[0]?.body ?? '')).toEqual({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'search_catalog',
        arguments: { meta: { 'ucp-agent': { profile: AGENT_PROFILE } }, catalog: { query: shirt.title } },
      },
    });
  });

  it('finds everything that is planted in the shop whose interfaces disagree, and nothing else', async () => {
    const { ask, sent } = demoAsk({ interfaceFault: 'interface-mismatch' });
    const report = await checkProtocols({
      site: `${ORIGIN}/`,
      product: productOf('interface-mismatch'),
      agentProfile: AGENT_PROFILE,
      ask,
      sent,
    });
    expect(rowOf(report, 'agreement').status).toBe('problem');
    // What the store says is planted, one entry for each size it is wrong about.
    const planted = PLANTED_DIFFERENCES.flatMap((entry) =>
      entry.sizes.map((size) => ({
        code: entry.code,
        size,
        alone: entry.interface === 'ucp' ? 'ucp' : 'page',
        says:
          entry.code === 'price_differs'
            ? money(entry.says, 'GBP')
            : entry.says
              ? 'in stock'
              : 'out of stock',
        right:
          entry.code === 'price_differs'
            ? money(entry.right, 'GBP')
            : entry.right
              ? 'in stock'
              : 'out of stock',
      })),
    );
    expect(planted.length).toBeGreaterThan(0);
    const found = report.differences.map((difference) => {
      const alone = difference.says.find((entry) => entry.sources.length === 1);
      const others = difference.says.find((entry) => entry !== alone);
      return {
        code: difference.code,
        size: difference.offer.split(' - ').at(-1),
        alone: alone?.sources[0],
        says: alone?.value,
        right: others?.value,
      };
    });
    const byKey = (a: { code: string; size?: string }, b: { code: string; size?: string }): number =>
      `${a.code} ${a.size}`.localeCompare(`${b.code} ${b.size}`);
    expect(found.sort(byKey)).toEqual(planted.sort(byKey));
    // The others agree with each other in each case.
    for (const difference of report.differences) {
      expect(difference.says).toHaveLength(2);
      expect(difference.says.flatMap((entry) => entry.sources).sort()).toEqual(
        ['page', 'shopify', 'ucp', 'woocommerce'].sort(),
      );
    }
    expect(rowOf(report, 'agreement').summary).toBe(
      `${planted.length} differences in ${shirt.sizes.length} offers across the structured data on the page, Shopify's product data, WooCommerce's product data and the UCP catalogue.`,
    );
    expect(rowOf(report, 'agreement').details).toContain(
      "Price of Blue cotton t-shirt - M (BCT-M): 18.00 GBP in the structured data on the page, Shopify's product data and WooCommerce's product data; 15.00 GBP in the UCP catalogue.",
    );
  });

  it('does not call the catalogue without the caller’s own profile, and still compares what it has', async () => {
    const { ask, calls, sent } = demoAsk({ interfaceFault: 'interface-mismatch' });
    const report = await checkProtocols({
      site: `${ORIGIN}/`,
      product: productOf('interface-mismatch'),
      ask,
      sent,
    });
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
    expect(rowOf(report, 'ucp_catalogue')).toMatchObject({
      status: 'skipped',
      summary: 'Offered (catalogue search and catalogue lookup), and not called.',
    });
    expect(rowOf(report, 'ucp_catalogue').details[0]).toContain('--agent-profile');
    expect(report.differences.map((difference) => difference.code)).toEqual(['availability_differs']);
    expect(report.differences[0]?.says).toEqual([
      { value: 'out of stock', sources: ['page'] },
      { value: 'in stock', sources: ['shopify', 'woocommerce'] },
    ]);
  });

  it('reads the site alone when no product page is given', async () => {
    const { ask, calls, sent } = demoAsk();
    const report = await checkProtocols({ site: `${ORIGIN}/`, ask, sent });
    expect(statuses(report)).toMatchObject({
      home: 'ok',
      product_page: 'skipped',
      platform_data: 'skipped',
      ucp_profile: 'ok',
      ucp_catalogue: 'skipped',
      agreement: 'skipped',
    });
    expect(report.product).toBeNull();
    expect(calls.map((call) => new URL(call.address).pathname).sort()).toEqual(
      ['/', '/.well-known/acp.json', '/.well-known/ucp', '/llms.txt', '/robots.txt'].sort(),
    );
  });

  it('says of a store on neither platform that neither has the product', async () => {
    const { ask, sent } = demoAsk({ cartData: [] });
    const report = await checkProtocols({ site: `${ORIGIN}/`, product: productOf('none'), ask, sent });
    expect(rowOf(report, 'platform_data')).toMatchObject({
      status: 'absent',
      summary: "Neither Shopify's product data nor WooCommerce's Store API has this product.",
    });
  });
});

const robots = (text: string) => ({
  'GET /': { body: '<html>home</html>' },
  'GET /robots.txt': { body: text },
});

describe('checkProtocols: robots.txt', () => {
  it('is a problem when agents that act for people are asked to stay out', async () => {
    const { ask } = fakeAsk(robots('User-agent: *\nDisallow: /\n'));
    const row = rowOf(await checkProtocols({ site: 'https://shop.example/', ask }), 'robots');
    expect(row.status).toBe('problem');
    expect(row.summary).toBe('Asks 7 of the 7 named agents that shop or search for people to stay out.');
    expect(row.details[0]).toBe(
      'Asked to stay out at / by "Disallow: /", in the group for every agent: ChatGPT-User (OpenAI, acts for a person), Claude-User (Anthropic, acts for a person), Perplexity-User (Perplexity, acts for a person), Google-Agent (Google, acts for a person), OAI-SearchBot (OpenAI, search), Claude-SearchBot (Anthropic, search), PerplexityBot (Perplexity, search), GPTBot (OpenAI, training), ClaudeBot (Anthropic, training), AgentryPointBot (AgentryPoint, the name of this tool).',
    );
    expect(row.details.at(-1)).toBe(
      'This is what the file asks. Whether an agent does as it is asked is for its maker to say.',
    );
  });

  it('is not a problem when only training crawlers are asked to stay out', async () => {
    const { ask } = fakeAsk(
      robots('User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n'),
    );
    const row = rowOf(await checkProtocols({ site: 'https://shop.example/', ask }), 'robots');
    expect(row).toMatchObject({
      status: 'ok',
      summary: 'Asks no named agent that shops or searches for people to stay out.',
    });
    expect(row.details.slice(0, 2)).toEqual([
      'Asked to stay out at / by "Disallow: /", in a group that names it: GPTBot (OpenAI, training), ClaudeBot (Anthropic, training).',
      'Not asked to stay out: ChatGPT-User, Claude-User, Perplexity-User, Google-Agent, OAI-SearchBot, Claude-SearchBot, PerplexityBot, AgentryPointBot.',
    ]);
  });

  it('looks at the product page’s address as well as the site’s', async () => {
    const { ask } = fakeAsk({
      ...robots('User-agent: Claude-User\nDisallow: /products/\n'),
      'GET /products/mug': { body: '<html></html>' },
    });
    const report = await checkProtocols({
      site: 'https://shop.example/',
      product: 'https://shop.example/products/mug',
      ask,
    });
    expect(rowOf(report, 'robots')).toMatchObject({
      status: 'problem',
      summary: 'Asks 1 of the 7 named agents that shop or search for people to stay out.',
    });
    expect(rowOf(report, 'robots').details[0]).toBe(
      'Asked to stay out at /products/mug by "Disallow: /products/", in a group that names it: Claude-User (Anthropic, acts for a person).',
    );
  });

  it('says an address as far as its path: what follows a ? is in no row’s words', async () => {
    // A copy of a store kept for testing is often opened with a key in its address, and a store can
    // add one of its own when it redirects. Either is matched against robots.txt, as a crawler
    // would, and neither is written down.
    const { ask } = fakeAsk({
      'GET /': { status: 302, headers: { location: '/?session=ADDED-BY-THE-STORE' } },
      'GET /?session=ADDED-BY-THE-STORE': { body: 'home' },
      'GET /robots.txt': { body: 'User-agent: Claude-User\nDisallow: /products/*?key=\n' },
      'GET /products/mug?key=GIVEN-BY-THE-CALLER': { body: '<html></html>' },
    });
    const report = await checkProtocols({
      site: 'https://shop.example/',
      product: 'https://shop.example/products/mug?key=GIVEN-BY-THE-CALLER',
      ask,
    });
    // The rule is matched against the whole of what was asked for, the key included.
    expect(rowOf(report, 'robots').details[0]).toBe(
      'Asked to stay out at /products/mug by "Disallow: /products/*?key=", in a group that names it: Claude-User (Anthropic, acts for a person).',
    );
    const words = report.rows.flatMap((entry) => [entry.summary, ...entry.details]).join('\n');
    expect(words).not.toContain('GIVEN-BY-THE-CALLER');
    expect(words).not.toContain('ADDED-BY-THE-STORE');
    // The result itself still says which page was read, for a program that needs to know.
    expect(report.product).toBe('https://shop.example/products/mug?key=GIVEN-BY-THE-CALLER');
  });

  it('says that a file it could not reach is not known, and what a crawler makes of that', async () => {
    const { ask } = fakeAsk({ 'GET /': { body: 'home' }, 'GET /robots.txt': { status: 503 } });
    const row = rowOf(await checkProtocols({ site: 'https://shop.example/', ask }), 'robots');
    expect(row).toMatchObject({ status: 'unknown', summary: 'Could not be read: it answered 503.' });
    expect(row.details[0]).toContain('a request to stay out of everything');
  });

  it('takes a page served in place of the file for no file', async () => {
    const { ask } = fakeAsk(robots('<!doctype html><html><body>Not found</body></html>'));
    expect(rowOf(await checkProtocols({ site: 'https://shop.example/', ask }), 'robots')).toMatchObject({
      status: 'ok',
      summary: 'The address answers with a page, not a robots.txt file. Nothing is asked of any agent.',
    });
  });
});

describe('checkProtocols: the home page', () => {
  it('is a problem when a request that says it is a bot is refused', async () => {
    const { ask } = fakeAsk({ 'GET /': { status: 403, body: 'Forbidden' } });
    expect(rowOf(await checkProtocols({ site: 'https://shop.example/', ask }), 'home')).toMatchObject({
      status: 'problem',
      summary: 'Refused a request that says it is a bot (403).',
    });
  });

  it('follows a redirect that stays on the site, and reads the site where it leads', async () => {
    const { ask, calls } = fakeAsk({
      'GET /': { status: 301, headers: { location: 'https://www.shop.example/' } },
      'GET https://www.shop.example/': { body: 'home' },
      'GET https://www.shop.example/robots.txt': { body: 'User-agent: *\nDisallow: /\n' },
    });
    const report = await checkProtocols({ site: 'https://shop.example/', ask });
    expect(report.site).toBe('https://www.shop.example/');
    expect(rowOf(report, 'home').summary).toBe(
      'Answered 200 after a redirect to www.shop.example to a request that says it is a bot.',
    );
    expect(rowOf(report, 'robots').status).toBe('problem');
    expect(calls.map((call) => call.address)).toContain('https://www.shop.example/.well-known/ucp');
  });

  it('asks for nothing more when the home page cannot be read, and says so in every other row', async () => {
    const calls: string[] = [];
    const ask: Ask = async (address) => {
      calls.push(address);
      throw new Error('no answer within 15 seconds');
    };
    const report = await checkProtocols({ site: 'https://shop.example/', product: '/products/mug', ask });
    expect(report.reached).toBe(false);
    expect(calls).toEqual(['https://shop.example/']);
    expect(rowOf(report, 'home')).toMatchObject({
      status: 'unknown',
      summary: 'Could not be read: no answer within 15 seconds.',
    });
    for (const row of report.rows.filter((entry) => entry.id !== 'home')) {
      expect(row, row.id).toMatchObject({
        status: 'skipped',
        summary: 'Not looked at, because the home page could not be read.',
      });
    }
    expect(report.rows).toHaveLength(9);
  });

  it('does not follow a redirect to another site', async () => {
    const { ask, calls } = fakeAsk({
      'GET /': { status: 302, headers: { location: 'https://elsewhere.example/' } },
    });
    const report = await checkProtocols({ site: 'https://shop.example/', ask });
    expect(rowOf(report, 'home')).toMatchObject({
      status: 'unknown',
      summary: 'Redirects to elsewhere.example, another site. Give that address to check it.',
    });
    expect(calls.some((call) => call.address.includes('elsewhere.example'))).toBe(false);
    expect(report.reached).toBe(false);
    expect(calls).toHaveLength(1);
    expect(rowOf(report, 'robots').status).toBe('skipped');
  });
});

const profile = (over: Record<string, unknown> = {}) => ({
  ucp: {
    version: '2026-08-25',
    services: {
      'dev.ucp.shopping': [
        { version: '2026-08-25', transport: 'mcp', endpoint: 'https://shop.example/api/ucp/mcp' },
      ],
    },
    capabilities: {
      'dev.ucp.shopping.catalog.search': [{ version: '2026-08-25' }],
      'dev.ucp.shopping.checkout': [{}],
    },
    payment_handlers: { 'com.example.pay': [{}] },
    ...over,
  },
});
const served = (
  value: unknown,
  headers: Record<string, string> = { 'cache-control': 'public, max-age=300', etag: '"1"' },
) => ({
  'GET /': { body: 'home' },
  'GET /.well-known/ucp': { body: typeof value === 'string' ? value : JSON.stringify(value), headers },
});
const ucpRow = async (routes: Parameters<typeof fakeAsk>[0]): Promise<Row> =>
  rowOf(await checkProtocols({ site: 'https://shop.example/', ask: fakeAsk(routes).ask }), 'ucp_profile');

describe('checkProtocols: the UCP profile', () => {
  it('says what a profile offers', async () => {
    expect(await ucpRow(served(profile()))).toEqual({
      id: 'ucp_profile',
      title: 'UCP profile',
      status: 'ok',
      summary: 'Version 2026-08-25; over mcp; offers catalogue search and checkout; 1 payment handler.',
      details: [],
    });
  });

  it('holds the profile to the protocol’s rules for serving one', async () => {
    const redirect = await ucpRow({
      'GET /': { body: 'home' },
      'GET /.well-known/ucp': { status: 301, headers: { location: '/ucp.json' } },
    });
    expect(redirect).toMatchObject({ status: 'problem' });
    expect(redirect.summary).toContain('answers 301, a redirect. The protocol forbids one');

    for (const cache of [
      'private, max-age=300',
      'public, max-age=30',
      'public, no-cache, max-age=300',
      'max-age=300',
    ]) {
      const row = await ucpRow(served(profile(), { 'cache-control': cache, etag: '"1"' }));
      expect(row.status, cache).toBe('problem');
      expect(row.details).toEqual([
        `The profile is served with Cache-Control "${cache}". The protocol asks for "public" and a max-age of at least 60 seconds.`,
      ]);
    }
    const none = await ucpRow(served(profile(), {}));
    expect(none.status).toBe('problem');
    expect(none.details).toEqual([
      'The profile is served with no Cache-Control. The protocol asks for "public" and a max-age of at least 60 seconds.',
      'It has no ETag or Last-Modified, so a platform cannot ask whether its copy is still current.',
    ]);
    // A profile without a way to ask whether it changed is noted, and is not a problem.
    const noValidator = await ucpRow(served(profile(), { 'cache-control': 'public, max-age=60' }));
    expect(noValidator.status).toBe('ok');
    expect(noValidator.details).toHaveLength(1);
  });

  it('says what a profile is missing', async () => {
    const row = await ucpRow(served({ ucp: { version: 'latest', capabilities: {} } }));
    expect(row.status).toBe('problem');
    expect(row.details).toEqual([
      '"ucp.version" is missing or is not a date such as 2026-08-25.',
      '"ucp.services" is missing. It must be there even when it is empty.',
      '"ucp.payment_handlers" is missing. It must be there even when it is empty.',
    ]);
    expect(await ucpRow(served({ hello: 1 }))).toMatchObject({
      status: 'problem',
      summary: 'The file has no "ucp" member, which a profile must have.',
    });
    expect(await ucpRow(served('{not json'))).toMatchObject({
      status: 'problem',
      summary: '/.well-known/ucp is served but cannot be read. It is not JSON.',
    });
    const plain = profile({
      services: {
        'dev.ucp.shopping': [
          { transport: 'mcp', endpoint: 'http://shop.example/api/ucp/mcp' },
          { transport: 'rest' },
        ],
      },
    });
    expect((await ucpRow(served(plain))).details).toEqual([
      'The endpoint of the mcp transport is not an https address.',
      'The rest transport names no endpoint.',
    ]);
  });

  it('takes a page served in place of the profile, and a 404, for no profile', async () => {
    expect(await ucpRow(served('<!doctype html><html>Not found</html>'))).toMatchObject({
      status: 'absent',
      summary: '/.well-known/ucp answers with a page, not a profile.',
    });
    const report = await checkProtocols({
      site: 'https://shop.example/',
      ask: fakeAsk({ 'GET /': { body: 'home' } }).ask,
    });
    expect(rowOf(report, 'ucp_profile')).toMatchObject({
      status: 'absent',
      summary: 'No profile at /.well-known/ucp (404).',
    });
    expect(rowOf(report, 'ucp_catalogue')).toMatchObject({ status: 'absent' });
    expect(
      await ucpRow({ 'GET /': { body: 'home' }, 'GET /.well-known/ucp': { status: 403 } }),
    ).toMatchObject({
      status: 'unknown',
      summary: '/.well-known/ucp could not be read: /.well-known/ucp answered 403.',
    });
  });

  it('gives the store’s own words when its catalogue refuses the call, and never as its own', async () => {
    const { ask } = fakeAsk({
      ...served(profile()),
      'GET /products/mug': { body: '<html></html>' },
      'POST https://shop.example/api/ucp/mcp': {
        status: 400,
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          error: { code: -32001, message: 'UCP discovery failed' },
        }),
      },
    });
    const report = await checkProtocols({
      site: 'https://shop.example/',
      product: 'https://shop.example/products/mug',
      agentProfile: AGENT_PROFILE,
      ask,
    });
    expect(rowOf(report, 'ucp_catalogue')).toMatchObject({
      status: 'unknown',
      summary: 'The catalogue refused the call (400): UCP discovery failed',
    });
  });

  it('reads a catalogue answer that comes as a stream of events, and says when the product is not in it', async () => {
    const result = {
      jsonrpc: '2.0',
      id: 1,
      result: { structuredContent: { products: [{ handle: 'other', variants: [] }] } },
    };
    const { ask } = fakeAsk({
      ...served(profile()),
      'GET /products/mug': { body: '<html></html>' },
      'POST https://shop.example/api/ucp/mcp': {
        headers: { 'content-type': 'text/event-stream' },
        body: `event: message\ndata: ${JSON.stringify(result)}\n\n`,
      },
    });
    const report = await checkProtocols({
      site: 'https://shop.example/',
      product: 'https://shop.example/products/mug',
      agentProfile: AGENT_PROFILE,
      ask,
    });
    expect(rowOf(report, 'ucp_catalogue')).toMatchObject({
      status: 'unknown',
      summary: 'Answered with 1 product, none of them the product of the page.',
    });
  });

  it('does not call a catalogue whose endpoint is on another site', async () => {
    const elsewhere = profile({
      services: {
        'dev.ucp.shopping': [{ transport: 'mcp', endpoint: 'https://catalogue.elsewhere.example/mcp' }],
      },
    });
    const { ask, calls } = fakeAsk({ ...served(elsewhere), 'GET /products/mug': { body: '<html></html>' } });
    const report = await checkProtocols({
      site: 'https://shop.example/',
      product: 'https://shop.example/products/mug',
      agentProfile: AGENT_PROFILE,
      ask,
    });
    expect(rowOf(report, 'ucp_catalogue')).toMatchObject({
      status: 'skipped',
      summary:
        'Offered (catalogue search), and not called: its endpoint is on catalogue.elsewhere.example, another site.',
    });
    expect(calls.some((call) => call.address.includes('elsewhere.example'))).toBe(false);
    // The same site under another name is still the site.
    const same = profile({
      services: { 'dev.ucp.shopping': [{ transport: 'mcp', endpoint: 'https://api.shop.example/mcp' }] },
    });
    const other = fakeAsk({ ...served(same), 'GET /products/mug': { body: '<html></html>' } });
    await checkProtocols({
      site: 'https://shop.example/',
      product: 'https://shop.example/products/mug',
      agentProfile: AGENT_PROFILE,
      ask: other.ask,
    });
    expect(other.calls.filter((call) => call.method === 'POST').map((call) => call.address)).toEqual([
      'https://api.shop.example/mcp',
    ]);
  });

  it('checks the endpoint it would call: another service on the site does not let one elsewhere through', async () => {
    const two = profile({
      services: {
        'com.example.other': [{ transport: 'mcp', endpoint: 'https://shop.example/other/mcp' }],
        'dev.ucp.shopping': [{ transport: 'mcp', endpoint: 'https://elsewhere.example/mcp' }],
      },
    });
    const { ask, calls } = fakeAsk({ ...served(two), 'GET /products/mug': { body: '<html></html>' } });
    const report = await checkProtocols({
      site: 'https://shop.example/',
      product: 'https://shop.example/products/mug',
      agentProfile: AGENT_PROFILE,
      ask,
    });
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
    expect(rowOf(report, 'ucp_catalogue')).toMatchObject({
      status: 'skipped',
      summary:
        'Offered (catalogue search), and not called: its endpoint is on elsewhere.example, another site.',
    });
  });

  it('names only so many of what a profile lists, and says how many more there are', async () => {
    const many = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [`com.example.thing${index}`, [{}]]),
    );
    const transports = Array.from({ length: 20 }, (_, index) => ({
      transport: `t${index}`,
      endpoint: 'https://shop.example/x',
    }));
    const row = await ucpRow(
      served(profile({ capabilities: many, services: { 'dev.ucp.shopping': transports } })),
    );
    expect(row.summary).toBe(
      'Version 2026-08-25; over t0, t1, t2, t3, t4, t5 and 14 more; offers com example thing0, com example thing1, com example thing2, com example thing3, com example thing4, com example thing5, com example thing6, com example thing7 and 92 more; 1 payment handler.',
    );
  });

  it('refuses a product page that is not on the site', async () => {
    const { ask, calls } = fakeAsk({ 'GET /': { body: 'home' } });
    await expect(
      checkProtocols({
        site: 'https://shop.example/',
        product: 'https://elsewhere.example/products/mug',
        ask,
      }),
    ).rejects.toThrow('The product page is not on the site.');
    expect(calls).toEqual([]);
  });

  it('does not call a catalogue that is offered over another transport only', async () => {
    const rest = profile({
      services: { 'dev.ucp.shopping': [{ transport: 'rest', endpoint: 'https://shop.example/ucp/v1' }] },
    });
    const { ask, calls } = fakeAsk({ ...served(rest), 'GET /products/mug': { body: '<html></html>' } });
    const report = await checkProtocols({
      site: 'https://shop.example/',
      product: 'https://shop.example/products/mug',
      agentProfile: AGENT_PROFILE,
      ask,
    });
    expect(rowOf(report, 'ucp_catalogue')).toMatchObject({
      status: 'unknown',
      summary: 'The catalogue is offered over rest. This check calls one over mcp only.',
    });
    expect(calls.filter((call) => call.method === 'POST')).toEqual([]);
  });
});

describe('checkProtocols: other files', () => {
  it('says what an ACP discovery file holds when one is served', async () => {
    const { ask } = fakeAsk({
      'GET /': { body: 'home' },
      'GET /.well-known/acp.json': {
        body: JSON.stringify({
          protocol: { name: 'acp', version: '2026-04-17', supported_versions: ['2026-04-17'] },
          api_base_url: 'https://shop.example/acp',
          transports: ['rest', 'mcp'],
          capabilities: { services: ['checkout', 'orders'] },
        }),
      },
    });
    expect(rowOf(await checkProtocols({ site: 'https://shop.example/', ask }), 'acp')).toMatchObject({
      status: 'ok',
      summary:
        'Serves a discovery file: version 2026-04-17; transports: rest, mcp; services: checkout, orders.',
    });
  });

  it('counts the lines and links of an llms.txt, and takes a page in its place for none', async () => {
    const text =
      '# Shop\n\n> A shop.\n\n- [Products](https://shop.example/products)\n- [Returns](/returns)\n';
    const { ask } = fakeAsk({ 'GET /': { body: 'home' }, 'GET /llms.txt': { body: text } });
    expect(rowOf(await checkProtocols({ site: 'https://shop.example/', ask }), 'llms_txt')).toMatchObject({
      status: 'ok',
      summary: 'Served: 6 lines, 2 links.',
    });
    const page = fakeAsk({ 'GET /': { body: 'home' }, 'GET /llms.txt': { body: '<html>Not found</html>' } });
    expect(
      rowOf(await checkProtocols({ site: 'https://shop.example/', ask: page.ask }), 'llms_txt'),
    ).toMatchObject({
      status: 'absent',
    });
  });

  it('reads a long llms.txt in a time that grows with its length, not with its square', async () => {
    const { ask } = fakeAsk({
      'GET /': { body: 'home' },
      'GET /llms.txt': { body: `# Shop ${'](x'.repeat(300_000)}` },
    });
    const started = Date.now();
    const row = rowOf(await checkProtocols({ site: 'https://shop.example/', ask }), 'llms_txt');
    expect(Date.now() - started).toBeLessThan(2000);
    expect(row).toMatchObject({ status: 'ok', summary: 'Served: 1 line, 0 links.' });
  });

  it('lists only so many differences in a row, and keeps them all in the report', async () => {
    const offers = (price: string) =>
      Array.from({ length: 60 }, (_, index) => ({
        '@type': 'Offer',
        sku: `MUG-${index}`,
        price,
        priceCurrency: 'GBP',
        availability: 'https://schema.org/InStock',
      }));
    const variants = Array.from({ length: 60 }, (_, index) => ({
      title: `Colour ${index}`,
      sku: `MUG-${index}`,
      price: 800,
      available: true,
    }));
    const data = { '@type': 'Product', name: 'Mug', offers: offers('7.50') };
    const { ask } = fakeAsk({
      'GET /': { body: 'home' },
      'GET /products/mug': { body: `<script type="application/ld+json">${JSON.stringify(data)}</script>` },
      'GET /products/mug.js': { body: JSON.stringify({ handle: 'mug', title: 'Mug', variants }) },
    });
    const report = await checkProtocols({ site: 'https://shop.example/', product: '/products/mug', ask });
    expect(report.differences).toHaveLength(60);
    const { details, summary } = rowOf(report, 'agreement');
    expect(summary).toBe(
      "60 differences in 60 offers across the structured data on the page and Shopify's product data.",
    );
    expect(details).toHaveLength(22);
    expect(details[0]).toBe(
      "Price of Colour 0 (MUG-0): 7.50 GBP in the structured data on the page; 8.00 GBP in Shopify's product data.",
    );
    expect(details[20]).toBe('And 40 more differences, which --json lists.');
  });

  it('reads a product page with something missing as a problem, and one with no product as not offered', async () => {
    const data = { '@type': 'Product', name: 'Mug', offers: { '@type': 'Offer', price: '7.50' } };
    const { ask } = fakeAsk({
      'GET /': { body: 'home' },
      'GET /products/mug': { body: `<script type="application/ld+json">${JSON.stringify(data)}</script>` },
      'GET /products/plain': { body: '<html><h1>Mug</h1></html>' },
    });
    const missing = await checkProtocols({
      site: 'https://shop.example/',
      product: 'https://shop.example/products/mug',
      ask,
    });
    expect(rowOf(missing, 'product_page')).toEqual({
      id: 'product_page',
      title: 'Product data on the page',
      status: 'problem',
      summary: '"Mug": 1 offer.',
      details: ['1 of 1 offers has no currency.', '1 of 1 offers does not say whether it is in stock.'],
    });
    const none = await checkProtocols({
      site: 'https://shop.example/',
      product: 'https://shop.example/products/plain',
      ask,
    });
    expect(rowOf(none, 'product_page')).toMatchObject({
      status: 'absent',
      summary: 'The page has no structured data.',
    });
  });
});
