export interface Product {
  /** Numeric id, as a platform would have. Variant ids are `id + 1 + index of the size`. */
  id: number;
  handle: string;
  title: string;
  type: string;
  description: string;
  /** Price in pence. */
  price: number;
  sizes: string[];
  /** Fill colour of the product drawing. */
  colour: string;
  shape: 'top' | 'trousers' | 'cap';
  sku: string;
}

export const STORE_NAME = 'Calder Lane';

export const PRODUCTS: Product[] = [
  {
    id: 1000,
    handle: 'blue-cotton-t-shirt',
    title: 'Blue cotton t-shirt',
    type: 'T-shirts',
    description: 'A mid-weight crew-neck t-shirt in washed blue cotton. Regular fit.',
    price: 1800,
    sizes: ['S', 'M', 'L'],
    colour: '#2f6fb7',
    shape: 'top',
    sku: 'BCT',
  },
  {
    id: 1100,
    handle: 'white-linen-shirt',
    title: 'White linen shirt',
    type: 'Shirts',
    description: 'A loose long-sleeved shirt in soft white linen with a button-down collar.',
    price: 4200,
    sizes: ['S', 'M', 'L'],
    colour: '#f1eee6',
    shape: 'top',
    sku: 'WLS',
  },
  {
    id: 1200,
    handle: 'grey-wool-jumper',
    title: 'Grey wool jumper',
    type: 'Knitwear',
    description: 'A warm ribbed jumper in grey lambswool. Slightly oversized.',
    price: 5500,
    sizes: ['S', 'M', 'L'],
    colour: '#8a8f94',
    shape: 'top',
    sku: 'GWJ',
  },
  {
    id: 1300,
    handle: 'green-rain-jacket',
    title: 'Green rain jacket',
    type: 'Jackets',
    description: 'A lightweight waterproof jacket in forest green with a packable hood.',
    price: 7500,
    sizes: ['S', 'M', 'L'],
    colour: '#2f6b4f',
    shape: 'top',
    sku: 'GRJ',
  },
  {
    id: 1400,
    handle: 'black-denim-jeans',
    title: 'Black denim jeans',
    type: 'Trousers',
    description: 'Straight-leg jeans in black stretch denim.',
    price: 4800,
    sizes: ['30', '32', '34'],
    colour: '#23262b',
    shape: 'trousers',
    sku: 'BDJ',
  },
  {
    id: 1500,
    handle: 'red-canvas-cap',
    title: 'Red canvas cap',
    type: 'Accessories',
    description: 'A six-panel cap in brick-red canvas with an adjustable strap.',
    price: 1400,
    sizes: ['One size'],
    colour: '#a8402f',
    shape: 'cap',
    sku: 'RCC',
  },
];

export function findProduct(handle: string): Product | undefined {
  return PRODUCTS.find((product) => product.handle === handle);
}

export function variantId(product: Product, size: string): number {
  return product.id + 1 + Math.max(0, product.sizes.indexOf(size));
}

/** The stock code of one size, such as `BCT-M`. */
export function variantSku(product: Product, size: string): string {
  return `${product.sku}-${size.replace(/\s+/g, '').toUpperCase()}`;
}

/** Case-insensitive search over title, type and description. An empty query returns everything. */
export function searchProducts(query: string): Product[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return PRODUCTS;
  return PRODUCTS.filter((product) => {
    const haystack = `${product.title} ${product.type} ${product.description}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

/** "£18.00" */
export function formatPrice(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}
