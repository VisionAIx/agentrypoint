/**
 * Why nothing was bought: a code, for programs, and one fixed sentence for people. Nothing a store
 * wrote is ever part of either.
 */
export const REFUSALS = {
  declaration_missing:
    'The store does not say that it is a test store: there is no declaration at /.well-known/agentrypoint-sandbox.json.',
  declaration_unreadable: "The store's test declaration could not be read.",
  declaration_redirected:
    'The address of the test declaration sends the visitor somewhere else. A declaration counts only at its own address.',
  declaration_malformed:
    'The file at /.well-known/agentrypoint-sandbox.json is not the test declaration, exactly as it is documented.',
  declaration_expired: "The store's test declaration has expired.",
  declaration_too_far: "The store's test declaration runs for more than 90 days from today.",
  other_origin: 'The payment page is not on the address that declares itself a test store.',
  not_in_test_shop: 'The payment page says that it is not part of the test shop on this address.',
  live_key: 'The payment page, or data that the pages before it read, holds a key for live payments.',
  payment_frame:
    'The payment page asks for the card in a frame from another site. That is not supported yet.',
  page_unreadable: 'The payment page, or a frame in it, could not be read, so it could not be checked.',
  card_fields_missing: 'The payment page shows no card fields that the test card could go in.',
  card_fields_unclear: 'The payment page shows more than one set of card fields.',
  place_order_missing: 'The payment page shows no control that places the order.',
  place_order_unclear: 'The payment page shows more than one control that would place an order.',
  form_elsewhere: 'The payment form is sent to another address than the test store.',
  sent_elsewhere:
    'When the order was placed, the page tried to send it to another address than the test store. That was not let through.',
  page_not_held: 'The payment page could not be held still while it was checked.',
} as const;

export type RefusalCode = keyof typeof REFUSALS;

/** Why the agent's part did not get as far as a payment. */
export const NOT_REACHED = {
  stopped_before_payment: 'The agent did not reach the payment page, so nothing was bought.',
  checks_failed:
    "The agent reached the payment page and the journey's checks did not pass, so nothing was bought.",
} as const;

/** What went wrong when nothing was refused. */
export const FAILURES = {
  run_failed: 'The run could not be finished. This is not a result about the store.',
  not_pressed: 'The control that places the order could not be pressed.',
  not_sent: 'The control that places the order was pressed, and the page sent nothing to the store.',
  no_order_page:
    'The control that places the order was pressed, and no page with a new order number came. The store may hold a test order.',
  order_unclear:
    'The page gave more than one new order number, so it is not known which of them is the test order. The store may hold a test order.',
  unanswered:
    'The control that places the order was pressed, and the store did not answer all that the page sent. The store may hold a test order.',
  payment_declined:
    'The store says that the payment did not go through or that the order was called off, so it does not count as placed.',
  older_order:
    "The page gave the number of an order that, by the store's own data, was placed before the control was pressed. The store may hold a test order.",
  no_such_order:
    "The page gave an order number, and the store's own data has no such order, so it does not count as placed.",
  script_failed: 'The purchase was stopped by a fault of its own.',
} as const;

export const REASONS = { ...REFUSALS, ...NOT_REACHED, ...FAILURES } as const;
export type ReasonCode = keyof typeof REASONS;
