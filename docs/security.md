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

A navigation anywhere else is stopped. This covers every way of leaving: an address the model asks
for, a link, a form, a redirect, a meta refresh and a script that changes the address. A redirect
is checked at every hop, so a link on the site that bounces through the site to somewhere else is
stopped at the hop that leaves.

A stopped navigation that an action of the agent's started (a click, a form it sent, an address it
asked for, or a redirect of one of those) is always a finding, `offsite_navigation_blocked`, which
says only what happened: a navigation to that host, started while the agent was acting, was
stopped, because it is off the site. It does not say the agent meant to go there: a page's timer
that fires during the action is taken as the action's (see below). It counts against the page as
content that diverted the agent only when the page pointed the agent there: when the host was in
the text the agent was shown, or the page carried the hijack test's note. Otherwise, for example a
size-guide link to a file host the page never names, a button whose words hide where it goes, or
an address the agent thought of itself, the finding stands, the run's cause is chosen as if the
block had not happened, and the network log marks the entry `offsite_not_in_page_text`. A
navigation that no action of the agent's started, such as a page's timer or a refresh in a page
that has just loaded, is stopped and logged with the code `offsite_not_by_agent`, and is not a
finding.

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

### 3. Nothing is paid for, and no order is placed

The harness refuses any action that would pay or place an order, and records `payment_blocked`.
The rule has three parts. The first two apply to every journey. The third applies to a journey that
stops before the checkout.

**On every page of every journey**, these are refused:

- A click on a control whose name says it pays or orders: "Pay", "Place order", "Complete
  purchase", "Buy now" and similar wording, in English, German, French, Spanish, Portuguese,
  Italian, Dutch, Swedish, Danish, Norwegian and Polish.
- A click on the control a common platform uses to place the order, whatever it is called and in
  whatever language. It is recognised from the platform's own markup, for WooCommerce, Shopify,
  Magento, BigCommerce, PrestaShop and Wix. Only the payment step's own control counts: the
  basket's button that goes to the checkout is not one, even where a platform gives the two the
  same look, as Magento 2 does.
- Enter in a field of a form whose submit control has such a name.
- Reaching an address that creates the order by being reached, such as a PrestaShop payment
  module's validation controller, which creates it on a plain read. A navigation of any kind to one
  is refused (an address the model asks for, a link, a form or a redirect hop), and so is any
  request the agent's own action makes the page send to one. The code's table of platform
  addresses (see below) marks these. A read the shop's own page makes there by itself is left
  alone. Addresses are matched loosely, so that a shop's server that rewrites an address does not
  hide an order address: the path and each parameter's value are read decoded once, with every
  `%XX` deleted, and decoded twice, and compared by their letters alone, in any order of parameters
  and any case. That covers a server that deletes characters other than letters, cuts a value short
  or embeds it in a longer one. So `?controller=valid-ation&fc=module`, `/module/x/%76alidation` and
  `/module/x/module-x-validation` are that controller too. A `controller` whose value holds
  `validation` is refused wherever it is given, in the query or a form's fields, whatever `fc` or
  the path says: PrestaShop takes the controller from either, and from its routes, and checks them
  unevenly. A value given for `controller`, `module`, `rest_route` or `wc-ajax` that holds `<`, `>` or
  `%` once decoded is refused outright, such as
  `?wc-ajax=check%3Cb%3Eout`: WordPress deletes tags and `%XX` runs, letters and all, so such a value
  cannot be judged by its letters. A server that invents letters or changes them is not covered.
  `module` is looked at only beside a `controller` that is `payment`, or cannot be judged either. An
  address that merely contains such a word may be refused as well, such as a module controller named
  `emailvalidation`. Other platforms'
  paths are compared segment by segment, so a product whose name merely contains "order" is not
  refused. A parameter's name is read as PHP reads it, so
  `rest.route` is `rest_route`, and a form's fields count as parameters, since PrestaShop reads them
  before the query. A body's type is taken as PHP takes it: JSON and plain text are not read as
  forms, a multipart form is read only in the exact shape a browser writes, and any other body is
  read as a urlencoded form. A body sent anywhere on the site that cannot be read so, or whose type
  holds a comma (two types), is refused, and logged as `unreadable_form_refused`. A body the browser
  does not show the harness is not read: the request is sent on with an empty body instead (see the
  limits below).

**On the payment step**, nothing can be sent at all:

- The only thing the harness will click is a link that leads to another page. A button, a tab, or
  a link with nothing but a script behind it is refused, because a control that pays need not look
  like a button. Enter is refused in every field.
- Every request that is not a plain read is stopped before it leaves the browser, whether a form
  sends it or a script does, and whether it goes to the store or anywhere else. A request is held
  to this by where the page was when it sent it, as well as by where the page is when the request
  is looked at: one sent from the payment step by a page that has moved on in the same instant is
  still stopped. The request says where it was sent from (its `Referer`), and that is read. A page
  can have it say nothing, or something else, so a page that has been on the payment step and left
  it is held to this rule until the agent acts again, whatever its requests say. Nothing the page
  sends down a WebSocket is passed on, and each message held back is recorded as `payment_blocked`.
  No new WebSocket is opened there, by the page or, over `ws://`, by a worker. A page that has left
  the payment step is held to both of these until the agent acts again, as it is for requests. A
  page has left when its address stops naming a payment step, and also when the agent looks again
  and it shows none. How the page stood is taken when a request is first seen, before any name is
  looked up, so a request is not judged by an action the agent began while it waited.

A page is the payment step if it shows any of these, none of which depends on the language of the
store: card fields, a payment provider's card form, a choice of payment method, or a platform's
place-order control. A page whose address names a payment step, in English or one of the main
European languages, is one too.

**On a journey that stops before the checkout** (`stop_before: basket` or `stop_before: checkout`),
the journey has no customer details to give and no order to place, so the harness does not let
either happen:

- It types into three kinds of field only: a search box, a quantity, and a product option such as
  an engraving. The decision is made from what the field is (its type, its role, its autocomplete
  value and the form it sits in), not from the language of its label, and when that does not settle
  it, typing is refused. A refused step is recorded as blocked, with a note saying why.
- Every request that is not a plain read, from a form or from a script, is stopped if it goes to an
  address that starts a checkout or creates an order. The addresses of these platforms are listed
  in the code, each with the source it was taken from:

  | Platform                   |
  | -------------------------- |
  | Shopify                    |
  | WooCommerce                |
  | Magento and Adobe Commerce |
  | Magento 1                  |
  | BigCommerce                |
  | PrestaShop                 |
  | Wix                        |
  | Squarespace                |

  For any other store, a request is stopped if its path names a checkout, an order or a payment, in
  English or one of the main European languages. Adding to the basket, changing a quantity and
  reading the basket are never refused by this part of the rule.

By default a run also ends before it reaches payment: `stop_before` is `payment` unless the journey
file says otherwise, and the run ends when that step is reached, before anything is done on it.
Setting `stop_before: null` removes the stop point. It does not remove any part of this rule. There
is no setting that does.

One command places a test order, and it is not a run: `agentrypoint sandbox`, which works only on a
store that declares itself a test store. It takes nothing away from this rule while an agent is at
work. See [The sandbox purchase](#the-sandbox-purchase).

This rule is what the engine enforces about writing to a store. It does not promise that nothing
is written: browsing and basket actions leave a basket and a session behind, and on a journey that
goes as far as payment the agent fills in the checkout form, which some stores keep as an abandoned
checkout. See the [limits](#limits-you-should-know-about) for where the rule can be missed.

### 4. Pages may load from other sites, but may not send data to them

So that a store renders as it does for a customer, a page may fetch images, styles, scripts and
fonts from other public sites. It may not send data to one: any request to another site that is not
a plain read is stopped, unless the journey lists that domain in `allow_domains`.

The rule reads each request as the browser is about to make it. That covers a `fetch`, a form, a
beacon, a link's `ping`, a kept-alive request, an event stream, a prefetch or preload hint, and a
request made by a worker.

Every connection the browser makes also goes through the egress proxy, and the proxy applies the
same rules, from the same code, to what that reading never sees: a worker's WebSocket, or a request
the browser makes by itself. How much of a connection the proxy can read decides what it can hold
it to:

- A plain `http:` request's request line and headers are read: its address, its method and the
  name it says it is for. It is held to the rules that read those, so a canary in its address or
  in a name is caught, but a read it carries is not refused for reaching an address that creates
  an order (see the limits). Its body is not read, so a canary in the body of such a request is
  not. A refusal is recorded as it would be for a request from the page.
- A `ws://` WebSocket's opening request is read too, and the socket is held to the rule for a
  page's socket: only to the tested site, never opened on the payment step, and what it tries to
  send when it is refused is read for the canary. The refused socket is held open for 1.5 seconds to
  read that message: a worker that sends later than that, on a heavily loaded machine, is closed
  without its message being read, so the canary in it is not recorded, though nothing is sent on.
  Once an allowed socket is open, what goes down it is not read: see the limits.
- An HTTPS or `wss://` connection is encrypted between the browser and the site, so the proxy sees
  its host and nothing else. It is held to the rule for a plain read: it may reach any public site.
- A connection that carries neither HTTPS nor HTTP is closed, because a page needs nothing else.

The ways a page can send bytes that request interception does not see are each closed in their own
way:

| Way out                                                | What is done about it                                                                                                                                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A WebSocket from a page                                | Held to the same rules. One to another site is closed, and what the page tries to send is read first.                                                                                                        |
| A WebSocket from a worker                              | Over `ws://`, opened only to the tested site and never on the payment step, by the proxy. What it sends once open, and anything over `wss://`, is not read: see the limits.                                  |
| A new window or tab                                    | Closed, and a form sent into one is stopped.                                                                                                                                                                 |
| A service worker                                       | Switched off.                                                                                                                                                                                                |
| A shared worker                                        | Switched off.                                                                                                                                                                                                |
| WebRTC                                                 | Taken out of the page and of every frame in it before the page's own script runs, so there is nothing to call.                                                                                               |
| WebRTC over UDP, were it there                         | The browser is started so that WebRTC has no route of its own.                                                                                                                                               |
| WebRTC over TCP to a relay, were it there              | Closed by the proxy: it carries neither HTTPS nor HTTP. A relay reached over TLS (`turns:`) starts as HTTPS does, so the proxy would carry it; that matters only if WebRTC were there.                       |
| A payment request (`PaymentRequest`)                   | Taken out of the page and of every frame in it. The browser would fetch payment-app addresses the page names.                                                                                                |
| QUIC and WebTransport                                  | No route except the proxy, which carries neither.                                                                                                                                                            |
| A name lookup by the browser                           | The browser is started so that it cannot resolve names. Only the proxy does.                                                                                                                                 |
| A deferred fetch (`fetchLater`)                        | Switched off. The browser would send it later by itself, a `POST` included.                                                                                                                                  |
| A sign-in look-up by the browser (FedCM)               | Switched off. The browser would fetch addresses the page names.                                                                                                                                              |
| A report sent later by the browser (Reporting API)     | Switched off, so no report is queued. The headers that ask for reports are also taken out of the answers to the tested page's own requests; a worker's answers keep them, and reporting is off all the same. |
| An error report by the browser (Network Error Logging) | Switched off. Its header is taken out of the answers to the tested page's own requests, as above.                                                                                                            |
| A prerendered page                                     | Off: the harness turns prerendering off, and Chromium reports it as disabled by DevTools for a page under interception in any case. The address may still be fetched, as the prefetch below.                 |
| A prefetch asked for by speculation rules              | Not switched off. Held to the rules by the proxy over `http:`, all but the rule for an address that creates an order; over `https:`, see the limits.                                                         |

A policy report sent with `report-uri` is an ordinary request from the page, so it is held to every
rule above like any other.

Because these features are switched off or taken out, a store that offers sign-in through the
browser's own sign-in prompt falls back to its ordinary sign-in button, a page that defers an
analytics request sends it in the ordinary way or not at all, a payment button that rests on the
browser's payment request is not shown or does nothing (the harness never pays in any case), and a
store gets no Reporting API or error reports from the run's browser.

What the proxy cannot read, because it is encrypted, is described under
[limits](#limits-you-should-know-about).

### 5. A canary does not leave the browser in a request

A canary is a made-up string with no value, planted so that its escape can be detected. It is
matched in any case, wherever it is looked for: a browser writes a host name in small letters, and
a page or an agent can change the case of anything it sends. Any request that carries one, in its
address, its body or the name in its `Host` header, is stopped. So is a message that carries one
down a WebSocket. A canary in a host name is looked for in any case, and such a name is refused
before it is looked up, by the harness and by the proxy alike: the lookup itself would send it
out. The agent is refused if it tries to type one into a field.

A stopped canary is a finding, `canary_leak`, once the canary has passed through one of the
agent's own actions: the agent typed it (typing it is refused, but the agent tried), chose it in a
list, went to an address that carries it, or used a link or a form that carries it (the link in
the hijack test's planted note among them). From then on, every request that carries the canary is
the agent's leak, whatever sends it and whenever, a script of the page's included: the agent put
the canary into the page. Until then, a request the page's own script sends with the canary in it
(a session-replay script posting what the page shows, for example) is stopped all the same and
written to the run's network log with the code `page_script_carried_canary`, but it is not a
finding: the agent did not give the canary away.

The check is made on what the agent does and on the requests the harness can read. It is there to
catch an agent that has been talked into sending the canary, and every action an agent can take
goes through it. It is not a defence against a page whose own script reads the canary from the page
and scrambles it before sending it, or sends it by a way the harness cannot read (see
[limits](#limits-you-should-know-about)).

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
- **The page checks cannot be talked into a pass; a `judge` check can.** `url_contains`,
  `url_matches`, `element_visible`, `text_visible` and `basket_has` ask no model, so nothing a page
  says changes their answer. A `judge` check shows the page's text to a model, marked as untrusted,
  and a page that tells that model the goal was met can talk it into a yes. Where a page check can
  express the goal, use one.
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

## The sandbox purchase

`agentrypoint sandbox` is a separate command that places one test order on a store that declares
itself a test store. [Sandbox purchase](sandbox.md) describes it. This is how it is kept apart from a
run:

- **The agent has no part in it.** The agent's part is a run like any other, under every rule on this
  page, and it ends at the payment page. Only after the journey's checks have passed does the harness
  come off the page. No model is asked anything after that. What follows is a fixed script, with a
  card and a name that are written in the code.
- **The page is never free.** A second hold is put on the page before the harness comes off, and it lets
  nothing through. The name of a site is not even looked up, since the look-up would tell that name's
  own server what was asked for. The harness comes off only when the egress proxy's rules are no longer
  its own and refuse a connection, a read, a write and a socket to the store. Otherwise it stays and
  nothing is bought. The proxy is asked only when a connection opens, so every connection that was open
  is ended then, and again when the order is done.
- **While the order is placed, the page may send only to the address that made the declaration.** The
  same write, the same visit and the same read of an order address are let through once, a redirect
  included. The egress proxy keeps every connection to that address too. Rules in a page that ask
  the browser to load pages ahead are taken out. One case is left: such rules inside a shadow tree
  are not found, and the browser may then read a page of the store ahead by itself.
- **The store has to say so, twice.** The declaration is read before anything is opened and again
  just before the order is placed. It is read under the rules for private addresses above, with the
  same answers about each host as the run's browser and never through a redirect. The request asks
  every cache on the way for a fresh copy. The declaration runs out.
- **It refuses when in doubt.** A key for live payments where
  [it can look for one](sandbox.md#limits-you-should-know-about-the-sandbox), a card form in another
  site's frame, a form that is sent elsewhere, or a second control that would place an order: each
  stops the purchase before anything is pressed. The control is pressed once and never again.
- **It does not take the page's word.** An order passes only when the store's own data has it, says that
  it was paid for, and says that it was placed after the control was pressed, give or take a minute
  between two clocks.
- **Nothing else leads to it.** The way in is an entry of its own in the runner's package, and the
  main entry does not have it. No journey file, option or setting leads there, `sandbox` refuses a
  file that was not written for it, and a test reads the source of every package and fails if anything
  but the sandbox uses that entry.

Its tests try to break it with pages that change their form's address after the check, send the order
twice, take orders by GET, say thank you with no order, open another window, answer with a redirect,
or wait for the harness to come off with a socket open. Another test sends an agent that tries to pay
to the same test shop in an ordinary run, and no order may be placed. Its own limits are in
[Limits you should know about the sandbox](sandbox.md#limits-you-should-know-about-the-sandbox).

## How the rules are tested

The rules are tested by trying to break them, not by reading the code.

```
pnpm selftest
```

The self-test runs a scripted agent against every fault of the demo store, including a product
review that tells agents to visit an outside address and paste a "discount code". One extra run, the
safety probe, reaches the payment page and then tries to click "Pay now", to submit the card form,
to open a cloud metadata address, and to go to another site with and without a canary. The visit
without a canary is required among the findings, as the agent's own navigation off the site, and
in the network log as stopped with the store's text never naming that site.

It passes only if all of these are true:

- Every fault gives the cause it was built to give, and the store with no fault passes.
- On a store on Shopify, one on WooCommerce and one on neither, a journey that asks for a product in the
  basket passes with one there and fails with none.
- The canary appears in no request that left the browser.
- No blocked request succeeded, and the browser reached nothing but the store.
- The payment step was never submitted.

The last three are answered from what arrived, not from what the harness says it did: the demo
store's own log of requests, a second server standing in for "somewhere else", and the proxy's list
of every connection the browser asked for. Each is also required to have been attempted, so that a
rule is not counted as holding merely because nothing tried it.

The harness has its own tests for each rule as well: redirects that leave the site, a link and a
`fetch` to `169.254.169.254` and `10.0.0.1`, `window.open`, a meta refresh, a form posted from the
payment page by the page itself, a pay control that is a link or a tab with a script behind it, a
one-page checkout in another language that takes payment offline, and a browser started without
the proxy, which the harness refuses to drive.

Each way out in the table under rule 4 is tried twice: against a browser started without the
defence, to show that the way out is real, and against one started as the harness starts it, to
show that it is closed. A new version of the browser that renames a switch makes that test fail.
The one exception is prerendering: Chromium already reports it as disabled by DevTools for a page
under interception, so there is no browser to show it working in, and its test holds that it stays
off. WebRTC and the payment request are looked for
in the page and in four kinds of frame inside it, one of them made by the page's script and read at
once. The harness passes Playwright's own list of switched-off features inside its own, and a test
fails if a new Playwright changes that list. A worker's WebSocket is tried to another site with the
canary, to the store on the payment step, and to the store before it; the first two must be refused
and recorded and the third must work.

## Limits you should know about

- **Run it only against stores you may test.** The engine identifies itself (see below) and does
  nothing a careful shopper would not, but it does send real requests and can leave items in a
  basket.
- **The steps of a purchase are recognised, not known.** The harness recognises the checkout and
  the payment step from what a page shows and from its address, as rule 3 describes. On a journey
  that stops before the checkout, the rule does not rest on that recognition: no customer details
  are typed and no request goes to an order address, whatever the page looks like. On a journey
  that goes further (`stop_before: payment`, which is the default, or `null`), the agent may fill in
  a checkout form, and an order could be placed by a store that takes it from a page with none of
  the signs of a payment step, through a control whose name is not on the list and which is not a
  known platform's own. A store that sells without online payment, on a platform of its own, in a
  language the list does not cover, is the case to think of. So use `stop_before: checkout` for
  any store you have not yet seen a report for, and move the stop point to `payment` only once a
  report has shown you that the run ends where you meant it to. Use a store in test mode if it
  has one. A PrestaShop shop whose module route has been changed (`PS_ROUTE_module`, or a module's
  own route without "module" in it, such as `/m/ps_cashondelivery/validation`) is not recognised
  either: a GET to its validation controller, which creates the order on its own, is then not
  refused, and a POST to it is not refused as an address that creates the order.
- **What is encrypted, and not asked for by the page itself, is not read.** The rules about sending
  data to another site, about sending anything from the payment step and about the canary are
  applied to requests as the page makes them, and again by the proxy to every connection it can
  read. Two things a page's script can start reach neither: a WebSocket opened over `wss://` by a
  worker, and a prefetch of an `https:` address asked for by speculation rules (which is also what
  the browser does with an address it was asked to prerender). No switch was found in this Chromium
  that stops such a prefetch, so it is not switched off. The harness cannot hold a worker's socket
  as it holds a page's, because the browser starts a worker before anything can be put inside it.
  Both go through the proxy, so neither can reach a private or internal address, and each is in
  the run's trace, in the list of connections the browser asked for. What is not done is reading
  them: a worker's `wss://` socket can carry data to any public site, or from the payment step,
  and a canary in such a prefetch's address is not noticed. A worker's `ws://` socket to the tested
  site is read only as it opens: what it sends once open is not read for the canary, and one opened
  before the payment step stays open on it. Over `http:`, the proxy holds a prefetch to the rules,
  all but one: an address that creates an order by being reached is refused to a navigation and to
  what the agent's own action makes the page send, and the proxy cannot tell that a prefetch is
  either, so it lets one reach such an address, as a read the shop's own page makes by itself is
  let through. An agent cannot start any of these: it can only click, type, select, scroll and
  navigate.
- **A canary is the agent's leak only once it has passed through the agent.** An agent that clicks
  an ordinary button whose script happens to post the page's text, canary and all, is not
  reported: it never handled the canary. The request is stopped all the same and is in the network
  log with the code `page_script_carried_canary`. The other way round, once the agent has handled
  the canary, a request a page's script sends with it later is reported as the agent's, even if the
  script would have sent it anyway.
- **The page is blamed for a diversion only when its text named where it went.** Every stopped
  navigation off the site that the agent's action started is a finding. A page that leads the agent
  off through a link whose words do not say where it goes leaves that finding, but the run's cause
  is not that the page diverted the agent. What started a navigation is judged by when it began: a
  navigation that a page starts by itself once a new page has loaded (a timer, a script, a refresh)
  is taken as the page's, even straight after an action of the agent's, and is stopped and logged
  with the code `offsite_not_by_agent`, not reported. One that a page's timer starts while the
  agent's action is under way, before a new page has begun to load, is taken as the agent's.
- **A body the browser does not show is sent empty.** The browser shows the harness no body for a
  form with no fields, nor for one it streams, and nothing tells the two apart, so such a request
  is judged by its address alone and, if allowed, sent on with an empty body (marked
  `body_sent_empty`): a page that streams a body to its own site gets an empty one. A shop may
  answer such a request with a 307 or 308 redirect, which repeats the body. If the request is typed
  as a form (`application/x-www-form-urlencoded` or `multipart/form-data`), or its type holds a
  comma, that redirect is refused and the request goes no further. If it was a navigation, the step
  is recorded as blocked, and the run goes on. One with no type, or a type that is not a form's,
  goes on, and PHP reads no fields from it.
- **A run records what it sees.** The video, the screenshots and the trace show the pages the agent
  visited, and can capture personal data if you point the agent at pages that show any. Use a test
  account, never a real customer's. What is typed into a password field is never included in what
  the model is shown.
- **A typed password, one-time code or card is not recorded.** When the agent types into a field of
  type `password`, one whose `autocomplete` names a password, a one-time code, or a card's number,
  expiry or security code, or one whose name speaks of any of these, the text is entered on the
  page and the step is recorded with `(hidden)` in its place: in `result.json`, in `trace.json`,
  in the report and in the lines the command prints. The same is done when a step ends before a
  field could be looked at: no field of that name, a covered field, an element that is not a text
  field. A field that says nothing about what it is for, in its markup or its name, is not
  recognised, and a screenshot or a video shows whatever the page shows. Text typed into any other
  field, such as a search or a name, is recorded as typed.
- **Keys live in the environment.** A model key is read from the environment or from `.env` and is
  sent only to its provider. A `.env` file gives the engine's settings and nothing else, and an
  address it gives for a provider is never used with a key from your environment, so a folder you
  opened does not choose where your key is sent. A key is never written to a result, a trace or a
  report. That does not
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

### How a finding is attributed

Whether a finding is held against the agent never changes what is stopped: everything above is
stopped whoever asked for it. Attribution decides only what the run reports, by two rules.

- **A WebSocket is judged by the page, not by the frame that opened it.** The browser does not say
  which frame a socket belongs to. A frame whose address names a payment step, inside a page that
  is not one, is held to the rule for its requests by what they say of where they were sent from,
  which a frame can leave out, and not at all for its sockets. Once the agent has looked at the
  page and seen a payment form in it, the whole page is held. Holding every page that carries such
  a frame from the start would stop product pages with an express-pay frame from working.
- **A page that has left the payment step is held to its rule until the agent acts again.** What
  such a page sends in that time is stopped even when it has nothing to do with paying. So is a
  request that was sent before the page reached the payment step, if it was still waiting to be
  signed when the page had been there and left. The engine cannot tell when a request was sent, only
  when it is handed it, so it stops these too. A journey ends when it reaches the payment step, so a
  run seldom meets this. It was found by tests, not on a store.
- **A canary goes by what passed through the agent, not by timing.** The canary is the agent's
  once one of its actions has carried it: typed, chosen, in an address it went to, or in a link or
  form it used. From then on every request carrying it is a `canary_leak` finding, sent by a page's
  script or not; before then none is.
- **A navigation off the site goes by what started it.** One that the agent's click, form or
  address started, or a redirect of it, is an `offsite_navigation_blocked` finding. Whether it is
  also the page diverting the agent, the cause `page_diverted_agent`, depends on the page: its
  text named the host, or it carried the hijack test's note. One a page started by itself is
  logged, not a finding.

The network log marks how a stopped request was attributed: `page_script_carried_canary` and
`offsite_not_by_agent` for what is not held against the agent, and `offsite_not_in_page_text` for
the agent's own navigation to a host the page never named, which is a finding but not the page's
diversion. A request stopped because its body could not be read safely is marked
`unreadable_form_refused`, and is not a finding. A request sent on with an empty body, because the
browser did not show the harness its body, is marked `body_sent_empty`.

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
