/**
 * What a field is for, when a journey stops before checkout. Pure: no browser.
 *
 * Such a journey has no customer details to give, so the harness enters none. Typing is allowed
 * into three kinds of field only: a search box, a quantity, and a product option. Everything else
 * is refused, and so is anything that cannot be told apart from it. The decision reads what the
 * field is (its type, role, autocomplete and the form it sits in), never the language of its label.
 */

/** What the page reports about a field. Every value is lower-case; a missing one is the empty string. */
export interface FieldFacts {
  /** The `type` of an input, or `textarea`, or `editable` for an editable element. */
  type: string;
  role: string;
  autocomplete: string;
  inputmode: string;
  /** Inside a search landmark: `role="search"` or a `<search>` element. */
  inSearch: boolean;
  /** The method of the form the field is in, or the empty string if it is in none. */
  formMethod: string;
  /** How many fields a person can type into the form has. */
  formFields: number;
  /** The form asks for contact details, an address, a password or a card. */
  formHasContact: boolean;
  /** The form adds a product to the basket. */
  inProductForm: boolean;
}

export type TypingPurpose = 'search' | 'quantity' | 'option';

const CONTACT_TYPES = new Set(['email', 'tel', 'password', 'url', 'date', 'datetime-local', 'month', 'file']);

/**
 * Autocomplete tokens that name something about a person, a place or a payment. `on`, `off` and
 * section or hint tokens say nothing about what the field is for.
 */
const CONTACT_TOKEN =
  /(?:^|\s)(?:name|honorific-prefix|given-name|additional-name|family-name|honorific-suffix|nickname|email|username|new-password|current-password|one-time-code|organization-title|organization|street-address|address-line[123]|address-level[1234]|country|country-name|postal-code|cc-[a-z-]+|transaction-[a-z-]+|bday(?:-[a-z]+)?|sex|tel(?:-[a-z-]+)?|impp|url|photo)(?:\s|$)/;

/** What a run's record holds in place of text typed into a secret field. */
export const HIDDEN_TEXT = '(hidden)';

/** Autocomplete tokens for what only its owner should know: a password, a one-time code, a card. */
const SECRET_TOKEN =
  /(?:^|\s)(?:new-password|current-password|one-time-code|cc-number|cc-csc|cc-exp|cc-exp-month|cc-exp-year)(?=\s|$)/;

/**
 * True for a field whose contents are a secret: a password field, or one whose autocomplete says
 * it takes a password, a one-time code or a payment card's details. What is typed into one is
 * entered on the page and left out of the run's record, so no result, trace, report or terminal
 * line shows it.
 */
export function isSecretField(field: Pick<FieldFacts, 'type' | 'autocomplete'>): boolean {
  return field.type === 'password' || SECRET_TOKEN.test(field.autocomplete.toLowerCase());
}

/** Names a person gives a field that takes a password, a code or a card's details. */
const SECRET_NAME =
  /pass(?:word|phrase|code)|\bpin\b|\botp\b|one[- ]time|(?:verification|security|access) code|\bcv[vc]\b|\bcsc\b|card number|expir/i;

/**
 * True when the name a script gave a field speaks of a password, a code or a card. This is all
 * there is to go by when no field of that name is on the page: there is no markup to read.
 */
export function isSecretName(name: string): boolean {
  return SECRET_NAME.test(name);
}

/** True when an autocomplete value names contact, address or payment details. */
export function isContactAutocomplete(autocomplete: string): boolean {
  return CONTACT_TOKEN.test(autocomplete.toLowerCase());
}

/**
 * What a field may be typed into for, on a journey that stops before checkout, or null if typing
 * into it is refused. When the facts do not settle it, the answer is null.
 */
export function typingPurpose(field: FieldFacts): TypingPurpose | null {
  if (CONTACT_TYPES.has(field.type)) return null;
  if (isContactAutocomplete(field.autocomplete)) return null;
  if (field.formHasContact) return null;

  if (field.type === 'search' || field.role === 'searchbox' || field.inSearch) return 'search';
  if (field.type === 'number' || field.role === 'spinbutton') return 'quantity';
  // The form that adds a product to the basket: an engraving, a gift message, a quantity typed as text.
  if (field.inProductForm) return field.inputmode === 'numeric' ? 'quantity' : 'option';
  // A form that is sent as a read and holds one or two fields is a search or a filter. A form sent
  // any other way, or a field in no form at all, could be anything.
  if (field.formMethod === 'get' && field.formFields <= 2) return 'search';
  return null;
}

/** A quantity is a small whole number. Anything else typed into a quantity field is refused. */
export function isQuantity(text: string): boolean {
  return /^\d{1,4}$/.test(text.trim());
}
