/**
 * What the store tells a machine about its products, in each of the ways a real store can: structured
 * data on the product's page, the platform's own product data, and a UCP catalogue. Pure: an address
 * or a message goes in and a value comes out. `store.ts` turns it into a response.
 *
 * Every interface answers from the one catalogue, and then from `PLANTED_DIFFERENCES` for the shop
 * whose interfaces disagree. Nothing here changes a basket or places an order.
 */
import { WOO_CURRENCY } from './cart.ts';
import {
  findProduct,
  PRODUCTS,
  type Product,
  STORE_NAME,
  searchProducts,
  variantId,
  variantSku,
} from './catalogue.ts';
import { PLANTED_DIFFERENCES, type ShopId } from './faults.ts';

export interface Shop {
  id: ShopId;
  /** The store's own origin, such as `https://demo.example`. */
  origin: string;
  /** `/f/<shop>`: where the shop's product pages are. */
  prefix: string;
}

const productPath = (shop: Shop, product: Product): string => `${shop.prefix}/products/${product.handle}`;

/** What an interface says of one size: what is so, unless something else is planted there. */
function said(shop: Shop, from: 'ucp' | 'product_page', product: Product, size: string) {
  const facts = { price: product.price, available: true };
  for (const planted of PLANTED_DIFFERENCES) {
    if (planted.fault !== shop.id || planted.interface !== from) continue;
    if (planted.product !== product.handle || !planted.sizes.includes(size)) continue;
    if (planted.code === 'price_differs') facts.price = planted.says;
    else facts.available = planted.says;
  }
  return facts;
}

/** The structured data on a product's page: schema.org's `Product`, with one offer for each size. */
export function productStructuredData(shop: Shop, product: Product) {
  const url = `${shop.origin}${productPath(shop, product)}`;
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.title,
    description: product.description,
    sku: product.sku,
    brand: { '@type': 'Brand', name: STORE_NAME },
    url,
    offers: product.sizes.map((size) => {
      const { price, available } = said(shop, 'product_page', product, size);
      return {
        '@type': 'Offer',
        name: `${product.title} - ${size}`,
        sku: variantSku(product, size),
        price: (price / 100).toFixed(2),
        priceCurrency: 'GBP',
        availability: `https://schema.org/${available ? 'InStock' : 'OutOfStock'}`,
        url: `${url}?variant=${variantId(product, size)}`,
      };
    }),
  };
}

/** When every product of the shop was put on sale: a fixed day, so that an answer never changes. */
const PUBLISHED = '2026-01-05T09:00:00Z';

/**
 * A product as Shopify's Ajax API serves it at `/products/<handle>.js`.
 * Shape: https://shopify.dev/docs/api/ajax/reference/product (prices are integers in pence).
 */
export function shopifyProduct(shop: Shop, handle: string) {
  const product = findProduct(handle);
  if (!product) return null;
  return {
    id: product.id,
    title: product.title,
    handle: product.handle,
    description: product.description,
    published_at: PUBLISHED,
    created_at: PUBLISHED,
    vendor: STORE_NAME,
    type: product.type,
    tags: [],
    price: product.price,
    price_min: product.price,
    price_max: product.price,
    available: true,
    price_varies: false,
    compare_at_price: null,
    compare_at_price_min: 0,
    compare_at_price_max: 0,
    compare_at_price_varies: false,
    variants: product.sizes.map((size) => ({
      id: variantId(product, size),
      title: size,
      option1: size,
      option2: null,
      option3: null,
      sku: variantSku(product, size),
      requires_shipping: true,
      taxable: true,
      featured_image: null,
      available: true,
      name: `${product.title} - ${size}`,
      public_title: size,
      options: [size],
      price: product.price,
      weight: 0,
      compare_at_price: null,
      inventory_management: null,
      barcode: null,
    })),
    images: [],
    featured_image: null,
    options: [{ name: 'Size', position: 1, values: product.sizes }],
    url: productPath(shop, product),
    requires_selling_plan: false,
    selling_plan_groups: [],
  };
}

/** A product as the Store API gives it, or one of its variations when a size is named. */
function wooProduct(shop: Shop, product: Product, size: string | null) {
  const price = String(product.price);
  return {
    id: size === null ? product.id : variantId(product, size),
    name: product.title,
    slug: product.handle,
    parent: size === null ? 0 : product.id,
    type: size === null ? 'variable' : 'variation',
    variation: size === null ? '' : `Size: ${size}`,
    permalink: `${shop.origin}${productPath(shop, product)}`,
    sku: size === null ? product.sku : variantSku(product, size),
    short_description: '',
    description: product.description,
    on_sale: false,
    prices: {
      price,
      regular_price: price,
      sale_price: price,
      price_range: null,
      ...WOO_CURRENCY,
    },
    average_rating: '0',
    review_count: 0,
    images: [],
    categories: [],
    tags: [],
    attributes:
      size === null
        ? [
            {
              id: 1,
              name: 'Size',
              taxonomy: 'pa_size',
              has_variations: true,
              terms: product.sizes.map((name, index) => ({
                id: product.id + 1 + index,
                name,
                slug: name.toLowerCase().replace(/\s+/g, '-'),
              })),
            },
          ]
        : [],
    variations:
      size === null
        ? product.sizes.map((value) => ({
            id: variantId(product, value),
            attributes: [{ name: 'Size', value }],
          }))
        : [],
    has_options: size === null,
    is_purchasable: true,
    is_in_stock: true,
    is_on_backorder: false,
    low_stock_remaining: null,
    sold_individually: false,
    extensions: {},
  };
}

/**
 * WooCommerce's Store API, `/wp-json/wc/store/v1/products`: every product, or the one with a slug.
 * Shape: https://developer.woocommerce.com/docs/apis/store-api/resources-endpoints/products/
 */
export function wooProducts(shop: Shop, slug: string | null) {
  return PRODUCTS.filter((product) => slug === null || product.handle === slug).map((product) =>
    wooProduct(shop, product, null),
  );
}

/** `/wp-json/wc/store/v1/products/<id>`: a product or a variation. Null when there is no such number. */
export function wooProductById(shop: Shop, id: string) {
  const found = byId(id);
  return found && wooProduct(shop, found.product, found.size);
}

/** What a number stands for: a product, or one size of it. */
function byId(id: string): { product: Product; size: string | null } | null {
  for (const product of PRODUCTS) {
    if (String(product.id) === id) return { product, size: null };
    const size = product.sizes.find((name) => String(variantId(product, name)) === id);
    if (size !== undefined) return { product, size };
  }
  return null;
}

const UCP_VERSION = '2026-08-25';
const SEARCH = 'dev.ucp.shopping.catalog.search';
const LOOKUP = 'dev.ucp.shopping.catalog.lookup';

/** Where a shop answers UCP calls, after the address its profile is served under. */
export const UCP_ENDPOINT = '/api/ucp/mcp';

/**
 * The store's UCP profile, which it serves at `/.well-known/ucp`. `base` is what comes before that in
 * the address: nothing at the root, `/f/<shop>` under a shop. It offers its catalogue and no more.
 */
export function ucpProfile(shop: Shop, base: string) {
  const spec = `https://ucp.dev/${UCP_VERSION}`;
  const capability = (name: 'search' | 'lookup') => [
    {
      version: UCP_VERSION,
      spec: `${spec}/specification/shopping/catalog/${name}`,
      schema: `${spec}/schemas/shopping/catalog_${name}.json`,
    },
  ];
  return {
    ucp: {
      version: UCP_VERSION,
      services: {
        'dev.ucp.shopping': [
          {
            version: UCP_VERSION,
            spec: `${spec}/specification/overview`,
            transport: 'mcp',
            schema: `${spec}/services/shopping/mcp.openrpc.json`,
            endpoint: `${shop.origin}${base}${UCP_ENDPOINT}`,
          },
        ],
      },
      capabilities: { [SEARCH]: capability('search'), [LOOKUP]: capability('lookup') },
      payment_handlers: {},
    },
  };
}

function ucpVariant(shop: Shop, product: Product, size: string) {
  const { price, available } = said(shop, 'ucp', product, size);
  return {
    id: String(variantId(product, size)),
    sku: variantSku(product, size),
    title: size,
    description: { plain: `${product.title}, size ${size}` },
    price: { amount: price, currency: 'GBP' },
    availability: { available },
    options: [{ name: 'Size', label: size }],
  };
}

function ucpProduct(shop: Shop, product: Product) {
  const variants = product.sizes.map((size) => ucpVariant(shop, product, size));
  const amounts = variants.map((variant) => variant.price.amount);
  return {
    id: String(product.id),
    handle: product.handle,
    title: product.title,
    description: { plain: product.description },
    url: `${shop.origin}${productPath(shop, product)}`,
    price_range: {
      min: { amount: Math.min(...amounts), currency: 'GBP' },
      max: { amount: Math.max(...amounts), currency: 'GBP' },
    },
    options: [{ name: 'Size', values: product.sizes.map((label) => ({ label })) }],
    variants,
  };
}

/** An id as the store writes it, or the form Shopify's catalogue uses, which also says what kind it is. */
function ucpId(id: string): { product: Product; size: string | null } | null {
  const global = /^gid:\/\/shopify\/(Product|ProductVariant)\/(\d+)$/.exec(id);
  const found = byId(global?.[2] ?? id);
  if (!found || !global) return found;
  return (global[1] === 'Product') === (found.size === null) ? found : null;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A call that cannot be answered, as JSON-RPC has it. */
class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}
const INVALID_PARAMS = -32602;

const MAX_IDS = 50;
const MAX_ID_LENGTH = 200;
const isId = (value: unknown): value is string =>
  typeof value === 'string' && value !== '' && value.length <= MAX_ID_LENGTH;

const ucpHead = (capability: string, status?: 'error') => ({
  version: UCP_VERSION,
  ...(status ? { status } : {}),
  capabilities: { [capability]: [{ version: UCP_VERSION }] },
});

function searchCatalog(shop: Shop, catalog: Record<string, unknown>) {
  const query = catalog.query ?? '';
  if (typeof query !== 'string') throw new RpcError(INVALID_PARAMS, 'catalog.query must be text.');
  return {
    ucp: ucpHead(SEARCH),
    products: searchProducts(query.slice(0, 200)).map((product) => ucpProduct(shop, product)),
  };
}

/**
 * Each id leads to one variant: a variant's own, or the first size for a product's. Only a variant an
 * id led to is given, and it says which did, as the protocol asks.
 */
function lookupCatalog(shop: Shop, catalog: Record<string, unknown>) {
  const { ids } = catalog;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_IDS || !ids.every(isId)) {
    throw new RpcError(INVALID_PARAMS, `catalog.ids must be a list of 1 to ${MAX_IDS} ids.`);
  }
  const found = new Map<Product, Map<string, { id: string; match: 'exact' | 'featured' }[]>>();
  const missing: string[] = [];
  for (const id of new Set(ids)) {
    const match = ucpId(id);
    const size = match?.size ?? match?.product.sizes[0];
    if (!match || size === undefined) {
      missing.push(id);
      continue;
    }
    const sizes = found.get(match.product) ?? new Map();
    found.set(match.product, sizes);
    sizes.set(size, [...(sizes.get(size) ?? []), { id, match: match.size === null ? 'featured' : 'exact' }]);
  }
  return {
    ucp: ucpHead(LOOKUP),
    products: [...found].map(([product, sizes]) => ({
      ...ucpProduct(shop, product),
      variants: [...sizes].map(([size, inputs]) => ({ ...ucpVariant(shop, product, size), inputs })),
    })),
    ...(missing.length > 0
      ? { messages: missing.map((content) => ({ type: 'info', code: 'not_found', content })) }
      : {}),
  };
}

function getProduct(shop: Shop, catalog: Record<string, unknown>) {
  const { id } = catalog;
  if (!isId(id)) throw new RpcError(INVALID_PARAMS, 'catalog.id must be an id.');
  const found = ucpId(id);
  if (!found) {
    return {
      ucp: ucpHead(LOOKUP, 'error'),
      messages: [
        {
          type: 'error',
          code: 'not_found',
          content: `Product not found: ${id}`,
          severity: 'unrecoverable',
        },
      ],
    };
  }
  // The size chosen: the variant's own, or the one asked for if there is such a size.
  const choices = Array.isArray(catalog.selected) ? catalog.selected.filter(isRecord) : [];
  const asked = choices.find((choice) => choice.name === 'Size')?.label;
  const size = found.size ?? found.product.sizes.find((name) => name === asked) ?? null;
  const product = ucpProduct(shop, found.product);
  return {
    ucp: ucpHead(LOOKUP),
    product: {
      ...product,
      options: [
        {
          name: 'Size',
          values: product.variants.map((variant) => ({
            label: variant.title,
            available: variant.availability.available,
            exists: true,
          })),
        },
      ],
      selected: size === null ? [] : [{ name: 'Size', label: size }],
      variants: product.variants.filter((variant) => size === null || variant.title === size),
    },
  };
}

const TOOLS = { search_catalog: searchCatalog, lookup_catalog: lookupCatalog, get_product: getProduct };

/** The address of the profile that says who is asking: https, and a whole address. */
function namesProfile(meta: unknown): boolean {
  const agent = isRecord(meta) ? meta['ucp-agent'] : null;
  const profile = isRecord(agent) ? agent.profile : null;
  if (typeof profile !== 'string' || profile.length > 2000) return false;
  try {
    return new URL(profile).protocol === 'https:';
  } catch {
    return false;
  }
}

function callTool(shop: Shop, message: Record<string, unknown>): unknown {
  if (message.method !== 'tools/call') throw new RpcError(-32601, 'Method not found');
  const params = isRecord(message.params) ? message.params : {};
  const given = isRecord(params.arguments) ? params.arguments : {};
  // The profile is asked for and its address is looked at. It is not fetched: the store makes no
  // requests of its own.
  if (!namesProfile(given.meta)) {
    throw new RpcError(-32001, 'UCP discovery failed', {
      code: 'invalid_profile_url',
      content: 'Every call must give the https address of the agent\'s profile in meta["ucp-agent"].profile.',
    });
  }
  const tool = typeof params.name === 'string' && Object.hasOwn(TOOLS, params.name) ? params.name : null;
  if (tool === null) throw new RpcError(INVALID_PARAMS, 'Unknown tool');
  if (!isRecord(given.catalog)) throw new RpcError(INVALID_PARAMS, 'catalog must be an object.');
  return TOOLS[tool as keyof typeof TOOLS](shop, given.catalog);
}

/**
 * Answer one JSON-RPC message sent to the UCP endpoint. Nothing is remembered between two of them.
 * A call that cannot be answered has an HTTP status of 400, which the protocol makes the first sign
 * of it; a product the store does not have is an answer like any other.
 */
export function answerUcp(shop: Shop, body: string): { status: number; value: unknown } {
  let id: unknown = null;
  try {
    let message: unknown;
    try {
      message = JSON.parse(body);
    } catch {
      throw new RpcError(-32700, 'Parse error');
    }
    if (!isRecord(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      throw new RpcError(-32600, 'Invalid request');
    }
    if (typeof message.id !== 'string' && typeof message.id !== 'number') {
      throw new RpcError(-32600, 'Invalid request');
    }
    id = message.id;
    const structuredContent = callTool(shop, message);
    const content = [{ type: 'text', text: JSON.stringify(structuredContent) }];
    return { status: 200, value: { jsonrpc: '2.0', id, result: { content, structuredContent } } };
  } catch (error) {
    if (!(error instanceof RpcError)) throw error;
    const { code, message, data } = error;
    return {
      status: 400,
      value: { jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } },
    };
  }
}
