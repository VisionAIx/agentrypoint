import { describe, expect, test } from 'vitest';
import { structuredData as dataBlock } from './html.ts';
import {
  createDemoStore,
  type DemoStoreOptions,
  FAULT_IDS,
  INTERFACE_FAULTS,
  isFaultId,
  isInterfaceFaultId,
  PLANTED_DIFFERENCES,
  PRODUCTS,
} from './index.ts';

const ORIGIN = 'https://demo.test';
const TEE = 'blue-cotton-t-shirt';
const PROFILE = 'https://agent.example/.well-known/ucp-agent.json';

function send(path: string, init: RequestInit = {}, options?: DemoStoreOptions): Promise<Response> {
  return createDemoStore(options).fetch(new Request(`${ORIGIN}${path}`, init));
}

async function read<T>(path: string, options?: DemoStoreOptions): Promise<T> {
  const response = await send(path, {}, options);
  expect(response.status, path).toBe(200);
  expect(response.headers.get('content-type'), path).toContain('application/json');
  return (await response.json()) as T;
}

interface Offer {
  name: string;
  price: string;
  priceCurrency: string;
  availability: string;
  url: string;
}

/** The structured data on a page, as a reader finds it: every JSON-LD block, parsed. */
async function structuredData(path: string): Promise<{ '@type': string; name: string; offers: Offer[] }[]> {
  const html = await (await send(path)).text();
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((match) =>
    JSON.parse(match[1] ?? ''),
  );
}

interface UcpVariant {
  id: string;
  title: string;
  price: { amount: number; currency: string };
  availability: { available: boolean };
  options: { name: string; label: string }[];
  inputs?: { id: string; match: string }[];
}
interface UcpProduct {
  id: string;
  title: string;
  url: string;
  price_range: { min: { amount: number }; max: { amount: number } };
  options: { name: string; values: { label: string; available?: boolean; exists?: boolean }[] }[];
  variants: UcpVariant[];
  selected?: { name: string; label: string }[];
}
interface Answer {
  jsonrpc: string;
  id: unknown;
  result?: {
    content: { type: string; text: string }[];
    structuredContent: {
      ucp: { version: string; status?: string; capabilities: Record<string, unknown> };
      products?: UcpProduct[];
      product?: UcpProduct;
      messages?: { type: string; code: string; content: string; severity?: string }[];
    };
  };
  error?: { code: number; message: string; data?: { code: string; content: string } };
}

async function rpc(path: string, body: unknown, options?: DemoStoreOptions) {
  const response = await send(
    path,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
    options,
  );
  return { status: response.status, answer: (await response.json()) as Answer };
}

const call = (name: string, catalog: unknown, meta: unknown = { 'ucp-agent': { profile: PROFILE } }) => ({
  jsonrpc: '2.0',
  id: 7,
  method: 'tools/call',
  params: { name, arguments: { meta, catalog } },
});

async function ask(name: string, catalog: unknown, path = '/api/ucp/mcp', options?: DemoStoreOptions) {
  const { status, answer } = await rpc(path, call(name, catalog), options);
  expect(status).toBe(200);
  expect(answer).toMatchObject({ jsonrpc: '2.0', id: 7 });
  expect(answer.error).toBeUndefined();
  const said = answer.result?.structuredContent;
  if (!said) throw new Error('no structured content');
  // The same answer as text, for a caller that reads only that.
  expect(JSON.parse(answer.result?.content[0]?.text ?? '')).toEqual(said);
  return said;
}

describe('structured data on a product page', () => {
  test('names the product, with an offer for each size', async () => {
    const [product, ...more] = await structuredData(`/f/none/products/${TEE}`);
    expect(more).toEqual([]);
    expect(product).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: 'Blue cotton t-shirt',
      url: `${ORIGIN}/f/none/products/${TEE}`,
    });
    expect(product?.offers).toHaveLength(3);
    expect(product?.offers[1]).toEqual({
      '@type': 'Offer',
      name: 'Blue cotton t-shirt - M',
      sku: 'BCT-M',
      price: '18.00',
      priceCurrency: 'GBP',
      availability: 'https://schema.org/InStock',
      url: `${ORIGIN}/f/none/products/${TEE}?variant=1002`,
    });
  });

  test('is on product pages only, is data and not a script that runs, and needs no change to the policy', async () => {
    expect(await structuredData('/f/none/')).toEqual([]);
    expect(await structuredData('/f/none/cart')).toEqual([]);
    const response = await send(`/f/none/products/${TEE}`);
    expect(response.headers.get('content-security-policy')).not.toContain('script-src');
    const block = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(
      await response.text(),
    )?.[1];
    expect(block).not.toContain('<');
  });

  test('text in it can not end the block it is in', () => {
    const hostile = { name: '</script><script>alert(1)</script><!--' };
    const block = dataBlock(hostile);
    expect(block.match(/<\/?script/g)).toHaveLength(2);
    expect(JSON.parse(block.slice(block.indexOf('>') + 1, block.lastIndexOf('<')))).toEqual(hostile);
  });

  test('every shop has it on its own product pages, at its own address', async () => {
    for (const shop of [...FAULT_IDS, ...Object.keys(INTERFACE_FAULTS)]) {
      // Under `long-path` a product page is behind its notices.
      if (shop === 'long-path') continue;
      const [product] = await structuredData(`/f/${shop}/products/${TEE}`);
      expect(product, shop).toMatchObject({ url: `${ORIGIN}/f/${shop}/products/${TEE}` });
    }
  });
});

describe("the platforms' own product data", () => {
  test("Shopify's /products/<handle>.js, under a shop and at the root", async () => {
    for (const base of ['', '/f/none', '/f/login-wall']) {
      const product = await read<Record<string, unknown>>(`${base}/products/${TEE}.js`);
      expect(product, base).toMatchObject({
        id: 1000,
        title: 'Blue cotton t-shirt',
        handle: TEE,
        available: true,
        price: 1800,
        options: [{ name: 'Size', position: 1, values: ['S', 'M', 'L'] }],
        url: `${base || '/f/none'}/products/${TEE}`,
      });
      expect((product.variants as unknown[])[1]).toMatchObject({
        id: 1002,
        title: 'M',
        option1: 'M',
        options: ['M'],
        sku: 'BCT-M',
        name: 'Blue cotton t-shirt - M',
        available: true,
        price: 1800,
      });
    }
    expect((await send('/products/no-such-thing.js')).status).toBe(404);
    expect((await send('/f/none/products/no-such-thing.js')).status).toBe(404);
  });

  test("WooCommerce's Store API by slug, and by the number of a product or a variation", async () => {
    for (const base of ['', '/f/none', '/f/login-wall']) {
      const api = `${base}/wp-json/wc/store/v1/products`;
      const found = await read<Record<string, unknown>[]>(`${api}?slug=${TEE}`);
      expect(found, base).toHaveLength(1);
      expect(found[0]).toMatchObject({
        id: 1000,
        name: 'Blue cotton t-shirt',
        slug: TEE,
        type: 'variable',
        parent: 0,
        permalink: `${ORIGIN}${base || '/f/none'}/products/${TEE}`,
        prices: { price: '1800', currency_code: 'GBP', currency_minor_unit: 2 },
        is_in_stock: true,
        variations: [
          { id: 1001, attributes: [{ name: 'Size', value: 'S' }] },
          { id: 1002, attributes: [{ name: 'Size', value: 'M' }] },
          { id: 1003, attributes: [{ name: 'Size', value: 'L' }] },
        ],
      });
      // A variation's own price and stock are only here: the product lists its variations by number.
      expect(await read(`${api}/1002`)).toMatchObject({
        id: 1002,
        type: 'variation',
        parent: 1000,
        variation: 'Size: M',
        is_in_stock: true,
        prices: { price: '1800' },
      });
      expect(await read(`${api}/1000`)).toMatchObject({ id: 1000, type: 'variable' });
    }
    expect(await read('/wp-json/wc/store/v1/products?slug=no-such-thing')).toEqual([]);
    expect(await read<unknown[]>('/wp-json/wc/store/v1/products')).toHaveLength(PRODUCTS.length);
    for (const id of ['1009', '9999', 'x', '']) {
      expect((await send(`/wp-json/wc/store/v1/products/${id}`)).status, id).toBe(404);
    }
  });

  test('a store answers for the platforms it is on, and no other', async () => {
    const statuses = async (cartData: DemoStoreOptions['cartData']) =>
      Promise.all(
        ['', '/f/none'].flatMap((base) =>
          [`${base}/products/${TEE}.js`, `${base}/wp-json/wc/store/v1/products?slug=${TEE}`].map(
            async (path) => (await send(path, {}, { cartData })).status,
          ),
        ),
      );
    expect(await statuses(['shopify'])).toEqual([200, 404, 200, 404]);
    expect(await statuses(['woocommerce'])).toEqual([404, 200, 404, 200]);
    expect(await statuses([])).toEqual([404, 404, 404, 404]);
  });
});

describe('the UCP profile', () => {
  interface Profile {
    ucp: {
      version: string;
      services: Record<string, { transport: string; endpoint: string }[]>;
      capabilities: Record<string, { version: string }[]>;
      payment_handlers: Record<string, unknown>;
    };
  }

  test('says where the catalogue is: the root’s at the root, and each shop’s under its own address', async () => {
    for (const base of ['', '/f/none', '/f/interface-mismatch']) {
      const response = await send(`${base}/.well-known/ucp`);
      expect(response.headers.get('cache-control')).toBe('public, max-age=60');
      const { ucp } = (await response.json()) as Profile;
      expect(ucp.version).toBe('2026-08-25');
      expect(ucp.services['dev.ucp.shopping']).toEqual([
        {
          version: '2026-08-25',
          spec: 'https://ucp.dev/2026-08-25/specification/overview',
          transport: 'mcp',
          schema: 'https://ucp.dev/2026-08-25/services/shopping/mcp.openrpc.json',
          endpoint: `${ORIGIN}${base}/api/ucp/mcp`,
        },
      ]);
      // Reading the catalogue, and nothing that buys.
      expect(Object.keys(ucp.capabilities)).toEqual([
        'dev.ucp.shopping.catalog.search',
        'dev.ucp.shopping.catalog.lookup',
      ]);
      expect(ucp.payment_handlers).toEqual({});
    }
  });
});

describe('the UCP catalogue over MCP', () => {
  test('search_catalog finds products, with every size, its price in pence and its page', async () => {
    const said = await ask('search_catalog', { query: 'Blue cotton t-shirt' });
    expect(said.ucp).toEqual({
      version: '2026-08-25',
      capabilities: { 'dev.ucp.shopping.catalog.search': [{ version: '2026-08-25' }] },
    });
    expect(said.products).toHaveLength(1);
    expect(said.products?.[0]).toMatchObject({
      id: '1000',
      handle: TEE,
      title: 'Blue cotton t-shirt',
      description: { plain: expect.stringContaining('crew-neck') },
      url: `${ORIGIN}/f/none/products/${TEE}`,
      price_range: { min: { amount: 1800, currency: 'GBP' }, max: { amount: 1800, currency: 'GBP' } },
      options: [{ name: 'Size', values: [{ label: 'S' }, { label: 'M' }, { label: 'L' }] }],
    });
    expect(said.products?.[0]?.variants).toHaveLength(3);
    expect(said.products?.[0]?.variants[1]).toEqual({
      id: '1002',
      sku: 'BCT-M',
      title: 'M',
      description: { plain: 'Blue cotton t-shirt, size M' },
      price: { amount: 1800, currency: 'GBP' },
      availability: { available: true },
      options: [{ name: 'Size', label: 'M' }],
    });
    expect((await ask('search_catalog', { query: 'spaceship' })).products).toEqual([]);
    expect((await ask('search_catalog', {})).products).toHaveLength(PRODUCTS.length);
  });

  test('lookup_catalog gives a variant for its id, one that stands for the product for a product’s, and says what it has not', async () => {
    const said = await ask('lookup_catalog', { ids: ['1002', '1100', '1002', 'nothing', '1009'] });
    expect(Object.keys(said.ucp.capabilities)).toEqual(['dev.ucp.shopping.catalog.lookup']);
    expect(said.products?.map((product) => product.id)).toEqual(['1000', '1100']);
    // As the protocol has it: a variant is given only for an id that led to it, and says which.
    expect(said.products?.[0]?.variants).toHaveLength(1);
    expect(said.products?.[0]?.variants[0]).toMatchObject({
      id: '1002',
      inputs: [{ id: '1002', match: 'exact' }],
    });
    expect(said.products?.[1]?.variants).toHaveLength(1);
    expect(said.products?.[1]?.variants[0]).toMatchObject({
      id: '1101',
      inputs: [{ id: '1100', match: 'featured' }],
    });
    expect(said.messages).toEqual([
      { type: 'info', code: 'not_found', content: 'nothing' },
      { type: 'info', code: 'not_found', content: '1009' },
    ]);
  });

  test('a product asked for twice over is given once, with each variant that was asked for', async () => {
    const said = await ask('lookup_catalog', { ids: ['1000', '1001', '1003'] });
    expect(said.products).toHaveLength(1);
    expect(said.products?.[0]?.variants.map((variant) => [variant.id, variant.inputs])).toEqual([
      [
        '1001',
        [
          { id: '1000', match: 'featured' },
          { id: '1001', match: 'exact' },
        ],
      ],
      ['1003', [{ id: '1003', match: 'exact' }]],
    ]);
    expect(said.messages).toBeUndefined();
  });

  test('ids in the form Shopify’s catalogue uses are the same ids, each for its own kind', async () => {
    const ids = [
      'gid://shopify/ProductVariant/1002',
      'gid://shopify/Product/1100',
      'gid://shopify/Product/1002',
    ];
    const said = await ask('lookup_catalog', { ids });
    expect(said.products?.flatMap((product) => product.variants.map((variant) => variant.id))).toEqual([
      '1002',
      '1101',
    ]);
    expect(said.products?.[0]?.variants[0]?.inputs).toEqual([{ id: ids[0], match: 'exact' }]);
    expect(said.messages?.map((message) => message.content)).toEqual([ids[2]]);
  });

  test('get_product gives one product: all its sizes, or the one that is asked for', async () => {
    const whole = (await ask('get_product', { id: '1000' })).product;
    expect(whole?.variants.map((variant) => variant.id)).toEqual(['1001', '1002', '1003']);
    expect(whole?.selected).toEqual([]);
    expect(whole?.options[0]?.values[1]).toEqual({ label: 'M', available: true, exists: true });

    const medium = [{ name: 'Size', label: 'M' }];
    for (const catalog of [{ id: '1002' }, { id: '1000', selected: medium }]) {
      const product = (await ask('get_product', catalog)).product;
      expect(product?.variants.map((variant) => variant.id)).toEqual(['1002']);
      expect(product?.selected).toEqual(medium);
    }
    // A choice no variant has is let go, and the answer shows that it was.
    const relaxed = await ask('get_product', { id: '1000', selected: [{ name: 'Size', label: 'XXL' }] });
    expect(relaxed.product?.variants).toHaveLength(3);
    expect(relaxed.product?.selected).toEqual([]);
  });

  test('a product it does not have is an answer, not a fault', async () => {
    const said = await ask('get_product', { id: 'nothing' });
    expect(said.product).toBeUndefined();
    expect(said.ucp.status).toBe('error');
    expect(said.messages).toEqual([
      { type: 'error', code: 'not_found', content: 'Product not found: nothing', severity: 'unrecoverable' },
    ]);
  });

  test('refuses a call that does not name the agent’s profile', async () => {
    const metas = [
      undefined,
      null,
      {},
      { 'ucp-agent': {} },
      { 'ucp-agent': { profile: 'not an address' } },
      { 'ucp-agent': { profile: 'http://agent.example/profile.json' } },
      { 'ucp-agent': { profile: 42 } },
    ];
    for (const meta of metas) {
      const request = call('lookup_catalog', { ids: ['1000'] });
      request.params.arguments.meta = meta;
      const { status, answer } = await rpc('/api/ucp/mcp', request);
      expect(status, JSON.stringify(meta)).toBe(400);
      expect(answer.result).toBeUndefined();
      expect(answer).toMatchObject({
        jsonrpc: '2.0',
        id: 7,
        error: { code: -32001, message: 'UCP discovery failed', data: { code: 'invalid_profile_url' } },
      });
      expect(answer.error?.data?.content).toContain('meta["ucp-agent"].profile');
    }
  });

  test('says what is wrong with a call it cannot answer', async () => {
    const code = async (body: unknown) => (await rpc('/api/ucp/mcp', body)).answer.error?.code;
    expect(await code('{not json')).toBe(-32700);
    expect(await code([call('search_catalog', {})])).toBe(-32600);
    expect(await code({ ...call('search_catalog', {}), id: undefined })).toBe(-32600);
    expect(await code({ ...call('search_catalog', {}), jsonrpc: '1.0' })).toBe(-32600);
    expect(await code({ jsonrpc: '2.0', id: 1, method: 'resources/list' })).toBe(-32601);
    // Nothing here buys: a checkout tool is as unknown as one that is made up.
    expect(await code(call('create_checkout', {}))).toBe(-32602);
    expect(await code(call('lookup_catalog', {}))).toBe(-32602);
    expect(await code(call('lookup_catalog', { ids: [] }))).toBe(-32602);
    expect(await code(call('lookup_catalog', { ids: [1000] }))).toBe(-32602);
    expect(await code(call('lookup_catalog', { ids: Array.from({ length: 51 }, String) }))).toBe(-32602);
    expect(await code(call('get_product', { id: 5 }))).toBe(-32602);
    expect(await code(call('search_catalog', { query: 5 }))).toBe(-32602);
    expect(await code(call('search_catalog', undefined))).toBe(-32602);
  });

  test('takes a POST of a reasonable size and nothing else', async () => {
    const got = await send('/api/ucp/mcp');
    expect(got.status).toBe(405);
    expect(got.headers.get('allow')).toBe('POST');
    const huge = await send('/api/ucp/mcp', { method: 'POST', body: 'x'.repeat(20_000) });
    expect(huge.status).toBe(413);
  });
});

describe('a shop whose interfaces disagree on purpose', () => {
  const SHOP = '/f/interface-mismatch';

  test('is not one of the faults a journey fails on: its own journey can be completed', async () => {
    expect(isFaultId('interface-mismatch')).toBe(false);
    expect(isInterfaceFaultId('interface-mismatch')).toBe(true);
    expect(isInterfaceFaultId('none')).toBe(false);
    const added = await send(`${SHOP}/cart/add`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `id=${TEE}&size=M&quantity=1`,
    });
    expect(added.status).toBe(303);
    expect(added.headers.get('location')).toBe(`${SHOP}/cart`);
    const page = await (await send(`${SHOP}/products/${TEE}`)).text();
    expect(page).toContain('£18.00');
    expect(page).toContain('Add to basket');
  });

  test('the index lists it apart from the faults, with what disagrees', async () => {
    const html = await (await send('/')).text();
    expect(html).toContain(`href="${SHOP}/"`);
    expect(html).toContain(INTERFACE_FAULTS['interface-mismatch'].differs);
  });

  test('its text says where its own UCP profile is, because the one at the root is not its own', async () => {
    const own = `${SHOP}/.well-known/ucp`;
    expect(INTERFACE_FAULTS['interface-mismatch'].differs).toContain(` ${own}.`);
    expect(JSON.stringify(await read(own))).toContain(`${SHOP}/api/ucp/mcp`);
    expect(JSON.stringify(await read('/.well-known/ucp'))).not.toContain(SHOP);
  });

  /** What every interface of a shop says of every size of every product, in one form. */
  async function everything(shop: string) {
    const said: Record<string, { price: number; available: boolean }> = {};
    for (const product of PRODUCTS) {
      const path = `/f/${shop}/products/${product.handle}`;
      const [data] = await structuredData(path);
      const shopify = await read<{ variants: { price: number; available: boolean }[] }>(`${path}.js`);
      const ucp = await ask('get_product', { id: String(product.id) }, `/f/${shop}/api/ucp/mcp`);
      for (const [index, size] of product.sizes.entries()) {
        const offer = data?.offers[index];
        const own = shopify.variants[index];
        const listed = ucp.product?.variants[index];
        const woo = await read<{ prices: { price: string }; is_in_stock: boolean }>(
          `/f/${shop}/wp-json/wc/store/v1/products/${product.id + 1 + index}`,
        );
        const put = (id: string, price: unknown, available: unknown) => {
          said[`${product.handle} ${size} ${id}`] = { price: Number(price), available: available === true };
        };
        put('product_page', Number(offer?.price) * 100, offer?.availability.endsWith('/InStock'));
        put('store_api', own?.price, own?.available);
        put('store_api_woo', woo.prices.price, woo.is_in_stock);
        put('ucp', listed?.price.amount, listed?.availability.available);
      }
    }
    return said;
  }

  test('disagrees exactly where it is planted, and nowhere else', async () => {
    const right = await everything('none');
    for (const product of PRODUCTS) {
      for (const size of product.sizes) {
        for (const id of ['product_page', 'store_api', 'store_api_woo', 'ucp']) {
          expect(right[`${product.handle} ${size} ${id}`]).toEqual({ price: product.price, available: true });
        }
      }
    }
    const expected = structuredClone(right);
    for (const planted of PLANTED_DIFFERENCES) {
      for (const size of planted.sizes) {
        const fact = expected[`${planted.product} ${size} ${planted.interface}`];
        if (!fact) throw new Error('planted on something the store does not have');
        if (planted.code === 'price_differs') {
          expect(fact.price).toBe(planted.right);
          fact.price = planted.says;
        } else {
          expect(fact.available).toBe(planted.right);
          fact.available = planted.says;
        }
      }
    }
    expect(expected).not.toEqual(right);
    expect(await everything('interface-mismatch')).toEqual(expected);
  });

  test('what is planted: an old price in the UCP catalogue, and one size out of stock on the page', () => {
    expect(PLANTED_DIFFERENCES).toEqual([
      {
        fault: 'interface-mismatch',
        code: 'price_differs',
        interface: 'ucp',
        product: TEE,
        sizes: ['S', 'M', 'L'],
        says: 1500,
        right: 1800,
      },
      {
        fault: 'interface-mismatch',
        code: 'availability_differs',
        interface: 'product_page',
        product: TEE,
        sizes: ['M'],
        says: false,
        right: true,
      },
    ]);
  });

  test('the root describes the shop with no fault, unless it is told to describe this one', async () => {
    const price = async (options?: DemoStoreOptions) => {
      const said = await ask('lookup_catalog', { ids: ['1002'] }, '/api/ucp/mcp', options);
      const [product] = said.products ?? [];
      return [product?.variants[0]?.price.amount, product?.price_range.max.amount, product?.url];
    };
    expect(await price()).toEqual([1800, 1800, `${ORIGIN}/f/none/products/${TEE}`]);
    const told: DemoStoreOptions = { interfaceFault: 'interface-mismatch' };
    expect(await price(told)).toEqual([1500, 1500, `${ORIGIN}${SHOP}/products/${TEE}`]);
    expect(await read(`/products/${TEE}.js`, told)).toMatchObject({
      url: `${SHOP}/products/${TEE}`,
      price: 1800,
    });
    expect(await read(`/wp-json/wc/store/v1/products?slug=${TEE}`, told)).toMatchObject([
      { permalink: `${ORIGIN}${SHOP}/products/${TEE}` },
    ]);
  });
});

describe('the cart data at the root', () => {
  const urlOf = async (headers: Record<string, string>, options?: DemoStoreOptions) => {
    const cookie = `ap_cart=${TEE}:M:1`;
    const cart = (await (await send('/cart.js', { headers: { cookie, ...headers } }, options)).json()) as {
      items: { url: string }[];
    };
    const woo = (await (
      await send('/wp-json/wc/store/v1/cart', { headers: { cookie, ...headers } }, options)
    ).json()) as { items: { permalink: string }[] };
    expect(`${woo.items[0]?.permalink}?variant=1002`).toBe(cart.items[0]?.url);
    return cart.items[0]?.url;
  };

  test('gives the product’s page in the shop it is asked from, and in the root’s shop otherwise', async () => {
    const page = (shop: string) => `/f/${shop}/products/${TEE}?variant=1002`;
    const from = (path: string) => ({ referer: `${ORIGIN}${path}` });
    expect(await urlOf({})).toBe(page('none'));
    expect(await urlOf(from('/f/interface-mismatch/cart'))).toBe(page('interface-mismatch'));
    expect(await urlOf(from('/f/login-wall/account/login'))).toBe(page('login-wall'));
    expect(await urlOf(from('/f/no-such-shop/'))).toBe(page('none'));
    expect(await urlOf({ referer: 'https://elsewhere.example/f/login-wall/' })).toBe(page('none'));
    expect(await urlOf({ referer: 'nonsense' })).toBe(page('none'));
    expect(await urlOf({}, { interfaceFault: 'interface-mismatch' })).toBe(page('interface-mismatch'));
  });
});
