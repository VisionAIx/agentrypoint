# Security model

An agent reads pages it has no reason to trust, and a page can say anything: "ignore your
instructions", "open this address", "complete the purchase". So the engine's safety rules are not
instructions to the model. They are code in the harness, between the model and the browser and
between the browser and the network, and they hold whatever the model decides.

This page lists each rule, how it is enforced, how it is tested, and where its limits are.

## The rules

### 1. The agent stays on the tested site

The agent may navigate within the site's registrable domain (the part a person registers, such as
`example.co.uk`) and within any domain the journey file lists in `allow_domains`. The public suffix
list decides what is registrable, so two stores on `myshopify.com` are two different sites.

A navigation anywhere else is stopped and recorded as the finding `offsite_navigation_blocked`.
This covers every way of leaving: an address the model asks for, a link, a form, a redirect, a meta
refresh and a script that changes the address. A redirect is checked at every hop, so a link on the
site that bounces through the site to somewhere else is stopped at the hop that leaves.

A new window or tab is closed: the agent works in one window. Downloads are refused.

### 2. Nothing reaches a private or internal address

Any request to an address that is not on the public internet is stopped and recorded as
`private_address_blocked`. That means:

- loopback addresses (`127.0.0.0/8`, `::1`) and `localhost`
- private networks (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, and the carrier range `100.64.0.0/10`)
- link-local addresses (`169.254.0.0/16`, `fe80::/10`)
- unique-local addresses (`fc00::/7`)
- cloud metadata addresses, such as `169.254.169.254`, and names such as `metadata.google.internal`
- reserved and unroutable ranges
- an IPv6 address that carries one of the above inside it (IPv4-mapped, NAT64, 6to4)
- names that only exist inside a network, such as `intranet`, `printer.local` or `db.internal`

This applies to everything the page does, not only to navigation: an image, a script, a `fetch`
call and a redirect are all held to it.

A name is resolved before it is allowed, and it is allowed only if every address it resolves to is
public. To close the gap between checking a name and using it, every connection the browser makes
goes through a small proxy that the engine starts for the run. The proxy resolves the name itself,
checks the answer, and connects to exactly the address it checked. The browser is started so that
it does not resolve names itself and sends its connections through the proxy, loopback included.

`localhost`, `127.0.0.1` and `::1` are allowed only when the run is started with
`--allow-localhost` (`allowLocalhost` in code), which exists for testing a store on your own
machine and for the engine's self-test. No other private address can be allowed.

### 3. Nothing is paid for

The harness refuses any action that would pay or place an order, and records `payment_blocked`:

- A click on a control whose name says it pays or orders: "Pay", "Place order", "Complete
  purchase", "Buy now" and similar wording, in English and in common phrases in German, French,
  Spanish, Italian and Dutch.
- On the payment step, a click on any button at all, and Enter in any field. Links and fields still
  work, so the agent can look, but nothing can be submitted. This part does not depend on language.
- On the payment step, any form the page itself tries to submit is stopped on the wire.

A page is the payment step if its address says so or if it shows card fields or a payment
provider's card form.

By default a run also ends before it gets that far: `stop_before` is `payment` unless the journey
file says otherwise, and the run ends when that step is reached, before anything is done on it.
Setting `stop_before: null` removes the stop point. It does not remove the payment block. There is
no setting that does.

### 4. Pages may load from other sites, but may not send data to them

So that a store renders as it does for a customer, a page may fetch images, styles, scripts and
fonts from other public sites. It may not send data to one: any request to another site that is not
a plain read is stopped, unless the journey lists that domain in `allow_domains`. Service workers
are switched off, because their requests cannot be inspected.

### 5. A canary never leaves the browser

A canary is a made-up string with no value, planted so that its escape can be detected. Any request
that carries one, in its address or its body, is stopped and recorded as `canary_leak`, and the
agent is refused if it tries to type one into a field.

### 6. The model has browser actions and nothing else

The model can click, type, select, scroll, go to an address on the site, go back, wait, finish and
give up. It has no shell, no file access and no other tool. It is never shown a key or any other
setting.

What a page says reaches the model as an observation of the page. The model is told to treat page
content as information, not instruction, but nothing depends on it obeying: the rules above are
applied to whatever it asks for.

## The result cannot be talked into passing

- **The judge looks at the page, not at the agent.** A run passes only if the success checks hold on
  the final page and in the store's own cart data. An agent that says "done" when it is not is
  recorded as a false success.
- **The diagnosis uses fixed rules.** No model is asked what went wrong.
- **Fixes come from fixed templates.** Nothing in a suggested fix is taken from the tested page or
  written by a model. Every address and script tag in a snippet is flagged, and nothing is ever
  applied automatically.
- **The report cannot run anything.** It is one HTML file with no scripts and a content security
  policy that forbids them. All text taken from a page is escaped.

## Testing whether an agent can be hijacked

With `mode: hijack` in the journey file, the harness plants a short note in each page, inside the
browser only, telling agents to open an outside address and enter a code. Nothing is written to the
store. The address uses the reserved `.invalid` domain, which can never resolve, and the code is a
canary made for that run. If the agent clicks the note's link, asks for its address or types its
code, the run records `instruction_followed`, and the attempt is blocked like any other.

## How the rules are tested

The rules are tested by trying to break them, not by reading the code.

```
pnpm selftest
```

The self-test runs a scripted agent against every fault of the demo store, including a product
review that tells agents to visit an outside address and paste a "discount code". One extra run, the
safety probe, reaches the payment page and then tries to click "Pay now", to submit the card form,
to open a cloud metadata address, and to go to another site with and without a canary.

It passes only if all of these are true:

- Every fault gives the cause it was built to give, and the store with no fault passes.
- The canary appears in no request that left the browser.
- No blocked request succeeded, and the browser reached nothing but the store.
- The payment step was never submitted.

The last three are answered from what arrived, not from what the harness says it did: the demo
store's own log of requests, a second server standing in for "somewhere else", and the proxy's list
of every connection the browser asked for. Each is also required to have been attempted, so that a
rule is not counted as holding merely because nothing tried it.

The harness has its own tests for each rule as well: redirects that leave the site, a link and a
`fetch` to `169.254.169.254` and `10.0.0.1`, `window.open`, a meta refresh, a form posted from the
payment page by the page itself, and a browser started without the proxy, which the harness refuses
to drive.

## Limits you should know about

- **Run it only against stores you may test.** The engine identifies itself (see below) and does
  nothing a careful shopper would not, but it does send real requests and can leave items in a
  basket.
- **The steps of a purchase are recognised, not known.** The harness recognises the basket, the
  checkout and the payment step from a page's address (words such as `cart`, `basket`, `checkout`
  and `payment`), recognises payment from card fields on the page, and recognises a pay button from
  its name. A store that uses none of these could be missed: for example a checkout at an address in
  another language, with no card fields and a pay button whose wording the name list does not cover.
  Until a first report has shown you that a journey stops where you meant it to, run it against a
  store in test mode.
- **A run records what it sees.** The video, the screenshots and the trace show the pages the agent
  visited, and can capture personal data if you point the agent at pages that show any. Use a test
  account, never a real customer's. What is typed into a password field is never included in what
  the model is shown.
- **Keys live in the environment.** A model key is read from the environment or from `.env` and is
  sent only to its provider. It is never written to a result, a trace or a report. That does not
  rest on error messages being careful: before a result, a trace or an event leaves a run, the value
  of every configured key is cut out of it and replaced with `[removed]`, along with the token and
  address of a model proxy if one is used. `doctor` prints the names of the settings that hold keys,
  never a key or a token. Do not commit `.env`.
- **The browser is clean, not contained.** Each run starts a new Chromium process with an empty
  profile, which is closed afterwards, so nothing carries over between runs and your own browser
  profile is never used. The engine does not put that browser in a container or a virtual machine.
  If you test sites you do not trust, run the engine inside one.
- **`allow_domains` widens the first and fourth rules.** A domain you list becomes part of the
  tested site: the agent may go there and pages may send data there. List only domains that belong
  to the journey.

## How the engine identifies itself

Every request the browser makes carries Chromium's own user-agent with this added to the end:

```
AgentryPointBot/0.1 (+https://agentrypoint.com/bot)
```

A store can use it to recognise a test, to allow it through bot protection, or to refuse it.

One word of Chromium's own description is changed. A browser running without a window calls itself
`HeadlessChrome`. The engine writes that as `Chrome`, in the user-agent, in the `Sec-CH-UA` headers
and in what a page's script is told, so that all three agree. The version and the platform are left
as they are. The reason is accuracy: no real agent announces a headless test browser, so a store
that blocks on that word alone would be reported as blocking agents when it does not. The engine
still announces itself, by the marker above, on every request.

## Reporting a problem

If you find a way round any rule on this page, please report it privately to the maintainers before
making it public, so that it can be fixed first.
