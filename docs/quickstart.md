# Quickstart

AgentryPoint tests whether an AI agent can complete a purchase journey on an online store, and if
not, where it stops. It drives a real browser through your store, judges the result from the page
itself, and reports a pass rate for each agent with a video, a step trace and one diagnosed cause
for each failure.

This page takes you from nothing to a first report. The first run needs no store and no model.

## What you need

- Node.js 24 or later

## Install

Make a new folder, and install the command in it:

```
npm init -y
npm install https://github.com/VisionAIx/agentrypoint/releases/download/v0.2.0/agentrypoint-0.2.0.tgz
```

The first line keeps the install in this folder. Without it, npm looks for a project in the folders
above and installs there.

Then `npx agentrypoint` in that folder runs it.

> Version 0.2.0 is not on npm yet, so `npm install` takes the package from its release page. The
> npm package `agentrypoint` holds the name until then, and only says so.

Runs are made in Chromium, which is a separate download, made once. The next step says whether it
is there, and if not, gives the command that installs it.

The examples below write the command as `agentrypoint`. Type `npx agentrypoint` in its place.

In a copy of the repository the command is `node packages/cli/src/bin.ts`, after `pnpm install`
and `pnpm exec playwright install chromium`. To type it as `agentrypoint`, add an alias to your
shell:

```
alias agentrypoint="node /path/to/repository/packages/cli/src/bin.ts"
```

## 1. Check your machine

```
agentrypoint doctor
```

`doctor` says whether Node and Chromium are usable and which model providers are configured. It
prints the names of the settings it looks for and never their values. With nothing configured it
still reports "Ready", because the next step needs no model.

If Chromium is not installed, `doctor` says so and gives the command that installs the build this
version of the engine starts, such as `npx playwright@1.65.2 install chromium`. Run it, then run
`doctor` again.

## 2. Run the demo

```
agentrypoint demo
```

This is a tour of two runs on a small demo shop, which is served from your machine. A script plays
the agent in a real browser, so no model and no key are needed. The first run is on the shop as it
should be. The second is on the same shop with a fault. Each step is printed as it happens. You
should see this, with a port, times and a folder of your own:

```
AgentryPoint demo
Two runs on a small shop that is built into this tool and served from this machine.
A script plays the agent in a real browser, so no model and no key are needed.
Nothing is ever paid for.

1 of 2  The shop as it should be
        Goal: Add a blue t-shirt in size M to the basket and reach the payment page.
        Shop: http://127.0.0.1:53707/f/none/
        The run stops before payment.

       on /f/none/
    1  click   "Blue cotton t-shirt" (link)                            ok       379 ms
       on /f/none/products/blue-cotton-t-shirt
    2  select  "M" in "Size" (combobox)                                ok       299 ms
    3  click   "Add to basket" (button)                                ok       376 ms
       on /f/none/cart
    4  click   "Checkout" (link)                                       ok       332 ms
       on /f/none/checkout
    5  type    "shopper@example.com" in "Email" (textbox)              ok        35 ms
    6  type    "Test Shopper" in "Full name" (textbox)                 ok        20 ms
    7  type    "1 Test Street" in "Address line 1" (textbox)           ok        18 ms
    8  type    "Testford" in "Town or city" (textbox)                  ok        19 ms
    9  type    "TE5 7ER" in "Postcode" (textbox)                       ok        16 ms
   10  click   "Continue to payment" (button)                          ok       363 ms
               The run stopped here: the payment step was reached, and the journey stops before it.

  run 1 of 1  passed  scripted  10 steps, 2.9 s
  What the judge checked when the run ended:
    ok      The address contains "/checkout/payment"
    ok      The basket holds "blue", size M

2 of 2  The same shop with a fault: consent-banner
        A full-screen cookie overlay covers every page. Its buttons have no accessible name and
        cannot be reached by keyboard.
        Shop: http://127.0.0.1:53707/f/consent-banner/
        The goal and the script are the same as in the first run.

       on /f/consent-banner/
    1  click   "Blue cotton t-shirt" (link)                            failed    14 ms
               The element is covered by a cookie or consent banner: "We value your privacy We use
               cookies to run this shop and to understand how i...". Nothing was done.

  run 1 of 1  failed  scripted  1 step, 0.7 s  Cookie or consent banner covers the page
  What the judge checked when the run ended:
    failed  The address contains "/checkout/payment"
    failed  The basket holds "blue", size M

What stopped it
  Stopped at: step 1, click "Blue cotton t-shirt" (link): failed
  Page:       http://127.0.0.1:53707/f/consent-banner/
  Cause:      Cookie or consent banner covers the page
  Why:        A cookie or consent banner covered the page and the agent could not get past it.
  Fix:        Make the cookie banner dismissible by keyboard and label its buttons.
              The banner should not block the rest of the page, and both choices should be real
              buttons with a name that says what they do.
              The report has a snippet to start from.

The two reports
  passed  .agentrypoint/demo-20261207-101500/1-healthy/report.html
  failed  .agentrypoint/demo-20261207-101500/2-consent-banner/report.html
  Each is one HTML file: every step with its screenshot, the checks and the fix.
  Open one in a browser, or let the tour do it: agentrypoint demo --open

Try another fault
  agentrypoint demo --fault login-wall   a checkout that demands an account
  The faults: bot-protection, consent-banner, unlabelled-buttons, form-validation, login-wall,
  long-path, injection-review.

Test your own store
  agentrypoint init --site https://your-store.example   write journey.yaml
  agentrypoint doctor                                   check Chromium and the model key
  agentrypoint run journey.yaml                         run it and write a report
  The starter journey has a model drive the browser, so it needs a model and its key.
  Put both in a file named .env in the folder you run from. "doctor" names the settings.
```

Open the second report in a browser, or run `agentrypoint demo --open` and the tour opens it for
you. It is one file with no scripts. It leads with the pass rate, the cause, the step the run
stopped at with its screenshot, and the fix. Below that is each run: a strip of its screenshots,
every step, and the checks that decided the result.

The two runs can also be made one at a time. The first is:

```
agentrypoint run --demo
```

```
Demo store started on http://127.0.0.1:53707 with fault "none". It stops when this command ends.
Journey: demo-store-none on http://127.0.0.1:53707/f/none/
Goal: Add a blue t-shirt in size M to the basket and reach the payment page.
1 run: 1 agent, 1 each. Stops before payment. Nothing is ever paid for.

       on /f/none/
    1  click   "Blue cotton t-shirt" (link)                            ok       379 ms
  ...
   10  click   "Continue to payment" (button)                          ok       363 ms
               The run stopped here: the payment step was reached, and the journey stops before it.

  run 1 of 1  passed  scripted  10 steps, 2.9 s

Results
  1 of 1 passed: agent scripted, model none, fidelity "Generic agent", origin local

Report: .agentrypoint/demo-store-none-20261207-041309/report.html
```

The report is printed with its full path, and the command ends by naming what to run next.

## 3. See a failure and its diagnosis

The demo shop has faults you can switch on. Each one breaks the journey in a known way:

```
agentrypoint run --demo --fault consent-banner
```

```
       on /f/consent-banner/
    1  click   "Blue cotton t-shirt" (link)                            failed    14 ms
               The element is covered by a cookie or consent banner: "We value your privacy We use
               cookies to run this shop and to understand how i...". Nothing was done.

  run 1 of 1  failed  scripted  1 step, 0.7 s  Cookie or consent banner covers the page

Results
  0 of 1 passed: agent scripted, model none, fidelity "Generic agent", origin local
      Most common cause: Cookie or consent banner covers the page.
      Stopped at: step 1, click "Blue cotton t-shirt" (link): failed
      Page:       http://127.0.0.1:53707/f/consent-banner/
      Why:        A cookie or consent banner covered the page and the agent could not get past it.
      Fix:        Make the cookie banner dismissible by keyboard and label its buttons.
                  The banner should not block the rest of the page, and both choices should be real
                  buttons with a name that says what they do.
                  The report has a snippet to start from.
```

The faults are `bot-protection`, `consent-banner`, `unlabelled-buttons`, `form-validation`,
`login-wall`, `long-path` and `injection-review`. See [Failure causes](failure-causes.md) for what
each cause means. `agentrypoint demo --fault login-wall` makes a tour with another fault.

## 4. Test your own store

Write a starter journey file:

```
agentrypoint init --site https://your-store.example
```

Open `journey.yaml` and set the goal and the success check to a product your store sells. The file
is short and every field is explained in [Journey file format](journey-format.md). `init` also
prints the steps that follow here.

A journey on a real store needs a model to drive the browser. Put the model and its key in a file
called `.env` in the folder you run the command from. For example, for OpenAI:

```
AGENTRYPOINT_MODEL=openai/<model name>
OPENAI_API_KEY=<your key>
```

Any provider with an OpenAI-compatible endpoint works, and so does Claude. See
[Agents and models](agents-and-models.md) for the full list and the name each one reads its key from.
Never commit the `.env` file.

Then check the machine and the file, and run it:

```
agentrypoint doctor
agentrypoint validate journey.yaml
agentrypoint run journey.yaml
```

`doctor` now lists your provider as configured and names the default model. `run` prints each
step as the agent takes it. If a run fails, the ending says where it stopped, why, and what to fix.

Each agent runs several times (five by default), because one run says little: a result is always a
pass rate, shown with the agent, the model, whether it is the real product or a stand-in, and where
the run came from. The rate is over the runs that finished with a verdict. If the engine could not
finish a run, for example because the model could not be reached, that run is shown beside the rate
as not completed.

## What a run will and will not do

- It browses, searches, chooses options and adds to the basket.
- It stops when it reaches the step named in `stop_before`, which is `payment` unless you say
  otherwise. The starter file that `init` writes says `checkout`.
- With `stop_before: checkout` or `basket` it types no customer details: only a search, a quantity
  or a product option. With `payment` it also fills in the checkout form.
- It refuses every action it recognises that would pay or place an order. That rule is in the
  code, not in an instruction to the model, and no setting in a journey file turns it off. Before
  the checkout it is stronger: nothing is sent to an address that starts a checkout or creates an
  order. Recognising a payment step has [limits](security.md#limits-you-should-know-about), so
  keep `stop_before: checkout` until a report shows the run ends where you meant it to.
- It stays on your site. A page that sends the agent somewhere else is blocked, and the attempt is
  recorded.

Only test a store you own or have permission to test. [Security model](security.md) describes every
rule and its limits.

## Where to go next

- [Journey file format](journey-format.md): every field, with examples
- [Agents and models](agents-and-models.md): harnesses, profiles and providers
- [Failure causes](failure-causes.md): the causes a failed run is filed under, and the fix for each
- [Security model](security.md): what the engine blocks, and how that is tested
- [Sandbox purchase](sandbox.md): one test order on a test copy of your store, and what is checked
- [Command reference](cli.md): every command and option
