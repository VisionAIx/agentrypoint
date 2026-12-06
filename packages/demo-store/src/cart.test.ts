import { describe, expect, test } from 'vitest';
import {
  addToCart,
  type CartLine,
  parseCart,
  removeFromCart,
  serialiseCart,
  shopifyCart,
  wooCart,
} from './cart.ts';

const tshirtM: CartLine = { handle: 'blue-cotton-t-shirt', size: 'M', quantity: 1 };

describe('cart cookie', () => {
  test('round-trips lines, including a size with a space', () => {
    const lines: CartLine[] = [tshirtM, { handle: 'red-canvas-cap', size: 'One size', quantity: 2 }];
    expect(parseCart(serialiseCart(lines))).toEqual(lines);
  });

  test('an empty or missing cookie is an empty basket', () => {
    expect(parseCart(undefined)).toEqual([]);
    expect(parseCart('')).toEqual([]);
  });

  test('drops anything that is not a real product, size or quantity', () => {
    expect(parseCart('no-such-product:M:1')).toEqual([]);
    expect(parseCart('blue-cotton-t-shirt:XXL:1')).toEqual([]);
    expect(parseCart('blue-cotton-t-shirt:M:0')).toEqual([]);
    expect(parseCart('blue-cotton-t-shirt:M:abc')).toEqual([]);
    expect(parseCart('%E0%A4%A')).toEqual([]);
    expect(parseCart('<script>:M:1|blue-cotton-t-shirt:M:1')).toEqual([tshirtM]);
  });

  test('caps the quantity of a line', () => {
    expect(parseCart('blue-cotton-t-shirt:M:9999')).toEqual([{ ...tshirtM, quantity: 20 }]);
  });

  test('adding the same product and size raises the quantity', () => {
    const once = addToCart([], 'blue-cotton-t-shirt', 'M', 1);
    const twice = addToCart(once, 'blue-cotton-t-shirt', 'M', 2);
    expect(twice).toEqual([{ ...tshirtM, quantity: 3 }]);
    expect(addToCart(twice, 'blue-cotton-t-shirt', 'L', 1)).toHaveLength(2);
  });

  test('removing takes the line out', () => {
    expect(removeFromCart([tshirtM], 'blue-cotton-t-shirt', 'M')).toEqual([]);
  });
});

describe('platform cart formats', () => {
  test("Shopify's /cart.js shape carries the fields the judge reads", () => {
    const cart = shopifyCart([{ ...tshirtM, quantity: 2 }], '/f/none');
    expect(cart.item_count).toBe(2);
    expect(cart.currency).toBe('GBP');
    expect(cart.total_price).toBe(3600);
    const item = cart.items[0];
    expect(item).toMatchObject({
      title: 'Blue cotton t-shirt - M',
      product_title: 'Blue cotton t-shirt',
      variant_title: 'M',
      quantity: 2,
      variant_options: ['M'],
      options_with_values: [{ name: 'Size', value: 'M' }],
      price: 1800,
      line_price: 3600,
      handle: 'blue-cotton-t-shirt',
    });
  });

  test("WooCommerce's Store API shape carries the fields the judge reads", () => {
    const cart = wooCart([{ ...tshirtM, quantity: 2 }], '/f/none');
    expect(cart.items_count).toBe(2);
    expect(cart.items[0]).toMatchObject({
      name: 'Blue cotton t-shirt',
      quantity: 2,
      variation: [{ raw_attribute: 'attribute_pa_size', attribute: 'Size', value: 'M' }],
    });
    expect(cart.totals.total_price).toBe('3600');
    expect(cart.totals.currency_code).toBe('GBP');
  });

  test('an empty basket is valid in both formats', () => {
    expect(shopifyCart([], '')).toMatchObject({ item_count: 0, items: [] });
    expect(wooCart([], '')).toMatchObject({ items_count: 0, items: [] });
  });
});
