import { describe, expect, it } from 'vitest';
import { compareFacts } from './compare.ts';
import type { Offer, ProductFacts, Source } from './facts.ts';

const offer = (over: Partial<Offer>): Offer => ({
  label: null,
  sku: null,
  amount: 1800,
  currency: 'GBP',
  available: true,
  ...over,
});
const facts = (source: Source, ...offers: Partial<Offer>[]): ProductFacts => ({
  source,
  name: 'Mug',
  offers: offers.map(offer),
});

describe('compareFacts', () => {
  it('has nothing to compare with fewer than two interfaces that gave an offer', () => {
    expect(compareFacts([])).toEqual({ sources: [], compared: 0, differences: [] });
    expect(compareFacts([facts('page', {}), facts('shopify')])).toEqual({
      sources: ['page'],
      compared: 0,
      differences: [],
    });
  });

  it('takes two offers with one number for the same offer, whatever each is called', () => {
    const compared = compareFacts([
      facts('page', { sku: 'MUG-RED', label: 'Mug in red' }, { sku: 'MUG-BLUE', label: 'Mug in blue' }),
      facts('ucp', { sku: 'mug-blue', label: 'Azure', amount: 2000 }, { sku: 'mug-red', label: 'Crimson' }),
    ]);
    expect(compared.compared).toBe(2);
    expect(compared.differences).toEqual([
      {
        code: 'price_differs',
        offer: 'Mug in blue',
        sku: 'MUG-BLUE',
        says: [
          { value: '18.00 GBP', sources: ['page'] },
          { value: '20.00 GBP', sources: ['ucp'] },
        ],
      },
    ]);
  });

  it('matches by name an offer that has no number, without the product’s name or the choice’s', () => {
    const compared = compareFacts([
      facts('page', { label: 'Mug - Large', available: false }, { label: 'Mug - Small' }),
      facts('woocommerce', { label: 'Size: Small' }, { label: 'Size: Large' }),
      facts('shopify', { label: 'large', sku: 'MUG-L' }, { label: 'XL', sku: 'MUG-XL' }),
    ]);
    // Small and large are each in two or more. XL is in one alone, and is not compared.
    expect(compared.compared).toBe(2);
    expect(compared.differences).toEqual([
      {
        code: 'availability_differs',
        offer: 'large',
        sku: 'MUG-L',
        says: [
          { value: 'in stock', sources: ['shopify', 'woocommerce'] },
          { value: 'out of stock', sources: ['page'] },
        ],
      },
    ]);
  });

  it('takes one offer each for the same offer', () => {
    const compared = compareFacts([
      facts('page', { label: 'Mug', amount: 750 }),
      facts('woocommerce', { sku: 'MUG', amount: 800 }),
    ]);
    expect(compared).toEqual({
      sources: ['page', 'woocommerce'],
      compared: 1,
      differences: [
        {
          code: 'price_differs',
          offer: 'Mug',
          sku: 'MUG',
          says: [
            { value: '7.50 GBP', sources: ['page'] },
            { value: '8.00 GBP', sources: ['woocommerce'] },
          ],
        },
      ],
    });
  });

  it('reads an interface that gives no currency in the one the others give', () => {
    const same = compareFacts([
      facts('page', { sku: 'A' }, { sku: 'B' }),
      facts('shopify', { sku: 'A', currency: null }, { sku: 'B', currency: null, amount: 1500 }),
    ]);
    expect(same.differences).toEqual([
      {
        code: 'price_differs',
        offer: 'B',
        sku: 'B',
        says: [
          { value: '18.00 GBP', sources: ['page'] },
          { value: '15.00 GBP', sources: ['shopify'] },
        ],
      },
    ]);
  });

  it('says so when two interfaces give different currencies, and then gives the amounts without one', () => {
    const compared = compareFacts([facts('page', { sku: 'A' }), facts('ucp', { sku: 'A', currency: 'USD' })]);
    expect(compared.differences).toEqual([
      {
        code: 'currency_differs',
        offer: 'A',
        sku: 'A',
        says: [
          { value: 'GBP', sources: ['page'] },
          { value: 'USD', sources: ['ucp'] },
        ],
      },
    ]);
  });

  it('does not take what an interface leaves out for a difference', () => {
    const compared = compareFacts([
      facts('page', { sku: 'A', amount: null, available: null }),
      facts('shopify', { sku: 'A', currency: null }),
      facts('ucp', { sku: 'A' }),
    ]);
    expect(compared).toEqual({ sources: ['page', 'shopify', 'ucp'], compared: 1, differences: [] });
  });
});
