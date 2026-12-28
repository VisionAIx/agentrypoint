import { describe, expect, it } from 'vitest';
import { readPageProduct } from './page.ts';

const page = (...blocks: unknown[]): string =>
  `<!doctype html><html><head><title>A shop</title>${blocks
    .map(
      (block) =>
        `<script type="application/ld+json">${typeof block === 'string' ? block : JSON.stringify(block)}</script>`,
    )
    .join('\n')}</head><body><h1>Blue cotton t-shirt</h1></body></html>`;

const offer = (size: string, over: Record<string, unknown> = {}) => ({
  '@type': 'Offer',
  name: `Blue cotton t-shirt - ${size}`,
  sku: `TSHIRT-BLUE-${size}`,
  price: '18.00',
  priceCurrency: 'GBP',
  availability: 'https://schema.org/InStock',
  ...over,
});

describe('readPageProduct', () => {
  it('reads a product and each of its offers', () => {
    const read = readPageProduct(
      page({
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: 'Blue cotton t-shirt',
        offers: [offer('S'), offer('M', { availability: 'https://schema.org/OutOfStock' })],
      }),
    );
    expect(read).toEqual({
      blocks: 1,
      unreadable: 0,
      problems: [],
      product: {
        source: 'page',
        name: 'Blue cotton t-shirt',
        offers: [
          {
            label: 'Blue cotton t-shirt - S',
            sku: 'TSHIRT-BLUE-S',
            amount: 1800,
            currency: 'GBP',
            available: true,
          },
          {
            label: 'Blue cotton t-shirt - M',
            sku: 'TSHIRT-BLUE-M',
            amount: 1800,
            currency: 'GBP',
            available: false,
          },
        ],
      },
    });
  });

  it('finds the product in a graph, among other things, and whatever way its type is written', () => {
    const read = readPageProduct(
      page(
        { '@context': 'https://schema.org', '@type': 'Organization', name: 'A shop' },
        {
          '@context': 'https://schema.org',
          '@graph': [
            { '@type': 'BreadcrumbList', itemListElement: [] },
            {
              '@type': ['https://schema.org/Product', 'Thing'],
              name: 'Mug',
              offers: {
                '@type': 'http://schema.org/Offer',
                price: 7.5,
                priceCurrency: 'eur',
                availability: 'InStock',
              },
            },
          ],
        },
      ),
    );
    expect(read.blocks).toBe(2);
    expect(read.product).toEqual({
      source: 'page',
      name: 'Mug',
      offers: [{ label: null, sku: null, amount: 750, currency: 'EUR', available: true }],
    });
  });

  it('reads the sizes of a product that is written as a group of variants', () => {
    const read = readPageProduct(
      page({
        '@type': 'ProductGroup',
        name: 'Hat',
        hasVariant: [
          {
            '@type': 'Product',
            name: 'Hat, small',
            sku: 'HAT-S',
            offers: offer('S', { name: undefined, sku: undefined }),
          },
          {
            '@type': 'Product',
            name: 'Hat, large',
            sku: 'HAT-L',
            offers: [offer('L', { name: undefined, sku: undefined, price: '20' })],
          },
        ],
      }),
    );
    expect(read.product?.offers).toEqual([
      { label: 'Hat, small', sku: 'HAT-S', amount: 1800, currency: 'GBP', available: true },
      { label: 'Hat, large', sku: 'HAT-L', amount: 2000, currency: 'GBP', available: true },
    ]);
  });

  it('takes the offers inside a range of offers, and the lowest price where there are none', () => {
    const inside = readPageProduct(
      page({
        '@type': 'Product',
        name: 'A',
        offers: { '@type': 'AggregateOffer', lowPrice: '5', offers: [offer('S')] },
      }),
    );
    expect(inside.product?.offers).toHaveLength(1);
    expect(inside.product?.offers[0]?.amount).toBe(1800);
    const range = readPageProduct(
      page({
        '@type': 'Product',
        name: 'A',
        offers: { '@type': 'AggregateOffer', lowPrice: '5.00', highPrice: '9.00', priceCurrency: 'USD' },
      }),
    );
    expect(range.product?.offers).toEqual([
      { label: null, sku: null, amount: 500, currency: 'USD', available: null },
    ]);
  });

  it('reads a price in the currency’s own smallest unit', () => {
    const yen = readPageProduct(
      page({ '@type': 'Product', name: 'A', offers: offer('S', { price: '1800', priceCurrency: 'JPY' }) }),
    );
    expect(yen.product?.offers[0]).toMatchObject({ amount: 1800, currency: 'JPY' });
    const nested = readPageProduct(
      page({
        '@type': 'Product',
        name: 'A',
        offers: { '@type': 'Offer', priceSpecification: { price: '12.34', priceCurrency: 'GBP' } },
      }),
    );
    expect(nested.product?.offers[0]).toMatchObject({ amount: 1234, currency: 'GBP' });
  });

  it('says what an assistant would miss', () => {
    const none = readPageProduct(page({ '@type': 'Product', name: 'A' }));
    expect(none.product?.offers).toEqual([]);
    expect(none.problems).toEqual(['The product has no offer, so no price and no availability can be read.']);

    const partial = readPageProduct(
      page({
        '@type': 'Product',
        name: 'A',
        offers: [
          offer('S', { price: '18,00' }),
          offer('M', { priceCurrency: undefined }),
          offer('L', { availability: undefined }),
          offer('XL'),
        ],
      }),
    );
    expect(partial.problems).toEqual([
      '1 of 4 offers has no price that can be read as a number.',
      '1 of 4 offers has no currency.',
      '1 of 4 offers does not say whether it is in stock.',
    ]);
    expect(partial.product?.offers.map((entry) => entry.amount)).toEqual([null, 1800, 1800, 1800]);
  });

  it('counts a block that is not JSON, and reads on', () => {
    const read = readPageProduct(
      page('{"@type": "Product", ', { '@type': 'Product', name: 'B', offers: offer('S') }),
    );
    expect(read).toMatchObject({ blocks: 2, unreadable: 1 });
    expect(read.product?.name).toBe('B');
  });

  it('finds no product on a page that has none', () => {
    expect(readPageProduct('<html><body>Hello</body></html>')).toEqual({
      blocks: 0,
      unreadable: 0,
      product: null,
      problems: [],
    });
    const other = `<script type="application/json">${JSON.stringify({ '@type': 'Product', name: 'A' })}</script>`;
    expect(readPageProduct(other)).toMatchObject({ blocks: 0, product: null });
    expect(readPageProduct(page({ '@type': 'WebSite', name: 'A' }))).toMatchObject({
      blocks: 1,
      product: null,
    });
  });

  it('reads the tag whatever its case, its quotes and its other attributes', () => {
    const html = `<SCRIPT id=a TYPE='application/ld+json; charset=utf-8' nonce="x">${JSON.stringify({
      '@type': 'Product',
      name: 'C',
      offers: offer('S'),
    })}</SCRIPT>`;
    expect(readPageProduct(html).product?.name).toBe('C');
  });

  it('is quick on a page written to be slow, and stops at its limits', () => {
    const started = performance.now();
    expect(readPageProduct('<script type="application/ld+json">'.repeat(60_000)).product).toBeNull();
    expect(readPageProduct(`<script ${'a '.repeat(500_000)}`).product).toBeNull();
    const deep = `${'{"@graph":['.repeat(5000)}{"@type":"Product","name":"deep"}${']}'.repeat(5000)}`;
    expect(readPageProduct(page(deep)).product).toBeNull();
    const many = readPageProduct(
      page({
        '@type': 'Product',
        name: 'Many',
        offers: Array.from({ length: 1000 }, (_, index) => offer(String(index))),
      }),
    );
    expect(many.product?.offers).toHaveLength(250);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('keeps a name from the page to a length a line can hold', () => {
    const read = readPageProduct(
      page({ '@type': 'Product', name: 'n'.repeat(5000), offers: offer('S', { name: 'o'.repeat(5000) }) }),
    );
    expect(read.product?.name).toHaveLength(200);
    expect(read.product?.offers[0]?.label).toHaveLength(200);
  });
});
