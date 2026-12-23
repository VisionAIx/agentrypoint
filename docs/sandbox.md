# Sandbox purchase

`agentrypoint run` tests a store as far as its payment page and refuses every action it recognises
that would pay or place an order. What happens after the payment page (the order, its tax, its
discount, the stock and the webhooks) it cannot see.

`agentrypoint sandbox` goes one step further on a **test copy** of your store. It places one test
order and compares the order with what the shopper was shown and with what you expect. It is a
separate command with [a file of its own](#the-file), and it refuses a file that was written for
`run`. No option of `run` and no setting leads to it.

It is not in version 0.1.0. Until the next release, run it from
[a copy of the repository](../README.md#develop), where `agentrypoint` is
`node packages/cli/src/bin.ts`.

Use it only on a test copy of your own store, one whose payments are in test mode. It runs on your
own machine or in your own build.

## What happens

1. The command asks the store for its [declaration](#the-declaration). Without a good one, nothing
   is opened.
2. The agent makes the journey once, under the same rules as in any run, and stops at the payment
   page. If it does not get there, or the journey's checks do not pass, nothing is bought.
3. The agent is finished. No model is asked anything from here on.
4. A fixed script looks at the payment page, types the published test card `4242 4242 4242 4242`,
   asks for the declaration again and looks at the page again.
5. It presses the control that places the order, once. It never presses it again.
6. It waits until the store has answered what the page sent and a new order number stands on the page.
   One that was there before the press does not count, and two different ones are not told apart.
7. It asks the store for the order's data and compares. The data decides: an order that the store
   does not know, says was not paid for, or says was placed before the press, does not count as placed.

The page is held the whole time. While the script looks at it and types the card, it can send
nothing at all, not even ask for a site's address by its name, and every connection it had is
closed. After the press it can send only to the address that made the declaration, until the script
is done.

The shopper is made up, and always the same: Test Shopper, `shopper@example.com`, 1 Test Street,
Testford, TE5 7ER. A model is told these details. A file is refused when its goal, a script or a
check has an email address that is not a plain one at `example.com`.

## The declaration

The store says that it is a test store in a file at `/.well-known/agentrypoint-sandbox.json`:

```json
{
  "agentrypoint_sandbox": 1,
  "environment": "test",
  "payments": "test",
  "expires": "2027-02-01",
  "order_url": "/.well-known/agentrypoint-sandbox/orders/{order}"
}
```

| Field                  | What it must be                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------ |
| `agentrypoint_sandbox` | The number `1`.                                                                      |
| `environment`          | `test`.                                                                              |
| `payments`             | `test`.                                                                              |
| `expires`              | The last day it counts, in UTC. No more than 90 days from today.                     |
| `order_url`            | A path on the same address, with `{order}` once, where the number of the order goes. |

All five fields are needed and no other is allowed. The file must be at that address itself: a
redirect is refused. It counts for one address only, which is the scheme, the host and the port of
the journey's `site`.

**Never put this file on a live store.** Make it part of the test copy's own settings, so that it is
not copied along when the store goes live. It runs out so that a forgotten one stops counting.

If one address serves a test shop and other pages too, a payment page can say that it is not part of
the test shop. It is then refused, whatever the declaration says:

```html
<meta name="agentrypoint-sandbox" content="none">
```

## The order's data

At `order_url` the test store gives its own record of the order, as JSON. For an order it does not
have, it answers with 404:

```json
{
  "order": "TEST-1001",
  "status": "paid",
  "placed_at": "2027-01-15T09:30:00Z",
  "currency": "GBP",
  "discount_code": "TEST10",
  "lines": [{ "title": "Blue cotton t-shirt, size M", "quantity": 1 }],
  "subtotal": 18.0,
  "discount": 1.8,
  "shipping": 3.95,
  "tax": 3.36,
  "total": 20.15,
  "stock": [{ "title": "Blue cotton t-shirt, size M", "before": 12, "after": 11 }],
  "webhooks": [{ "topic": "order.created", "delivered": true }, { "topic": "order.paid", "delivered": true }]
}
```

`order` must be the number that was asked for. Data without it says nothing about this order and is
not used. Two more fields are needed for a purchase to pass:

- `status` must say that the order was paid for: `paid`, `authorized`, `captured`, `settled`,
  `succeeded`, `successful`, `complete`, `completed`, or `processing`, which is WooCommerce's word for
  it.
- `placed_at` is when the order was placed, with its offset from UTC (`Z` or `+01:00`). It tells the new
  order from an older one that the page may name. The store's clock may be up to a minute behind.

Every other field may be left out. What is left out, or cannot be read, is reported as not checked
and never as wrong. Leave out the customer: the command has no use for it and does not keep
it.

Amounts are in the currency's main unit: `20.15` is £20.15. `discount` is what was taken off. A
`status` such as `failed`, `declined`, `cancelled` or `unpaid` means that there is no order. With any
other word, such as `pending`, the order is `placed` and does not pass.

A store delivers its webhooks a moment after the order, so the data is read again for up to ten
seconds while the order, its payment or something the file expects is not there yet.

## The file

A sandbox file is a [journey file](journey-format.md) with one more field, `expect`. The field must
be there, even when it is empty (`expect: {}`). It tells the two kinds of file apart: `sandbox`
refuses a file without it, and `run` and `validate` refuse a file with it.

```yaml
name: test-order
site: https://test.your-store.example/
goal: Add a blue t-shirt in size M to the basket, use the code TEST10 and reach the payment page.
stop_before: payment

agents:
  - harness: playwright

success:
  - basket_has: { text: "blue", size: "M" }

expect:
  discount_code: TEST10
  total: 20.15
  currency: GBP
  stock_change: -1
  webhooks: [order.created, order.paid]
```

`stop_before` must be `payment`, which is the default, and `mode` must be `standard`. The journey is
made once, whatever `runs` says. There is no field for a card or a person.

| Field in `expect`                                  | What it is compared with                                                     |
| -------------------------------------------------- | ---------------------------------------------------------------------------- |
| `discount_code`                                    | The code the order was placed with. Capitals do not matter.                  |
| `subtotal`, `discount`, `shipping`, `tax`, `total` | The amount in the order's data.                                              |
| `currency`                                         | The currency in the order's data, as three letters.                          |
| `stock_change`                                     | What the order did to the stock of everything in it: `-1` for one item sold. |
| `webhooks`                                         | The webhooks that must have been delivered. Others may have been too.        |

Each of them can be left out. The amounts and the currency are also compared with what the payment
page showed the shopper, whether the file names them or not.

Run it with:

```
agentrypoint sandbox order.yaml
```

The options are in the [command reference](cli.md#sandbox).

## The result

The command writes `sandbox.json` to the output folder, beside the folder with the video and the
trace of the agent's part. `status` is one of four:

| Status        | What it means                                                                             |
| ------------- | ----------------------------------------------------------------------------------------- |
| `placed`      | The page gave a new order number, and the order's data does not say otherwise.            |
| `refused`     | A rule stopped the purchase. `reason` says which.                                         |
| `not_reached` | The agent did not reach the payment page, or the journey's checks did not pass.           |
| `failed`      | Something went wrong. If `pressed` is true, the store may hold a test order all the same. |

Each entry in `checks` has both values and says `matches`, `differs` or `not_checked`. `passed` is
true only when the order's data could be read, says that it was paid for and when it was placed,
nothing differs, and everything in `expect` could be checked. An order that only the page speaks of
is `placed` and does not pass. The command exits with 0 when `passed` is true, and with 1 otherwise.

`held_back` lists what the page tried to send after the press and was not let. The report leaves the
card out: of an address on another site it keeps only the origin, and the card's digits are taken out
of every text that a page or the store gave.

When the status is `failed`, `reason` is one of these:

| Code               | What happened                                                                         |
| ------------------ | ------------------------------------------------------------------------------------- |
| `run_failed`       | The run could not be finished, or was cancelled.                                      |
| `not_pressed`      | The control that places the order could not be pressed.                               |
| `not_sent`         | It was pressed, and nothing went to the store.                                        |
| `no_order_page`    | Something was sent, and no page with a new order number came.                         |
| `order_unclear`    | The page gave more than one new order number, so it is not known which is the order.  |
| `unanswered`       | The store did not answer all that the page sent.                                      |
| `payment_declined` | The order's data, or a page with no new order, says that it was not paid for.         |
| `older_order`      | The page gave a number, and by the store's data that order was placed before.         |
| `no_such_order`    | The page gave a number, and the store answers that it has no such order.              |
| `sent_elsewhere`   | The store sent the browser on to another address with the order. It did not go there. |
| `script_failed`    | The purchase was stopped by a fault of its own.                                       |

## When it is refused

| Code                     | Why                                                                             |
| ------------------------ | ------------------------------------------------------------------------------- |
| `declaration_missing`    | There is no declaration.                                                        |
| `declaration_unreadable` | The store gave an error, or no answer in ten seconds.                           |
| `declaration_redirected` | The declaration's address sends the visitor somewhere else.                     |
| `declaration_malformed`  | It is not exactly the five fields above, or is over 16 KB.                      |
| `declaration_expired`    | Its last day has passed.                                                        |
| `declaration_too_far`    | It runs for more than 90 days from today.                                       |
| `other_origin`           | The payment page is on another address than the declaration.                    |
| `not_in_test_shop`       | The payment page says that it is not part of the test shop.                     |
| `live_key`               | A key for live payments was found. The limits below say where it looks for one. |
| `payment_frame`          | The card is asked for in a frame from another site. This is not supported yet.  |
| `page_unreadable`        | The page, or a frame in it, could not be read.                                  |
| `card_fields_missing`    | The page shows no card fields.                                                  |
| `card_fields_unclear`    | The page shows more than one set of card fields.                                |
| `place_order_missing`    | The page shows no control that places the order.                                |
| `place_order_unclear`    | The page shows more than one control that would place an order.                 |
| `form_elsewhere`         | The payment form is sent to another address.                                    |
| `sent_elsewhere`         | After the press, the page tried to send the order to another address.           |
| `page_not_held`          | The page could not be held still, so it was not checked.                        |

The declaration is checked twice, before anything is opened and again just before the press. One
that disappears or runs out in between is refused.

## Limits you should know about the sandbox

- **The declaration is the store's own word.** The command cannot see how your payment provider is
  set up. A live store that serves the file would be sent an order with a test card. A live payment
  system should decline that card, but the attempt would be made.
- **A live key is found by its marks.** Keys that say they are live are recognised (Stripe,
  Paystack, Razorpay, Mollie, Adyen, Braintree and Square write theirs that way). A key with no such
  mark, such as a PayPal client id, is not.
- **It looks for a live key in what the page holds.** That is the page and its frames, the scripts
  they run, the scripts of their workers, and the JSON that the journey's pages read. It does not see
  one in a JSON answer over a megabyte or after the first 300, in an answer of another type, in what
  comes over a WebSocket, in the browser's storage, or in one that a script puts together from parts
  and keeps to itself.
- **Card forms in a provider's frame are not supported yet.** Many stores take the card in a frame
  from their payment provider. The purchase is refused there. The card fields must be in the page
  itself.
- **One press is not always one order.** After the press the same write is let through once, and so
  are a visit to the same address and a read of an address that names an order or a payment. A
  redirect may send a write on once, and only to an address that has not had one. A page that answers
  one press with two different requests, or with messages over a WebSocket, can still place two test
  orders. So can one whose connection breaks while something else is on its way: the browser may then
  send a request again by itself.
- **A page that sends its order form twice for one press can come out as `failed`.** The second makes the
  browser drop the first. If that one had not left yet, the store gets no order, and the second is held
  back as a repeat. The page should send its form once.
- **A page that shows its order's number before the press, or loads the same address again to see
  whether the order is ready, comes out as `failed`.** The number must be new, and the second visit is
  not let through.
- **A page that names two orders comes out as `failed`.** That is so when its text gives two new order
  numbers. A confirmation number, or a number in the page's address, may stand beside the order's.
- **Another order of the same minute can be taken for the new one.** That needs a page that names an
  order somebody else has just placed on the test copy, and not the new one in a way that is read, such
  as "Order number: 1001" or "Order #1001". Let nobody else order there during the test.
- **After the press, only the store's own address can be reached.** An order page that needs a
  script from another address may not show its number. The result is then `failed`, with `pressed`
  true.
- **It has been tested on the demo store's test shop.** It has not been tested with every platform.

## Try it on the demo store

The demo store has a test shop at `/sandbox/`, with stock, a discount code, tax and webhooks, that
lets you see an order placed without a store of your own. In a copy of the repository:

```
node packages/demo-store/src/serve.ts
node packages/cli/src/bin.ts sandbox journeys/demo-store-sandbox.yaml --allow-localhost
```

The first command keeps running, so use a second terminal for the second. No key and no model are
needed: the agent is a fixed script.
