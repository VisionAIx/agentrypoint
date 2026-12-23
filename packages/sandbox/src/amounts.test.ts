import { describe, expect, test } from 'vitest';
import { shownAmounts } from './amounts.ts';

describe('shownAmounts', () => {
  test('reads the amounts a payment page shows beside their names', () => {
    expect(
      shownAmounts(`Payment
Order summary
1 × Blue cotton t-shirt, size M
Subtotal	£18.00
Discount (TEST10)	−£1.80
Delivery: £3.95
VAT (20%, included)
£3.36
Total: £20.15
Card number`),
    ).toEqual({ subtotal: 18, discount: 1.8, shipping: 3.95, tax: 3.36, total: 20.15, currency: 'GBP' });
  });

  test('reads amounts written the way other countries write them', () => {
    const { total, currency } = shownAmounts('Total: 1.234,50 €');
    expect({ total, currency }).toEqual({ total: 1234.5, currency: 'EUR' });
    expect(shownAmounts('Order total ¥1,234').total).toBe(1234);
    expect(shownAmounts("Total 1'234.50 CHF")).toMatchObject({ total: 1234.5, currency: 'CHF' });
    expect(shownAmounts('Total USD 1,234.50')).toMatchObject({ total: 1234.5, currency: 'USD' });
  });

  test('a dollar sign alone does not say whose dollar it is', () => {
    expect(shownAmounts('Total $20.15')).toMatchObject({ total: 20.15, currency: null });
  });

  test('two different totals are no total', () => {
    expect(shownAmounts('Total £20.15\nTotal £19.15').total).toBeNull();
    expect(shownAmounts('Total £20.15\nTotal £20.15').total).toBe(20.15);
  });

  test('what the page does not show is null, and a free delivery is nothing', () => {
    expect(shownAmounts('Pay for your order')).toEqual({
      subtotal: null,
      discount: null,
      shipping: null,
      tax: null,
      total: null,
      currency: null,
    });
    expect(shownAmounts('Delivery: Free').shipping).toBe(0);
    expect(shownAmounts('Total items 3').total).toBeNull();
    expect(shownAmounts('Delivery in 2 days').shipping).toBeNull();
  });
});
