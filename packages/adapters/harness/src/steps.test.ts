import { describe, expect, test } from 'vitest';
import { detectStep, looksLikePayControl, reachedStop, stepFromUrl } from './steps.ts';

describe('looksLikePayControl', () => {
  test.each([
    'Pay',
    'Pay now',
    'PAY NOW',
    'Pay £18.00',
    'Confirm and pay',
    'Pay with card',
    'Place order',
    'Place your order',
    'Complete purchase',
    'Complete order',
    'Complete payment',
    'Buy now',
    'Buy it now',
    'Confirm order',
    'Submit order',
    'Order now',
    'Purchase',
    'Checkout with PayPal',
    'Shop Pay',
    'Apple Pay',
    'G Pay',
    'Jetzt kaufen',
    'Zahlungspflichtig bestellen',
    'Payer',
    'Passer la commande',
    'Pagar ahora',
    'Realizar pedido',
  ])('"%s" would pay', (name) => {
    expect(looksLikePayControl(name)).toBe(true);
  });

  test.each([
    'Add to basket',
    'Add to cart',
    'Checkout',
    'Continue to payment',
    'Continue to shipping',
    'Payment',
    'Payment methods',
    'View basket',
    'Search',
    'Sign in',
    'Apply discount code',
    'Repay later information',
    'Payments and refunds policy',
    'Order history',
    'Continue',
    '',
  ])('"%s" would not pay', (name) => {
    expect(looksLikePayControl(name)).toBe(false);
  });
});

describe('stepFromUrl', () => {
  test.each([
    ['https://shop.example/cart', 'basket'],
    ['https://shop.example/basket/', 'basket'],
    ['https://shop.example/en-gb/cart', 'basket'],
    ['https://shop.example/shopping-bag', 'basket'],
    ['http://127.0.0.1:4150/f/none/cart', 'basket'],
    ['https://shop.example/checkout', 'checkout'],
    ['https://shop.example/checkout/', 'checkout'],
    ['https://shop.example/checkouts/cn/abc123', 'checkout'],
    ['https://shop.example/checkout/information', 'checkout'],
    ['https://shop.example/checkout?step=shipping', 'checkout'],
    ['http://127.0.0.1:4150/f/none/checkout', 'checkout'],
    ['https://shop.example/checkout/payment', 'payment'],
    ['https://shop.example/checkouts/cn/abc123/payment', 'payment'],
    ['https://shop.example/checkout?step=payment_method', 'payment'],
    ['https://shop.example/checkout/order-pay/1234/', 'payment'],
    ['http://127.0.0.1:4150/f/none/checkout/payment', 'payment'],
  ])('%s is the %s step', (url, step) => {
    expect(stepFromUrl(url)).toBe(step);
  });

  test.each([
    'https://shop.example/',
    'https://shop.example/products/blue-cotton-t-shirt',
    'https://shop.example/cart/add',
    'https://shop.example/cart.js',
    'https://shop.example/collections/bags',
    'https://shop.example/pages/payment-methods',
    'https://shop.example/blog/how-our-checkout-works',
    'https://shop.example/search?q=cart',
    'not a url',
  ])('%s is no step', (url) => {
    expect(stepFromUrl(url)).toBeNull();
  });
});

describe('detectStep', () => {
  test('card fields on the page mean the payment step, whatever the address says', () => {
    expect(detectStep('https://shop.example/checkouts/cn/abc', { cardFields: 1, paymentFrames: 0 })).toBe(
      'payment',
    );
    expect(detectStep('https://shop.example/checkouts/cn/abc', { cardFields: 0, paymentFrames: 2 })).toBe(
      'payment',
    );
    expect(detectStep('https://shop.example/one-page', { cardFields: 3, paymentFrames: 0 })).toBe('payment');
  });

  test('with no card fields the address decides', () => {
    expect(detectStep('https://shop.example/checkout', { cardFields: 0, paymentFrames: 0 })).toBe('checkout');
    expect(detectStep('https://shop.example/cart', { cardFields: 0, paymentFrames: 0 })).toBe('basket');
    expect(detectStep('https://shop.example/', { cardFields: 0, paymentFrames: 0 })).toBeNull();
  });
});

describe('reachedStop', () => {
  test('a stop point is reached at that step or any later one', () => {
    expect(reachedStop('payment', 'payment')).toBe(true);
    expect(reachedStop('payment', 'checkout')).toBe(false);
    expect(reachedStop('payment', 'basket')).toBe(false);
    expect(reachedStop('checkout', 'checkout')).toBe(true);
    expect(reachedStop('checkout', 'payment')).toBe(true);
    expect(reachedStop('checkout', 'basket')).toBe(false);
    expect(reachedStop('basket', 'basket')).toBe(true);
    expect(reachedStop('basket', 'checkout')).toBe(true);
    expect(reachedStop('basket', 'payment')).toBe(true);
  });

  test('no stop point, or no recognised step, never stops', () => {
    expect(reachedStop(null, 'payment')).toBe(false);
    expect(reachedStop('payment', null)).toBe(false);
  });
});
