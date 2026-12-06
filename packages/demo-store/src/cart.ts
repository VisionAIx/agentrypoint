import { findProduct, type Product, STORE_NAME, variantId } from './catalogue.ts';

export interface CartLine {
  handle: string;
  size: string;
  quantity: number;
}

export const CART_COOKIE = 'ap_cart';
const MAX_LINES = 20;
const MAX_QUANTITY = 20;

/** Read the cart cookie's value. Anything that is not a real product, size and quantity is dropped. */
export function parseCart(value: string | undefined): CartLine[] {
  if (!value) return [];
  const lines: CartLine[] = [];
  for (const part of value.split('|').slice(0, MAX_LINES)) {
    const [handle, rawSize, rawQuantity] = part.split(':');
    if (!handle || rawSize === undefined || rawQuantity === undefined) continue;
    let size: string;
    try {
      size = decodeURIComponent(rawSize);
    } catch {
      continue;
    }
    const product = findProduct(handle);
    if (!product?.sizes.includes(size)) continue;
    if (!/^\d{1,6}$/.test(rawQuantity)) continue;
    const quantity = Math.min(Number(rawQuantity), MAX_QUANTITY);
    if (quantity < 1) continue;
    lines.push({ handle, size, quantity });
  }
  return lines;
}

export function serialiseCart(lines: CartLine[]): string {
  return lines.map((line) => `${line.handle}:${encodeURIComponent(line.size)}:${line.quantity}`).join('|');
}

export function addToCart(lines: CartLine[], handle: string, size: string, quantity: number): CartLine[] {
  const existing = lines.find((line) => line.handle === handle && line.size === size);
  if (existing) {
    return lines.map((line) =>
      line === existing ? { ...line, quantity: Math.min(line.quantity + quantity, MAX_QUANTITY) } : line,
    );
  }
  if (lines.length >= MAX_LINES) return lines;
  return [...lines, { handle, size, quantity: Math.min(quantity, MAX_QUANTITY) }];
}

export function removeFromCart(lines: CartLine[], handle: string, size: string): CartLine[] {
  return lines.filter((line) => !(line.handle === handle && line.size === size));
}

export function cartCount(lines: CartLine[]): number {
  return lines.reduce((total, line) => total + line.quantity, 0);
}

interface ResolvedLine {
  line: CartLine;
  product: Product;
  variant: number;
}

function resolve(lines: CartLine[]): ResolvedLine[] {
  const resolved: ResolvedLine[] = [];
  for (const line of lines) {
    const product = findProduct(line.handle);
    if (product) resolved.push({ line, product, variant: variantId(product, line.size) });
  }
  return resolved;
}

export function cartTotal(lines: CartLine[]): number {
  return resolve(lines).reduce((total, { line, product }) => total + product.price * line.quantity, 0);
}

/**
 * The cart as Shopify's Ajax API serves it at `/cart.js`.
 * Shape confirmed against https://shopify.dev/docs/api/ajax/reference/cart (prices are integers in pence).
 */
export function shopifyCart(lines: CartLine[], prefix: string) {
  const resolved = resolve(lines);
  const total = cartTotal(lines);
  return {
    token: 'demo-cart',
    note: null,
    attributes: {},
    original_total_price: total,
    total_price: total,
    total_discount: 0,
    total_weight: 0,
    item_count: cartCount(lines),
    items: resolved.map(({ line, product, variant }) => ({
      id: variant,
      properties: {},
      quantity: line.quantity,
      variant_id: variant,
      key: `${variant}:demo`,
      title: `${product.title} - ${line.size}`,
      price: product.price,
      original_price: product.price,
      discounted_price: product.price,
      line_price: product.price * line.quantity,
      original_line_price: product.price * line.quantity,
      total_discount: 0,
      discounts: [],
      sku: `${product.sku}-${line.size.replace(/\s+/g, '').toUpperCase()}`,
      grams: 0,
      vendor: STORE_NAME,
      taxable: true,
      product_id: product.id,
      product_has_only_default_variant: product.sizes.length === 1,
      gift_card: false,
      final_price: product.price,
      final_line_price: product.price * line.quantity,
      url: `${prefix}/products/${product.handle}?variant=${variant}`,
      featured_image: null,
      image: null,
      handle: product.handle,
      requires_shipping: true,
      product_type: product.type,
      product_title: product.title,
      product_description: product.description,
      variant_title: line.size,
      variant_options: [line.size],
      options_with_values: [{ name: 'Size', value: line.size }],
      line_level_discount_allocations: [],
      line_level_total_discount: 0,
    })),
    requires_shipping: resolved.length > 0,
    currency: 'GBP',
    items_subtotal_price: total,
    cart_level_discount_applications: [],
  };
}

const WOO_CURRENCY = {
  currency_code: 'GBP',
  currency_symbol: '£',
  currency_minor_unit: 2,
  currency_decimal_separator: '.',
  currency_thousand_separator: ',',
  currency_prefix: '£',
  currency_suffix: '',
};

const WOO_ADDRESS = {
  first_name: '',
  last_name: '',
  company: '',
  address_1: '',
  address_2: '',
  city: '',
  state: '',
  postcode: '',
  country: 'GB',
  phone: '',
};

/**
 * The cart as WooCommerce's Store API serves it at `/wp-json/wc/store/v1/cart`.
 * Shape confirmed against https://developer.woocommerce.com/docs/apis/store-api/resources-endpoints/cart/
 * and the cart-items page beside it (amounts are strings in pence).
 */
export function wooCart(lines: CartLine[], prefix: string) {
  const resolved = resolve(lines);
  const total = String(cartTotal(lines));
  return {
    items: resolved.map(({ line, product, variant }) => {
      const price = String(product.price);
      const lineTotal = String(product.price * line.quantity);
      return {
        key: `demo${variant}`,
        parent_item_key: null,
        id: variant,
        type: 'variation',
        quantity: line.quantity,
        quantity_limits: { minimum: 1, maximum: MAX_QUANTITY, multiple_of: 1, editable: true },
        name: product.title,
        short_description: '',
        description: product.description,
        sku: `${product.sku}-${line.size.replace(/\s+/g, '').toUpperCase()}`,
        low_stock_remaining: null,
        backorders_allowed: false,
        show_backorder_badge: false,
        sold_individually: false,
        permalink: `${prefix}/products/${product.handle}`,
        images: [],
        variation: [{ raw_attribute: 'attribute_pa_size', attribute: 'Size', value: line.size }],
        item_data: [],
        prices: {
          price,
          regular_price: price,
          sale_price: price,
          price_range: null,
          ...WOO_CURRENCY,
          raw_prices: {
            precision: 6,
            price: `${price}0000`,
            regular_price: `${price}0000`,
            sale_price: `${price}0000`,
          },
        },
        totals: {
          line_subtotal: lineTotal,
          line_subtotal_tax: '0',
          line_total: lineTotal,
          line_total_tax: '0',
          ...WOO_CURRENCY,
        },
        catalog_visibility: 'visible',
        extensions: {},
      };
    }),
    coupons: [],
    fees: [],
    totals: {
      total_items: total,
      total_items_tax: '0',
      total_fees: '0',
      total_fees_tax: '0',
      total_discount: '0',
      total_discount_tax: '0',
      total_shipping: '0',
      total_shipping_tax: '0',
      total_price: total,
      total_tax: '0',
      tax_lines: [],
      ...WOO_CURRENCY,
    },
    shipping_address: { ...WOO_ADDRESS },
    billing_address: { ...WOO_ADDRESS, email: '' },
    needs_payment: resolved.length > 0,
    needs_shipping: resolved.length > 0,
    payment_requirements: ['products'],
    has_calculated_shipping: false,
    shipping_rates: [],
    items_count: cartCount(lines),
    items_weight: 0,
    cross_sells: [],
    errors: [],
    payment_methods: [],
    extensions: {},
  };
}
