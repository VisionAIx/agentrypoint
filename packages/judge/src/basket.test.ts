import { describe, expect, it } from 'vitest';
import { parseShopifyCart, sizeMatches, textMatches } from './basket.ts';

const cart = (title: string) => ({
  item_count: 1,
  items: [{ product_title: title, title, quantity: 1, variant_title: null }],
});
const line = (title: string) => {
  const found = parseShopifyCart(cart(title))?.lines[0];
  if (!found) throw new Error('the cart was not read');
  return found;
};

describe('a line of the basket', () => {
  it('finds the size in a title, whatever separates it', () => {
    for (const title of [
      'T-shirt - M',
      'T-shirt  –  M',
      'T-shirt / Blue / M',
      'T-shirt/M',
      'T-shirt \n-\t M',
    ]) {
      expect(sizeMatches(line(title), 'm'), title).toBe(true);
    }
    // A hyphen inside a word separates nothing, and the first part is the product, never its size.
    expect(sizeMatches(line('T-M'), 'm')).toBe(false);
    expect(sizeMatches(line('M - T-shirt'), 'm')).toBe(false);
  });

  it('decodes a character reference once, so text about HTML keeps its own', () => {
    expect(textMatches(line('Salt &amp; pepper'), 'salt & pepper')).toBe(true);
    expect(textMatches(line('The &amp;lt;b&amp;gt; mug'), 'the &lt;b&gt; mug')).toBe(true);
  });

  it('reads a very long title from a hostile store without stalling', () => {
    const long = line(`T-shirt${' '.repeat(200_000)}x - M`);
    const start = Date.now();
    expect(sizeMatches(long, 'm')).toBe(true);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
