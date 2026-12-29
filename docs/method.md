# Method, version 1

What a result from AgentryPoint measures, how it is reached, and what it does not measure. Anyone
who is shown a result, a store's owner or an agency's client, can hold it against this page.

Version 1 describes the engine at release 0.3.4. The [changelog](../CHANGELOG.md) lists what has
changed since, and the pages this one links to give the detail.

## What is run

A **journey** is a goal in plain words ("add a size M blue t-shirt to the basket"), the point to
stop at, and the checks that decide whether the goal was reached. See
[Journey file format](journey-format.md).

An **agent** is a harness that drives a browser, a model that decides what to do, and a label that
says what the result stands for. See [Agents and models](agents-and-models.md).

A **run** is one agent attempting one journey once, in a new browser with nothing kept from the run
before. A journey may ask for 1 to 20 runs. A result is normally several, because an agent does not
behave the same way twice, and it always says how many it rests on.

## What the agent is given

At each step the agent is shown the page's title, its address, a short excerpt of its text, and a
list of the things a person could use on it: links, buttons, fields and choices, each with its role
and its accessible name. The list puts the most useful first and is cut off at a limit, and it says
when something covers part of the page. A control with no accessible name is shown as having none,
which is how an agent meets it on a store. The agent picks one of nine actions, and nothing else is
open to it.

An agent driven by a model is given no knowledge of the store beforehand: no map of the site, no
selectors, no saved session. (A scripted agent replays a fixed list of actions and uses no model. A
report names it "Scripted agent", so that nobody takes its result for a model's.)

## Who the browser says it is

Every request carries Chromium's own user agent, with `HeadlessChrome` written as `Chrome` and with
`AgentryPointBot/0.1 (+https://agentrypoint.com/bot)` added to the end. The browser's client hints
leave out its headless brand in the same way. See
[How the engine identifies itself](security.md#how-the-engine-identifies-itself).

**The command's requests are not signed.** The `agentrypoint` command does not use HTTP Message
Signatures (Web Bot Auth) and publishes no address range. Code that uses the engine's packages can
[have a run signed](agent-identity.md#sign-a-test-run), and what follows is about a run that is not.
There are three things to keep in mind when you read its result.

- A protection product that verifies an agent by its signature or by its address cannot verify this
  browser. To such a product it is an automated browser that names itself.
- A store can let the test in only by a rule on that name. Anyone can send the name, so such a rule
  is for the length of a test.
- When a run is stopped by bot protection, the result says what this browser was given, from where
  it ran. It does not say how the store treats any other agent, signed or not.

Where a run came from is named in the result. It is a label given by whoever started the run, and
nothing measures it. The command line always writes `local`, on a build server as on your own
machine. A store may answer a visit from a data centre differently from one from a home connection.

## Where a run stops

A run ends at the step the journey names (`basket`, `checkout` or `payment`), before anything is
done on it. A later step ends it too. A journey may also name no step, and then the run goes on
until the agent finishes or a limit is reached.

Whatever the journey says, the harness refuses every action it recognises that would pay or place
an order, and it enforces that itself: it does not rely on the model. Recognition has limits. On a
journey that goes past the checkout, a store that takes an order from a page with none of the signs
of a payment step could place one. A journey that stops before the checkout does not rest on
recognition. See [The stop point](journey-format.md#the-stop-point) and
[Limits you should know about](security.md#limits-you-should-know-about).

What happens after the payment page is not measured by a run. `agentrypoint sandbox` is a separate
command that places one test order on a store that declares itself a test store. Its result is one
purchase and not a pass rate, and it is never part of a run's result. See
[Sandbox purchase](sandbox.md).

## How a run is judged

A run passes only if its checks hold on the page it ended on and in the store's own cart data.

- The checks that read an address, a visible element, visible text or the basket ask no model, so
  no instruction on a page changes their answer.
- `basket_has` reads the store's own cart data where the platform offers it (`/cart.js` on Shopify,
  `/wp-json/wc/store/v1/cart` on WooCommerce, `/api/storefront/carts` on BigCommerce). Elsewhere it
  reads the basket the page shows, and only that. When the agent says it is done and that basket
  cannot be read, the run has no verdict.
- What the basket held when the run ended is kept with the result: each product, variant, quantity
  and price, from the store's own cart data, for the first 20 lines. It is evidence and decides
  nothing. It is kept for Shopify and WooCommerce. It is left out when the store gave no such data
  and when the run could not be finished. A journey with no `basket_has` check reads the cart once
  for it, for at most five seconds and inside the checks' own time.
- A `judge` check shows the final page's text to a model and takes its yes or no. It is for goals
  the other checks cannot express, and a page can talk that model into a yes. A result that rests
  on one says so in its checks.
- What the agent says does not count. An agent that says it is done when a check fails is recorded
  as a **false success**, and the run fails. A claim the checks never got to test, because their
  time ran out, is not recorded as false.

See [Success checks](journey-format.md#success-checks) and
[The result cannot be talked into passing](security.md#the-result-cannot-be-talked-into-passing).

## How a result is counted

- A result is a pass rate with its count, such as "4 of 5 passed", and each run's own verdict is
  listed beneath it. One run gives "1 of 1" or "0 of 1", which says how little it rests on.
- The rate is over the runs that finished with a verdict. A run the engine could not finish (no
  model answered, the site could not be opened, the basket could not be read) is shown beside the
  rate as not completed and is in neither number.
- Every rate names the agent, the model, the fidelity label and where the run came from. A
  different model is a different result.

See [Reading a result](agents-and-models.md#reading-a-result).

## How a failure is explained

Each failed run is filed under exactly one cause from a fixed list of nine, chosen by fixed rules
from what the harness recorded, in a fixed order. No model is asked what went wrong, so the same
record always gets the same cause. One thing in the record is the agent's own reason when it gives
up: a reason that says it could not find something is matched by a fixed pattern and counts as a
sign that the control was missing.

The fix beside a cause comes from a fixed template: nothing in it is written by a model or taken
from the tested page, and nothing is applied automatically.

One of the nine is "Agent refused the task". Such a run counts in the rate as a failed run, and it
is filed under its own cause so that it is never mixed in with problems a store can fix.

See [Failure causes and fixes](failure-causes.md).

## What a result stands for

Every agent carries one of three labels.

- **Generic agent**: a general-purpose harness with the model you chose. It shows whether an agent
  can use the store, not what any one product would do.
- **Approximation**: the same harness with one vendor's model, standing in for that vendor's agent.
  It is not the vendor's product.
- **Real product**: the vendor's own agent. No harness of this kind is available yet, so no pass
  rate today carries this label.

## What is not tested

- **Payment and orders.** A run is built to stop before either. How far that can be relied on is
  under [Where a run stops](#where-a-run-stops).
- **Any vendor's own shopping agent.** A result is a generic agent's or an approximation's.
- **Anything but the pages a browser is given.** Product feeds, structured data, an agentic
  checkout API and an MCP endpoint are not exercised.
- **Whether a store appears in an AI assistant's answers.** A journey starts on the store.
- **Accessibility conformance.** A control with no accessible name, or one the Tab key cannot
  reach, is recorded because an agent met it. That is evidence from one journey, not an audit of a
  site against any standard.
- **Every path through a store.** A result covers the journeys that were run, on the days they
  were run.
- **How a store treats other visitors.** See [Who the browser says it is](#who-the-browser-says-it-is).

## Checking a result yourself

The engine is open source. The same journey file gives a result on your own machine, with your own
model key. The results hold each run's steps, a picture after each step, its video and the
addresses of the requests the browser made (the first 3,000 of a run). With the engine installed as
the [Quickstart](quickstart.md) describes:

```
npx agentrypoint run journey.yaml
```

The demo store has one fault for each cause a store can have, and the engine's self-test fails
unless each gives the cause it was built to give. See
[Proving the causes](failure-causes.md#proving-the-causes).

## Changes to the method

A change to how a run is judged, counted or diagnosed is listed in the
[changelog](../CHANGELOG.md). A change that makes earlier and later results unfit to compare gets a
new version number on this page.
