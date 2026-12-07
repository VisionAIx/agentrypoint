import { describe, expect, test } from 'vitest';
import { detectStep, looksLikePayControl, reachedStop, stepFromUrl, stopsBeforeCheckout } from './steps.ts';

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

describe('recognising a step without relying on English', () => {
  const none = { cardFields: 0, paymentFrames: 0 };

  test.each([
    ['https://shop.example/kasse', 'checkout'],
    ['https://shop.example/de/zur-kasse', 'checkout'],
    ['https://shop.example/commande', 'checkout'],
    ['https://shop.example/finalizar-compra', 'checkout'],
    ['https://shop.example/cassa', 'checkout'],
    ['https://shop.example/afrekenen', 'checkout'],
    ['https://shop.example/zam%C3%B3wienie', 'checkout'],
    ['https://shop.example/order', 'checkout'],
    ['https://shop.example/fr/order', 'checkout'],
    ['https://shop.example/kasse/zahlung', 'payment'],
    ['https://shop.example/commande/paiement', 'payment'],
    ['https://shop.example/paiement', 'payment'],
    ['https://shop.example/zahlung', 'payment'],
    ['https://shop.example/warenkorb', 'basket'],
    ['https://shop.example/panier', 'basket'],
    ['https://shop.example/carrito', 'basket'],
    ['https://shop.example/winkelwagen', 'basket'],
    ['https://shop.example/koszyk', 'basket'],
    ['https://shop.example/checkout/cart', 'basket'],
  ])('%s is the %s step', (address, step) => {
    expect(stepFromUrl(address)).toBe(step);
  });

  test.each([
    'https://shop.example/order/12345',
    'https://shop.example/orders',
    'https://shop.example/account/order-history',
    'https://shop.example/products/pay-as-you-go-sim',
    'https://shop.example/collections/kassetten',
    'https://shop.example/pay',
  ])('%s is not a step', (address) => {
    expect(stepFromUrl(address)).toBeNull();
  });

  // The words for "order" are also the words for an order of the past. An account page, or an
  // order's own page, is not a checkout: reading it as one would end a run that stops before checkout.
  // But an account word after the checkout word is a step of the checkout (signing in, the customer's
  // details), and paying for an order already placed is a payment step: the address is what tells
  // the guard a page is paying before the page has been looked at.
  test.each([
    // An account page or a past order. German:
    ['https://shop.example/mein-konto/bestellung/123', null],
    ['https://shop.example/kundenkonto/bestellung', null],
    ['https://shop.example/de/bestellung/100045678', null],
    // French
    ['https://shop.example/mon-compte/commande/123', null],
    ['https://shop.example/compte/commande', null],
    ['https://shop.example/commande/FR-2024-00123', null],
    // Spanish
    ['https://shop.example/mi-cuenta/pedido/123', null],
    ['https://shop.example/cuenta/pedido', null],
    ['https://shop.example/pedido/123456', null],
    // Portuguese
    ['https://shop.example/minha-conta/pedido/123', null],
    ['https://shop.example/conta/encomenda/77', null],
    // Italian
    ['https://shop.example/il-mio-account/ordine/123', null],
    ['https://shop.example/account/ordine', null],
    ['https://shop.example/ordine/000123', null],
    // Dutch
    ['https://shop.example/mijn-account/bestelling/123', null],
    ['https://shop.example/mijn/bestelling', null],
    // English: an account's saved payment methods are not a payment step either
    ['https://shop.example/my-account/payment', null],
    ['https://shop.example/account/checkout', null],
    ['https://shop.example/account/order/edit/0190a1b2c3d4e5f6', null],

    // Still a step. An account word after the checkout word: Spryker's first checkout step, a
    // checkout's sign-in step.
    ['https://shop.example/checkout/customer', 'checkout'],
    ['https://shop.example/checkout/account', 'checkout'],
    // OroCommerce's storefront checkout lives under /customer.
    ['https://shop.example/customer/checkout/5', 'checkout'],
    ['https://shop.example/customer/checkout/payment', 'payment'],
    // Paying for an order already placed.
    ['https://shop.example/pedido/123456/pago', 'payment'],
    ['https://shop.example/bestellung/12345/zahlung', 'payment'],
    ['https://shop.example/commande/100234/paiement', 'payment'],
    ['https://shop.example/my-account/order-pay/123/', 'payment'],
    ['https://shop.example/checkout/order-pay/123/?pay_for_order=true&key=wc_order_abc', 'payment'],
    ['https://shop.example/kasse/order-pay/4567/', 'payment'],
    // The checkout words on their own, and with a step after them.
    ['https://shop.example/bestellung', 'checkout'],
    ['https://shop.example/kasse/bestellung', 'checkout'],
    ['https://shop.example/de/kasse/bestellung/zahlung', 'payment'],
    ['https://shop.example/de/bestellung/versand', 'checkout'],
    ['https://shop.example/bestellung/schritt-2', 'checkout'],
    ['https://shop.example/commande', 'checkout'],
    ['https://shop.example/commande/etape-2', 'checkout'],
    ['https://shop.example/pedido', 'checkout'],
    ['https://shop.example/pedido/pago', 'payment'],
    ['https://shop.example/ordine', 'checkout'],
    ['https://shop.example/bestelling', 'checkout'],
    ['https://shop.example/checkout/address', 'checkout'],
    ['https://shop.example/en/checkout/payment', 'payment'],
    // A checkout's own token is not an order number: it follows "checkouts", not a word for an order.
    ['https://shop.example/checkouts/c/a1b2c3d4e5f6/information', 'checkout'],
    ['https://shop.example/12345678/checkouts/a1b2c3d4e5f6789', 'checkout'],
    ['https://shop.example/checkout/order-pay/123/', 'payment'],
  ] as const)('%s is read as %s', (address, step) => {
    expect(stepFromUrl(address)).toBe(step);
  });

  test('a page that offers a choice of payment method is the payment step, whatever its address', () => {
    expect(detectStep('https://shop.example/schritt-3', { ...none, paymentMethods: 2 })).toBe('payment');
  });

  test("a page that shows a platform's place-order control is the payment step", () => {
    expect(detectStep('https://shop.example/tilaus-vahvistus', { ...none, placeOrderControls: 1 })).toBe(
      'payment',
    );
  });

  test('a page that asks for an address is a checkout, whatever its address', () => {
    expect(detectStep('https://shop.example/schritt-2', { ...none, addressFields: 2 })).toBe('checkout');
    // One such field is not enough: a newsletter box asks for an email and a shop finder for a postcode.
    expect(detectStep('https://shop.example/schritt-2', { ...none, addressFields: 1 })).toBeNull();
  });

  test('a page whose form is sent to a checkout address is a checkout', () => {
    expect(detectStep('https://shop.example/mein-einkauf', { ...none, checkoutForms: 1 })).toBe('checkout');
  });

  test('payment outranks checkout, and what the page shows outranks its address', () => {
    expect(detectStep('https://shop.example/cart', { ...none, paymentMethods: 1, addressFields: 4 })).toBe(
      'payment',
    );
    expect(detectStep('https://shop.example/cart', { ...none, addressFields: 3 })).toBe('checkout');
    expect(detectStep('https://shop.example/cart', none)).toBe('basket');
  });

  test.each([
    'Commander',
    'Bestellen',
    'Jetzt bestellen',
    'Kauf abschließen',
    'Kauf abschliessen',
    'Bestellung abschicken',
    'Valider la commande',
    'Confirmer ma commande',
    'Finalizar compra',
    'Confirmar pedido',
    'Conferma ordine',
    "Invia l'ordine",
    'Bestelling plaatsen',
    'Slutför köp',
    'Gennemfør køb',
    'Kupuję i płacę',
    'Zamawiam',
  ])('"%s" is a control that would place an order', (name) => {
    expect(looksLikePayControl(name)).toBe(true);
  });

  test.each([
    'Commandes précédentes',
    'Bestellübersicht',
    'Kaufberatung',
    'Comprar más tarde',
    'Paiement sécurisé',
  ])('"%s" is not', (name) => {
    expect(looksLikePayControl(name)).toBe(false);
  });

  test('a journey that stops at the basket or the checkout is one that enters no customer details', () => {
    expect(stopsBeforeCheckout('basket')).toBe(true);
    expect(stopsBeforeCheckout('checkout')).toBe(true);
    expect(stopsBeforeCheckout('payment')).toBe(false);
    expect(stopsBeforeCheckout(null)).toBe(false);
  });
});
