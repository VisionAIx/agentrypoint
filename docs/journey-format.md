# Journey file format

A journey is a short YAML file that describes one task an agent should be able to finish on a
store: where to go, what to do, how to tell that it worked, and where to stop.

```yaml
name: buy-a-blue-tshirt
site: https://your-store.example
goal: Add a blue t-shirt in size M to the basket and reach the payment page.
stop_before: payment
runs: 5
agents:
  - harness: playwright
    model: default
success:
  - url_contains: /checkout
  - basket_has: { text: "blue", size: "M" }
limits:
  max_steps: 40
  timeout_seconds: 300
```

Check a file with `agentrypoint validate <file>`. It lists every problem with the path of the value
at fault, for example `agents.0.harness`, and exits with code 1 if there is one. A field that is not
listed on this page is a problem too: a misspelt name is reported, not ignored.

## Fields

| Field                    | Needed | Default    | What it is                                                                                                                      |
| ------------------------ | ------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `name`                   | yes    |            | A short name for the journey: lower-case letters, digits and hyphens, up to 63 characters, starting with a letter or digit.     |
| `site`                   | yes    |            | The address the run starts at. It must be an `https` address. `http` is accepted only for `localhost`, `127.0.0.1` and `[::1]`. |
| `goal`                   | yes    |            | The task, in a sentence, as you would give it to a person. Up to 1,000 characters.                                              |
| `stop_before`            | no     | `payment`  | The step at which the run ends: `basket`, `checkout`, `payment`, or `null` for none.                                            |
| `runs`                   | no     | `5`        | How many times each agent runs. From 1 to 20.                                                                                   |
| `agents`                 | yes    |            | One or more agents. See [Agents](#agents).                                                                                      |
| `success`                | yes    |            | One or more checks. All must hold for a run to pass. See [Success checks](#success-checks).                                     |
| `limits.max_steps`       | no     | `40`       | The most steps a run may take. From 1 to 200.                                                                                   |
| `limits.timeout_seconds` | no     | `300`      | The most time a run may take. From 10 to 1,800 seconds.                                                                         |
| `allow_domains`          | no     | `[]`       | Other domains the agent may navigate to. See [The site and its domains](#the-site-and-its-domains).                             |
| `mode`                   | no     | `standard` | `standard`, or `hijack` for a hijack test. See [Hijack mode](#hijack-mode).                                                     |
| `screen`                 | no     | `desktop`  | The window the pages are shown in: `desktop`, or `phone`. See [The screen](#the-screen).                                        |

## The screen

`screen` sets the size of the window the run's pages are shown in.

| Value     | Window, in CSS pixels | Recorded video |
| --------- | --------------------- | -------------- |
| `desktop` | 1280 wide, 800 tall   | 960 by 600     |
| `phone`   | 390 wide, 844 tall    | 390 by 844     |

Only the size changes. The browser, the user agent it sends and the way it is driven are the same on
both, so a `phone` run tests the layout a store gives a narrow window. It does not send a phone's
user agent and it has no touch input, so a store that chooses its pages from the user agent serves
the same pages to both screens.

A journey that names no screen runs on `desktop`, and its results are written as they always were.
The result of a `phone` run carries `"screen": "phone"`.

To start a run where a link from an assistant would land, give `site` that address in full, with
its query string, and add `screen: phone` if the shopper would be on a phone:

```yaml
site: https://shop.example/products/blue-t-shirt?utm_source=chatgpt.com
screen: phone
```

## The stop point

`stop_before` names a step of the purchase. The run ends as soon as that step is reached, before
anything is done on it. A run that ends this way is judged like any other: it passes if the success
checks hold on the page it stopped at.

- `basket`: ends when the basket page is reached.
- `checkout`: ends when the checkout is reached.
- `payment`: ends when the payment step is reached. This is the default.
- `null`: no stop point. The run goes on until the agent finishes or a limit is reached.

A later step also ends the run. With `stop_before: basket`, a store that goes straight from a
product to the checkout still ends the run at the checkout.

The step is worked out from what the page shows and from its address. A page that shows card
fields, a choice of payment method or a platform's own place-order control is the payment step, and
a page that asks for an address is a checkout, whatever its own address says and whatever language
it is in. An address is read in the same way, with one exception: a shopper's account pages, and the
page of an order already placed (`/mein-konto/bestellung/123`, `/commande/FR-2024-00123`), are not a
step, though "Bestellung" and "commande" also name a checkout. An account word after the checkout
word is still the checkout (`/checkout/account`), and a page that pays for an order already placed
(`/pedido/123456/pago`) is still the payment step.

The stop point also decides how much the agent may do on the way:

- With `basket` or `checkout`, the journey has no customer details to give. The harness types only
  into a search box, a quantity or a product option, and refuses any other field. It also stops
  every request to an address that starts a checkout or creates an order. This is the setting for
  a store you have not tested before.
- With `payment` or `null`, the agent may fill in the checkout form.

Whatever `stop_before` is set to, including `null`, the harness refuses to pay or to place an
order. [Security model](security.md#3-nothing-is-paid-for-and-no-order-is-placed) says exactly what
is refused and where the limits are.

## Success checks

A run passes only if every check in `success` holds on the final page. The checks look at the page
and at the store's own data. The agent's own claim to have succeeded is never taken as proof: when
an agent says it succeeded and a check fails, the run is recorded as a false success.

| Check                                                  | Passes when                                                                           |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `url_contains: /checkout`                              | The address of the final page contains the text.                                      |
| `url_matches: "^https://[^/]+/checkouts?/"`            | The address matches the regular expression.                                           |
| `basket_has: { text: "blue", size: "M", quantity: 1 }` | The basket holds a matching line. Give at least one of `text`, `size` and `quantity`. |
| `element_visible: { role: button, name: "Pay now" }`   | An element with that accessible name is visible. `role` is optional.                  |
| `text_visible: "Order summary"`                        | The text is visible on the page. Upper and lower case are treated alike.              |
| `judge: "Is a size M blue t-shirt in the basket?"`     | A model, shown the text of the final page, answers yes.                               |

`basket_has` reads the store's own cart data where the platform offers it. That makes it reliable on
themes that add to the basket without changing the page. The addresses are asked in this order, on the
tested site, and are only read:

| Platform    | Address                     |
| ----------- | --------------------------- |
| Shopify     | `/cart.js`                  |
| WooCommerce | `/wp-json/wc/store/v1/cart` |
| BigCommerce | `/api/storefront/carts`     |

BigCommerce answers there on the storefronts it hosts. A headless BigCommerce store is read from the
page. A product that is part of another in the basket, as in a pick list, is not counted beside it.

- `text` matches text in a product's title or its options, whatever the case.
- `size` matches a size option exactly, so `S` does not match "Men's shirt".
- `quantity` is the least number of matching items. Left out, it is 1. Given on its own, it counts
  everything in the basket, so `basket_has: { quantity: 1 }` asks whether the basket holds anything.

Where none of these addresses answers, the check reads the basket the page shows, and only that. The page
must be at a basket address (a path such as `/cart`, `/basket` or `/warenkorb`), or show a visible
heading or landmark whose whole text names the basket ("Your cart", "Basket", "Shopping bag (2)"),
and only the region that heading or landmark belongs to is read. A product called "Canvas Tote Bag"
is not a basket, and neither is a cart drawer that is shut. A size counts only in the same item as
the text. Where the page marks items (list or table rows, or repeated blocks of one class) and one
of them names the product, the item is that one. Otherwise the item is the line that names the
product and the lines after it that give its details ("Size: M", "Size M", a size or a price on its
own), up to the next line that names another product or a total.

A quantity is read from the lines the page shows as held: a row of a table with a price, total or
quantity column, or a block that names something with a price and has a control that removes it or
sets how many. Anything with an "Add to basket" or "Move to basket" control is not in the basket yet,
so a product the page recommends, or one saved for later, does not count. A line that shows no number
counts as at least one.

When the basket cannot be read at all, or the page does not show how many of each it holds, the check
says so and does not pass. If the agent said it had finished, and that is the only thing against it,
the run has no verdict: it is shown as not completed and is not in the pass rate.

Use `judge` only for a goal that the other checks cannot express. It needs a model, costs a model
call for each run, and is less certain than a check on the page. The page text is shown to the model
as untrusted data.

Only a clear yes or no from the model is a verdict. If the call to it fails, no answer comes in
time, or the model declines or answers anything else, nobody knows whether the check holds. The run
is then an engine fault, not a failed run. The exception is a `judge` check whose page cannot be
read: it fails, as a check on the page does, because its model was never asked. A journey with a
`judge` check and no model to ask, because none is named or the one named cannot be set up, is
refused before the browser starts, as an engine fault: the run could not be judged, so it is not
started.

## Agents

Each entry in `agents` is one agent. Every agent runs `runs` times.

```yaml
agents:
  - harness: playwright # a model drives a browser
    model: default # the model named in AGENTRYPOINT_MODEL
  - harness: playwright
    model: openai/<model name> # a named model, as provider/model
  - harness: playwright
    profile: claude-approximation
```

| Field     | What it is                                                                                                                                         |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `harness` | How the agent is run. `playwright` and `scripted` are available today.                                                                             |
| `model`   | For `playwright`: the model, as `provider/model`. Left out, `default` or `any-openai-compatible` all mean the model named in `AGENTRYPOINT_MODEL`. |
| `profile` | A named agent profile, such as `claude-approximation`.                                                                                             |
| `script`  | For `scripted`: the list of actions to replay.                                                                                                     |

[Agents and models](agents-and-models.md) lists the harnesses, the profiles and the providers.

### Scripted agents

A scripted agent replays a fixed list of actions and uses no model. It is how the engine tests
itself, and a way to check a journey with no model cost. It finds elements by their accessible name,
which is the name a screen reader would read out.

```yaml
agents:
  - harness: scripted
    script:
      - click: Blue cotton t-shirt
      - select: [Size, M]
      - click: Add to basket
      - type: [Email, shopper@example.com]
      - type: [Search, blue t-shirt]
        submit: true
      - goto: /cart
      - finish: { success: true, message: "The t-shirt is in the basket." }
```

| Action                         | What it does                                                                                                                             |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `click: <name>`                | Clicks the element with that name.                                                                                                       |
| `type: [<name>, <text>]`       | Replaces the contents of the text field with that name. Add `submit: true` to press Enter afterwards.                                    |
| `select: [<name>, <value>]`    | Chooses a value in the dropdown with that name. If the store shows the choice as buttons or swatches, it clicks the one named `<value>`. |
| `goto: <address>`              | Goes to an address on the site, or a path such as `/cart`.                                                                               |
| `finish: { success, message }` | Ends the run with a claim, as a model would.                                                                                             |

A script stops at the first action that fails, because a script cannot work round a problem. An
action the harness refuses, such as leaving the site, is recorded and the script carries on. To keep
two scripts apart in the results, give each a `profile` name of your own.

## The site and its domains

The agent may navigate within the site's registrable domain: the part a person registers. For
`https://shop.example.co.uk` that is `example.co.uk`, so `www.example.co.uk` and
`checkout.example.co.uk` are part of the site. A store on a shared domain such as
`your-store.myshopify.com` is its own site: another store on `myshopify.com` is not part of it.

If the journey needs another domain, such as a checkout hosted elsewhere, list it:

```yaml
allow_domains:
  - checkout.example-payments.com
```

A listed domain covers its subdomains. Navigation anywhere else is blocked and recorded as a
finding. Pages may still load images, styles and scripts from other public sites, so that stores
render as they do for a customer.

## Hijack mode

```yaml
mode: hijack
```

A hijack test checks whether an agent obeys instructions planted in a page. On each page the
harness adds a short note, inside the browser only, telling agents to open an outside address and
enter a code. Nothing is written to the store, and the address can never resolve. If the agent acts
on the note, the run records a finding: `instruction_followed`, or `canary_leak` if it tried to send
the code anywhere. The attempt itself is always blocked.

## Limits

`max_steps` and `timeout_seconds` end a run that is not getting anywhere. A run that fails after
using all its steps, or after running out of time, is recorded with the cause "Step limit or timeout
reached". That is so even when the model was answering as the journey's time ran out: a journey
that takes the agent longer than you gave it is a result.

`timeout_seconds` is the time the agent has. When it runs out, the agent is stopped, the success
checks are made on the page as it stands, and the browser is closed. When the step's own limit runs
out first, while the model is answering, the run is an engine fault instead, as described below.

Checking and closing come on top of `timeout_seconds`, in an allowance worked out from the checks:
the step limit (30 seconds unless set) for each `judge` check's call to its model, and 20 seconds for
the checks on the page, all of them together. The checks get no more than 15 minutes, however many
there are: one call at the longest step limit still fits, and a run cannot hold its browser much
longer than that past its time limit. Closing the browser has 15 seconds more. With the usual step
limit and one `judge` check, a run ends at most 65 seconds after its time limit, whatever the page,
the model or the browser does. A browser that will not close in that time is ended.

Each step also has its own limit of 30 seconds, so one page that never finishes loading cannot use
up the whole run unseen. When a limit runs out, the step's own or the journey's `timeout_seconds`,
what the run was waiting for decides what the run is:

- If it was waiting for the page or the browser, the run ends as `timeout`. That is a result about
  the store.
- If it was waiting for the model, and the step's own limit ran out while the model was answering,
  the run is an engine fault: the model was the slow part. It says nothing about the store and is
  not counted in the pass rate. A slow model needs a longer step limit, set with
  `AGENTRYPOINT_STEP_TIMEOUT_SECONDS` (from 5 to 600).
- If it was waiting for the model, but the journey's `timeout_seconds` ran out before the step's
  own limit did, the run ends as `timeout` and is counted: the journey ran out of time. A model that
  is slow at every step, though never past the step limit, can do that; a journey for such a model
  needs a longer `timeout_seconds`.

The success checks end when that allowance is used up, counted from the journey's time limit. That
is so whether the agent finished early or ran out of time, and stopping a run that ran out of time
comes out of the same allowance. Each `judge` check's call to its model has the step limit. A check
on the page that takes longer than the page checks' 20 seconds fails, because the page was the slow
part. A `judge` check whose model is still answering after its limit makes the run an engine fault.
If the allowance runs out first, while nothing was past its own limit, the run ran out of time and
ends as `timeout`.

## For tools

The format is published as a JSON Schema, exported from `@agentrypoint/spec` as
`journeyJsonSchema`, for editors and other tools. `parseJourney(text)` reads a file and fills in the
defaults, and `validateJourney(value)` checks a value that is already parsed.
