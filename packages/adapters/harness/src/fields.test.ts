import { describe, expect, test } from 'vitest';
import {
  type FieldFacts,
  isContactAutocomplete,
  isQuantity,
  isSecretField,
  isSecretName,
  typingPurpose,
} from './fields.ts';

const field = (over: Partial<FieldFacts> = {}): FieldFacts => ({
  type: 'text',
  role: 'textbox',
  autocomplete: '',
  inputmode: '',
  inSearch: false,
  formMethod: 'post',
  formFields: 6,
  formHasContact: false,
  inProductForm: false,
  ...over,
});

describe('typingPurpose', () => {
  test.each([
    ['an input of type search', field({ type: 'search' })],
    ['a search box by role', field({ role: 'searchbox' })],
    ['a field inside a search landmark', field({ inSearch: true })],
    ['the one field of a form that is sent as a read', field({ formMethod: 'get', formFields: 1 })],
    ['a search with a category filter beside it', field({ formMethod: 'get', formFields: 2 })],
  ])('%s is a search box', (_name, facts) => {
    expect(typingPurpose(facts)).toBe('search');
  });

  test.each([
    ['an input of type number', field({ type: 'number', role: 'spinbutton' })],
    ['a spin button by role', field({ role: 'spinbutton' })],
    [
      'a numeric field in the form that adds to the basket',
      field({ inProductForm: true, inputmode: 'numeric' }),
    ],
  ])('%s is a quantity', (_name, facts) => {
    expect(typingPurpose(facts)).toBe('quantity');
  });

  test('a text field in the form that adds a product to the basket is a product option', () => {
    expect(typingPurpose(field({ inProductForm: true }))).toBe('option');
    expect(typingPurpose(field({ inProductForm: true, type: 'textarea' }))).toBe('option');
  });

  test.each([
    ['an email field', field({ type: 'email' })],
    ['a telephone field', field({ type: 'tel' })],
    ['a password field', field({ type: 'password' })],
    ['a field that asks for a name', field({ autocomplete: 'name' })],
    ['a field that asks for a street', field({ autocomplete: 'shipping street-address' })],
    ['a field that asks for a postcode', field({ autocomplete: 'section-a billing postal-code' })],
    ['a field that asks for a card number', field({ autocomplete: 'cc-number' })],
    ['a plain field in a form that is posted', field()],
    ['a plain field in no form at all', field({ formMethod: '', formFields: 0 })],
    ['a plain field in a long form sent as a read', field({ formMethod: 'get', formFields: 5 })],
    ['a text area in a form that is posted', field({ type: 'textarea' })],
    ['an editable element', field({ type: 'editable', formMethod: '' })],
    // What a field is called says nothing: only what it is.
    ['a search box in a form that also asks for an email', field({ type: 'search', formHasContact: true })],
    ['a number field that asks for a postcode', field({ type: 'number', autocomplete: 'postal-code' })],
    [
      'a field in a product form that asks for an email',
      field({ inProductForm: true, autocomplete: 'email' }),
    ],
    [
      'a field in a product form that also holds an address',
      field({ inProductForm: true, formHasContact: true }),
    ],
  ])('%s is refused', (_name, facts) => {
    expect(typingPurpose(facts)).toBeNull();
  });
});

describe('isContactAutocomplete', () => {
  test('recognises the tokens for a person, a place and a payment, with a section or a hint in front', () => {
    for (const value of [
      'name',
      'given-name',
      'family-name',
      'email',
      'tel',
      'tel-national',
      'street-address',
      'address-line1',
      'address-level2',
      'postal-code',
      'country',
      'cc-number',
      'cc-exp',
      'cc-csc',
      'shipping postal-code',
      'section-blue billing address-line1',
      'NEW-PASSWORD',
      'organization',
      'bday',
    ]) {
      expect(isContactAutocomplete(value), value).toBe(true);
    }
  });

  test('says nothing about a field that only switches completion on or off', () => {
    for (const value of ['', 'on', 'off', 'nope', 'language', 'section-search']) {
      expect(isContactAutocomplete(value), value).toBe(false);
    }
  });
});

describe('isSecretField', () => {
  test('a password, a one-time code and a card are secrets, whatever the field looks like', () => {
    for (const facts of [
      field({ type: 'password' }),
      field({ autocomplete: 'current-password' }),
      field({ autocomplete: 'NEW-PASSWORD' }),
      field({ autocomplete: 'one-time-code', inputmode: 'numeric' }),
      field({ autocomplete: 'cc-number' }),
      field({ autocomplete: 'section-pay billing cc-csc' }),
      field({ autocomplete: 'cc-exp' }),
      field({ autocomplete: 'cc-exp-month' }),
    ]) {
      expect(isSecretField(facts), `${facts.type} ${facts.autocomplete}`).toBe(true);
    }
  });

  test('a name, an address, an email and a search are not: the record keeps what was typed', () => {
    for (const facts of [
      field(),
      field({ type: 'email', autocomplete: 'username' }),
      field({ autocomplete: 'street-address' }),
      field({ autocomplete: 'cc-name' }),
      field({ type: 'search' }),
      field({ autocomplete: 'off' }),
    ]) {
      expect(isSecretField(facts), `${facts.type} ${facts.autocomplete}`).toBe(false);
    }
  });
});

describe('isSecretName', () => {
  test('a name that speaks of a password, a code or a card is a secret', () => {
    for (const name of [
      'Password',
      'Confirm password',
      'Passphrase',
      'Passcode',
      'PIN',
      'OTP',
      'One-time code',
      'Verification code',
      'Security code',
      'CVV',
      'CVC',
      'Card number',
      'Expiry date (MM/YY)',
      'Expiration',
    ]) {
      expect(isSecretName(name), name).toBe(true);
    }
  });

  test('an everyday name is not', () => {
    for (const name of [
      'Full name',
      'Email',
      'Search',
      'Postcode',
      'Discount code',
      'Gift message',
      'Shipping',
      'Spinner',
    ]) {
      expect(isSecretName(name), name).toBe(false);
    }
  });
});

describe('isQuantity', () => {
  test('a quantity is a small whole number and nothing else', () => {
    for (const text of ['1', '12', ' 3 ', '9999']) expect(isQuantity(text), text).toBe(true);
    for (const text of ['', '1.5', '-1', '12345', 'two', '1 Test Street', '4242 4242']) {
      expect(isQuantity(text), text).toBe(false);
    }
  });
});
