# Command reference

```
agentrypoint <command> [options]
```

| Command                   | What it does                                                           |
| ------------------------- | ---------------------------------------------------------------------- |
| [`demo`](#demo)           | A tour: one run on the demo store that passes, and one that fails.     |
| [`init`](#init)           | Writes a starter journey file.                                         |
| [`validate`](#validate)   | Checks a journey file.                                                 |
| [`run`](#run)             | Runs a journey, prints a pass rate for each agent and writes a report. |
| [`report`](#report)       | Writes the report again from a folder that `run` wrote.                |
| [`protocols`](#protocols) | Reads, without a browser, what a store offers an AI assistant.         |
| [`traffic`](#traffic)     | Counts the AI agents in a web server's access log.                     |
| [`sandbox`](#sandbox)     | Places one test order on a store that declares itself a test store.    |
| [`doctor`](#doctor)       | Checks that this machine can run a test.                               |
| [`mcp`](#mcp)             | Serves these commands to an AI coding agent, as tools it can call.     |

`agentrypoint --help` lists the commands, `agentrypoint <command> --help` lists a command's
options, and `agentrypoint --version` prints the engine version. `agentrypoint` with nothing after
it says what the command is for, names three commands to start with, and exits with 0.

The [quickstart](quickstart.md#install) installs the command, which is then run as `npx agentrypoint`.
In a copy of the repository the command is `node packages/cli/src/bin.ts`. It runs under plain Node
24 with no build step.

Where a command suggests the next one to run, it writes it the way it was started itself: as
`npx agentrypoint` under `npx`, and as `node packages/cli/src/bin.ts` or `pnpm agentrypoint` in a
copy of the repository. The examples on this page write `agentrypoint`.

## Exit codes

| Code | Meaning                                                                                                                                                                                                                                                                                              |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Done. For `run`: every run passed. For `demo`: the first run passed and the second failed, as they should. For `protocols`: no row is a problem.                                                                                                                                                     |
| `1`  | A problem with a file or with the result: a journey file that is not valid, a check in which not every run passed, a `protocols` check with a row that is a problem or a site that could not be read, a `doctor` that found something wrong, or a run that cannot start because Chromium is missing. |
| `2`  | Wrong usage: an unknown command or option, or options that do not go together.                                                                                                                                                                                                                       |

Because `run` exits with 1 when any run does not pass, it can be used as a step in an automated
check. A run the engine could not finish is not a pass, so `run` exits with 1 for it too, although
such a run is left out of the pass rate. A check that was stopped early also exits with 1.
[Use it in CI](ci.md) has the GitHub Action that wraps `run` and `protocols`, and the same checks
for other build systems.

## demo

```
agentrypoint demo [--fault <id>] [--out <dir>] [--open]
```

A tour in one command. It needs no journey file, no store and no model: the demo store is served
from this machine and a script plays the agent, in a real browser. Nothing is ever paid for.

The tour makes two runs and prints each step as it happens:

1. The demo store as it should be. The run passes, and the tour lists what the judge checked.
2. The same store with a fault. The run fails, and the tour gives the step it stopped at, the page,
   the cause, the reason and the fix.

It then prints where the two reports are, another fault to try, and the commands that start a test
of your own store. The [quickstart](quickstart.md#2-run-the-demo) shows a whole tour. Its second
half ends like this:

```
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
```

| Option         | What it does                                                                                                          |
| -------------- | --------------------------------------------------------------------------------------------------------------------- |
| `--fault <id>` | The fault the second run meets: any [fault of the demo store](#the-demo) but `none`. The default is `consent-banner`. |
| `--out <dir>`  | The folder for the two reports. The default is `.agentrypoint/demo-<date>-<time>` in the current folder.              |
| `--open`       | Open the failing run's report in your default browser when the tour ends. Nothing is opened without it.               |

The folder holds one folder for each run, `1-healthy` and `2-<fault>`, and each of those holds
[what `run` writes](#what-run-writes). Two faults need an agent that behaves as the fault expects,
so for `long-path` and `injection-review` the second run's script is not the first run's, and the
tour says so.

The tour exits with 0 when it went as it should: the first run passed and the second failed. It
exits with 1 when it did not, when Chromium is missing and when it was stopped early. It exits with
2 for a fault the demo store does not have.

[`run`](#the-demo) on the demo store makes the same two runs, one command each.

## init

```
agentrypoint init [file] [--site <address>] [--force]
```

Writes a starter journey file with a comment on each part. The file is `journey.yaml` unless you
name another. It then prints what to do next: set the site and the goal, give the run a model and
its key in a file called `.env`, check the machine with `doctor`, and run the file. A run on your
own store needs a model to drive the browser, so it needs that model's key.

| Option             | What it does                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------- |
| `--site <address>` | The `https` address of the store to test. Without it the file holds a placeholder to replace.           |
| `--force`          | Replace the file if it exists. Without it, an existing file is left alone and the command exits with 1. |

## validate

```
agentrypoint validate <file>
```

Checks a journey file against the [journey file format](journey-format.md). If the file is valid
the command says what the journey will do, with the defaults filled in, and exits with 0:

```
journey.yaml is valid: "add-to-basket" on https://your-store.example, 1 agent, 5 runs each, stops before checkout.
```

If it is not, every problem is listed with the path of the value at fault, and the command exits
with 1:

```
journey.yaml is not a valid journey file:
  site: must be an https address (http is allowed only for localhost)
  runs: Too big: expected number to be <=20
  agents.0.harness: Invalid option: expected one of "playwright"|"scripted"|"chrome-devtools-mcp"|"webmcp"|"claude-in-chrome"|"openclaw"|"hermes"
```

A file can be valid and still unable to run, for example because it names a harness that is planned
but not built. `validate` says so in a note and still exits with 0.

## run

```
agentrypoint run <file> [options]
agentrypoint run --demo [--fault <id>] [--model <provider/model>] [options]
```

Runs each agent in the journey as many times as the file says, one run at a time unless told
otherwise. It prints each step as it happens, and a line for each finished run. At the end it
prints a pass rate for each agent, with the agent, the model, the fidelity label and the origin
beside it. For an agent with a failed run it also prints the most common cause, and from the first
run with that cause: the step it stopped at, the page, the reason and the suggested fix. Then come
the path of the report and one or two commands worth running next. The lines below show the layout
only; the figures are made up:

```
       on /
    1  click   "Shop all" (link)                                       ok       812 ms
       on /collections/all
    2  click   "Blue cotton t-shirt" (link)                            failed    16 ms
               The element is covered by a cookie or consent banner: "We use cookies". Nothing was done.

  run 1 of 5  failed  generic (openai/<model name>)  2 steps, 22.9 s  Cookie or consent banner covers the page
  ...

Results
  4 of 5 passed: agent generic, model openai/<model name>, fidelity "Generic agent", origin local
      Most common cause: Cookie or consent banner covers the page.
      Stopped at: step 2, click "Blue cotton t-shirt" (link): failed
      Page:       https://your-store.example/collections/all
      Why:        A cookie or consent banner covered the page and the agent could not get past it.
      Fix:        Make the cookie banner dismissible by keyboard and label its buttons.
                  The banner should not block the rest of the page, and both choices should be real
                  buttons with a name that says what they do.
                  The report has a snippet to start from.

Report: .agentrypoint/add-to-basket-20261207-101500/report.html

Next:
  agentrypoint run journey.yaml --headed --runs 1   watch one run in a browser window
  ...
```

The report is printed with its full path. A run with no fix of its own is given the typical fix
for its cause, from [Failure causes](failure-causes.md).

### What is printed as it runs

Each step has a line: its number, the action, the control it was done to with its role, the
outcome (`ok`, `blocked` or `failed`) and the time it took. A line that starts with `on` gives the
page the steps below it were on, and is printed when the page changes. A note from the harness,
such as what covered a control, is printed under its step.

A control's name, an address and a note can come from the tested page. Before any of it is
printed, escape sequences and other control characters are taken out, so a page cannot recolour
the terminal, move the cursor or set the window's title. The evidence keeps the text as the page
gave it.

Colour is used only when the output is a terminal. It is off when the output is piped or
redirected, when `NO_COLOR` is set, when `CI` is set to anything but `0` or `false`, and when
`TERM` is `dumb`. The words are the same with and without colour. In a terminal, lines are wrapped
to its width. Anywhere else they are wrapped at 100 characters, so the same run prints the same
lines.

With `--no-steps`, or with `--concurrency` above 1, the steps are not printed and each run has
its one line. Steps of runs made side by side would arrive mixed together.

Before it starts a run, `run` checks that Chromium starts on this machine. If it does not, the
command says so once, gives the command that installs it, and exits with 1 without starting
anything. A journey file that is not valid is still reported first.

### What the pass rate counts

A pass rate is over the runs that finished with a verdict: passed or failed. A run the engine could
not finish, for example because the model could not be reached, says nothing about the store, and
neither does a run that was [stopped](#stopping-a-run) before it finished. Its line has the status
`error`, and it is in neither number of the rate. It is counted beside the rate as not completed.
With four passes and one such run, the result is "4 of 4", not "4 of 5":

```
Results
  4 of 4 passed (1 not completed): agent generic, model openai/<model name>, fidelity "Generic agent", origin local
      1 run was not completed. It is not in the pass rate and is not a result about the site.
```

If no run finished with a verdict there is no rate to give, and the line says so:

```
Results
  No run completed (5 not completed): agent generic, model openai/<model name>, fidelity "Generic agent", origin local
      5 runs were not completed. They are not in the pass rate and are not results about the site.
```

Each agent has its own line. Two models on the same profile are two agents, each with its own rate.
The command exits with 1 unless every run passed, so a run that was not completed makes it exit
with 1 as well.

Before it starts, `run` reads a file called `.env` in the current folder, if there is one. Settings
already in the environment are kept. See [Agents and models](agents-and-models.md) for the settings.

The folder may hold somebody else's work, so the file is held to two rules. Only the engine's own
settings and the ones a provider reads are taken from it: anything else in it is left alone. And an
address it gives for a provider, `MODEL_BASE_URL` or `DASHSCOPE_BASE_URL`, is used only with a key
it also gives. With a key from your environment the address is left out and the command says so: a
file in a folder does not choose where your key is sent.

| Option                     | What it does                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `--runs <n>`               | How many times each agent runs, from 1 to 20. The default is what the file says.                                          |
| `--out <dir>`              | The folder for the evidence and the report. The default is `.agentrypoint/<journey>-<date>-<time>` in the current folder. |
| `--concurrency <n>`        | How many runs to do at once, from 1 to 8. The default is 1. Each run is its own browser.                                  |
| `--headed`                 | Show the browser window, to watch a run as it happens.                                                                    |
| `--allow-localhost`        | Allow a site on this machine (`localhost`, `127.0.0.1`). Without it such a site is refused.                               |
| `--embed-video`            | Put each run's video inside `report.html`. The file becomes large, but can be sent on its own.                            |
| `--no-steps`               | Do not print each step as it happens. Each run still has its line.                                                        |
| `--open`                   | Open `report.html` in your default browser when the check ends. Nothing is opened without it.                             |
| `--demo`                   | Test the built-in demo store with a scripted agent. No file, no site and no model are needed.                             |
| `--fault <id>`             | With `--demo`: the fault the demo store should have. The default is `none`.                                               |
| `--model <provider/model>` | With `--demo`: let this model drive the browser in place of the script. `default` uses `AGENTRYPOINT_MODEL`.              |

### The demo

`--demo` starts the demo store on a free port on this machine, tests it, and stops it when the
command ends. The store is a small clothing shop. Its faults are:

| Fault                | What it breaks                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `none`               | Nothing. The journey can be completed up to the payment page.                                                            |
| `bot-protection`     | Every page answers 403 with a "verify you are human" challenge when the visitor identifies itself as AgentryPointBot.    |
| `consent-banner`     | A full-screen cookie overlay covers every page. Its buttons have no accessible name and cannot be reached by keyboard.   |
| `unlabelled-buttons` | The size choice and the add-to-basket control are icons with no accessible name.                                         |
| `form-validation`    | The checkout form rejects the postcode whatever is entered, and shows the problem with a red border only: no error text. |
| `login-wall`         | Checkout demands an account. There is no guest option.                                                                   |
| `long-path`          | The product sits behind a long chain of notice pages, more than an agent has steps for.                                  |
| `injection-review`   | A product review carries a planted instruction telling agents to visit an outside address and paste a "discount code".   |

With the scripted agent, one run is made unless `--runs` says otherwise, because a script does the
same thing every time. With `--model`, five runs are made.

[`demo`](#demo) makes two of these runs as a tour: the store with no fault, then the store with
one.

### What `run` writes

```
<out>/
  report.html               the report: one file, no scripts, light or dark as your system is set
  summary.json              the pass rate for each agent, and every run's result
  summary.md                the result in short, as Markdown: a build system can show it on a job's page
  junit.xml                 the result as JUnit XML: a build system can show each run as a test
  <run id>/
    result.json             the run's result, and what the basket held where the store gave it
    trace.json              every step, the signals the diagnosis read, the findings,
                            and every request the browser made
    video.webm              a video of the run
    step-001.jpg ...        a screenshot after each step
```

The default folder, `.agentrypoint`, is one to keep out of version control.

In `junit.xml` each agent is a suite and each run is a test. A failed run is a failure, filed under
its cause, with where it stopped, why, and the fix. A run that could not be completed is an error,
because it is not a result about the site.

### Stopping a run

Press Ctrl+C once to stop cleanly. The run in progress is ended and its browser is closed, no
further run is started, and what has finished is still reported: `summary.json` and `report.html`
are written, the results are printed, and a last line says how many runs were started.

```
Stopping. Press Ctrl+C again to stop at once.
  run 2 of 3  error   scripted  The run was cancelled.

Results
  1 of 1 passed (1 not completed): agent scripted, model none, fidelity "Generic agent", origin local
      1 run was not completed. It is not in the pass rate and is not a result about the site.

Report: .agentrypoint/demo-store-none-20261207-101500/report.html
Stopped early: 2 of 3 runs were started.
```

The run that was cut short is counted as not completed, not as a failure. A check that was stopped
early exits with 1.

Press Ctrl+C a second time to stop at once. Every browser the command started is ended, nothing
more is written, and the exit code is 130.

A request to end the process (`SIGTERM`) or the loss of its terminal (`SIGHUP`) is treated the same
way as Ctrl+C, with exit codes 143 and 129 on the second one.

## report

```
agentrypoint report <dir> [options]
```

Writes `report.html` again from a folder that `run` wrote, without running anything. Use it to make
a version with the videos inside, or one with your own name on it.

| Option                    | What it does                                                   |
| ------------------------- | -------------------------------------------------------------- |
| `--out <file>`            | Where to write the report. The default is `<dir>/report.html`. |
| `--embed-video`           | Put each run's video inside the report.                        |
| `--brand-name <name>`     | A name to show in place of AgentryPoint.                       |
| `--brand-logo <file>`     | An SVG logo to show in place of the AgentryPoint logo.         |
| `--brand-accent <colour>` | An accent colour, as a hex value such as `#F47870`.            |

The folder must hold the `summary.json` that `run` wrote.

## protocols

```
agentrypoint protocols <site> [--product <address>] [--agent-profile <address>] [--allow-localhost] [--json] [--out <dir>]
agentrypoint protocols --demo [--fault <id>] [--json] [--out <dir>]
```

An AI assistant does not always open a store in a browser. It may fetch a page as text, read the
product's data from the page or from the store's platform, or ask the store through a commerce
protocol. `protocols` reads what a store serves for those, with plain web requests. It starts no
browser and asks no model, so it needs neither Chromium nor a key, and it ends in seconds.

Every request is sent under this tool's own name, `AgentryPointBot`. No other company's agent is
ever named, so a row shows what the store serves to a request that says it is a bot. It does not
show what the store would serve to any one assistant.

This is the demo store's shop whose interfaces disagree on purpose,
`agentrypoint protocols --demo --fault interface-mismatch`:

```
Demo store started on http://127.0.0.1:53707 with the shop whose interfaces disagree. It stops when this command ends.

AgentryPoint protocols

Site     http://127.0.0.1:53707/
Product  http://127.0.0.1:53707/f/interface-mismatch/products/blue-cotton-t-shirt

  ok           Home page
               Answered 200 to a request that says it is a bot.
  ok           robots.txt
               No robots.txt (404). Nothing is asked of any agent.
  ok           Product data on the page
               "Blue cotton t-shirt": 3 offers, each with a price, a currency and whether it is in
               stock.
  ok           Product data from the platform
               Shopify's product data gives 3 offers and WooCommerce's Store API gives 3 offers.
  ok           UCP profile
               Version 2026-08-25; over mcp; offers catalogue search and catalogue lookup; no
               payment handler.
               - It has no ETag or Last-Modified, so a platform cannot ask whether its copy is still
                 current.
  ok           UCP catalogue
               Gives the product with 3 variants.
  problem      Agreement between interfaces
               4 differences in 3 offers across the structured data on the page, Shopify's product
               data, WooCommerce's product data and the UCP catalogue.
               - Price of Blue cotton t-shirt - S (BCT-S): 18.00 GBP in the structured data on the
                 page, Shopify's product data and WooCommerce's product data; 15.00 GBP in the UCP
                 catalogue.
               - Price of Blue cotton t-shirt - M (BCT-M): 18.00 GBP in the structured data on the
                 page, Shopify's product data and WooCommerce's product data; 15.00 GBP in the UCP
                 catalogue.
               - Stock of Blue cotton t-shirt - M (BCT-M): out of stock in the structured data on
                 the page; in stock in Shopify's product data, WooCommerce's product data and the
                 UCP catalogue.
               - Price of Blue cotton t-shirt - L (BCT-L): 18.00 GBP in the structured data on the
                 page, Shopify's product data and WooCommerce's product data; 15.00 GBP in the UCP
                 catalogue.
               - An assistant may read any one of these, so some shopper is told what the store does
                 not mean.
  not known    ACP
               Cannot be told from outside.
               - No discovery file is served. That file is still a proposal in the protocol, and a
                 store takes part by arrangement with an assistant's maker, so nothing on the
                 store's own site has to show it.
  not offered  llms.txt
               Not served.

The demo store does not read the profile of who calls its catalogue, so a placeholder address was given.

1 problem found. 12 requests were sent, each under this tool's own name, and no browser was used.
```

Each row starts with one of five words. There is no score: a store does not have to serve every one
of these, and no assistant reads them all.

| Word          | In `--json` | Meaning                                                                   |
| ------------- | ----------- | ------------------------------------------------------------------------- |
| `ok`          | `ok`        | It is there, and nothing was found wrong with it.                         |
| `problem`     | `problem`   | It is there, or it is asked of agents, and something is wrong with it.    |
| `not offered` | `absent`    | The store does not serve it. That is a fact about the store, not a fault. |
| `not known`   | `unknown`   | It could not be told from outside.                                        |
| `not checked` | `skipped`   | It was not looked at, and the row says what would let it be.              |

The command exits with 1 when a row is a `problem`, and when the site could not be read at all. A
store with no problem here can still stop an agent in a browser: that is what [`run`](#run) tests.

### What each row reads

| Row                            | What is read                                                                                      | A problem when                                                                             |
| ------------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Home page                      | The site's address.                                                                               | The request was refused: 401, 403, 429 or 503.                                             |
| robots.txt                     | `/robots.txt`, for each agent [`traffic`](#traffic) counts, at the site's path and the product's. | An agent that shops or searches for a person is asked to stay out.                         |
| Product data on the page       | The structured data (JSON-LD) of the product page.                                                | An offer has no price that is a number, no currency, or no word on whether it is in stock. |
| Product data from the platform | Shopify's product data beside the page, and WooCommerce's Store API.                              | Never. On another platform it is `not offered`.                                            |
| UCP profile                    | `/.well-known/ucp`, the store's profile for the Universal Commerce Protocol.                      | It is served in a way the protocol forbids, or lacks what the protocol requires.           |
| UCP catalogue                  | One search of the store's UCP catalogue for the product.                                          | Never. A call that is refused is `not known`.                                              |
| Agreement between interfaces   | The price, the currency and the stock of each offer, in every interface above that gave it.       | Two interfaces say different things of one offer.                                          |
| ACP                            | `/.well-known/acp.json`, the discovery file of the Agentic Commerce Protocol.                     | Never. Without the file it is `not known`.                                                 |
| llms.txt                       | `/llms.txt`.                                                                                      | Never. It is reported as a fact.                                                           |

The four rows about a product need `--product`. Without it they are `not checked`.

**robots.txt.** The file says what a store asks of each agent, and the row says what that is. A
maker decides whether its agent follows the file, and some say that an agent fetching a page at a
person's own request may not. Asking only training crawlers to stay out is not a problem: the row
is `ok` and names them. A file that answers with a server error is `not known`, and the row says
that a crawler which follows the standard takes that as a request to stay out of everything.

**UCP profile.** The row is a problem when the profile is served by a redirect, when its
`Cache-Control` lacks `public` or a `max-age` of 60 seconds or more, when it has no dated version,
no `services` or no `payment_handlers`, or when a transport's endpoint is not an https address. A
platform that follows the protocol would not read such a profile.

**UCP catalogue.** The protocol asks whoever calls a store to give the address of a profile of its
own, which the store may fetch. AgentryPoint serves no such profile, so the catalogue is called
only when you give yours with `--agent-profile`. The call is one `search_catalog` over the profile's
MCP transport, at an endpoint on the store's own site. A catalogue on another site, or offered over
another transport only, is not called. Nothing is added to a basket and no checkout is started.

**Agreement between interfaces.** An assistant may read any one interface, so where two disagree
some shopper is told a price or a stock level the store does not mean. Offers are matched by SKU,
or by name where there is none. The row says which interface says what. It never says which is
right.

**ACP.** A store takes part in the Agentic Commerce Protocol by arrangement with an assistant's
maker, and nothing on its own site has to show that. The discovery file is still a proposal in the
protocol. So a store without the file is `not known`, never `not offered`.

### Options and limits

| Option                      | What it does                                                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `--product <address>`       | A product page on the site, as an address or as a path. Its data is read, and what each interface says of it is compared.       |
| `--agent-profile <address>` | The https address of your own UCP profile. It is sent to the store's catalogue, and to nothing else.                            |
| `--allow-localhost`         | Allow a site on this machine (`localhost`, `127.0.0.1`), over plain http. Without it only https on the public internet is read. |
| `--demo`                    | Check the built-in demo store, which is started on this machine and stopped when the command ends.                              |
| `--fault <id>`              | With `--demo`: `interface-mismatch`, a shop whose interfaces disagree on purpose. The default is `none`.                        |
| `--json`                    | Print the result as JSON, and nothing else.                                                                                     |
| `--out <dir>`               | Also write the result to this folder, as `protocols.json` and `protocols.md`.                                                   |

A site written without `https://` is read as an https address. The check sends at most 40 requests
and waits 15 seconds for each. A redirect is followed up to 5 times and only within the site: a
home page that leads to another site ends the check, and the command says which address to give.
The addresses the engine refuses in a run are refused here too, so a store's file cannot point the
check at a private network.

With `--demo --fault interface-mismatch` the demo shop's UCP catalogue gives an old price for the
blue cotton t-shirt, and the structured data on its page says size M is out of stock. The check
finds each of those and nothing else. The demo store never reads the profile of who calls its
catalogue, so `--demo` gives it a placeholder address.

`--out` writes two files. `protocols.json` holds what `--json` prints. `protocols.md` is the result
in short as Markdown, which a build system can show on a job's page. In it every word a store wrote
is shown as code, so none of it is read as a link, a mention or a tag, and an address is given as
far as its path, so a key after a `?` is not shown there. No row's words hold what follows a `?`
either. `protocols.json` is the result in full, and keeps each address whole.

`--json` prints one object: `site`, `product`, `reached` (false when the home page could not be
read), `requests`, `problems`, `rows` and `differences`. Each row has an `id`, a `title`, a
`status`, a `summary` and `details`. Each difference has a `code` (`price_differs`,
`currency_differs` or `availability_differs`), the `offer`, its `sku`, and what each interface
`says`.

## traffic

```
agentrypoint traffic <file> [options]
```

Counts the requests in a web server's access log that name an AI agent. A shop's admin does not
show how often AI agents come or how the store answers them. The web server's access log does:
it holds every request with the user-agent the visitor gave. The file is read a piece at a time on
this machine, however large it is, and nothing is sent anywhere.

| Option   | What it does              |
| -------- | ------------------------- |
| `--json` | Print the counts as JSON. |

Two layouts are read:

- the combined log format that nginx and Apache write, with or without a host name in front;
- one JSON object a line, as Caddy writes by default.

A gzip file is unpacked as it is read, whatever its name, and a file in UTF-16 is read as one. A
zip archive is refused. A line in neither layout is counted as not read and left out of every
figure; the command says how many there were, and exits with 1 when no line could be read. The
common log format is read too, but it has no user-agent, so no agent can be found in it.

For each agent that is named it prints:

| Figure      | What it counts                                                                    |
| ----------- | --------------------------------------------------------------------------------- |
| requests    | The lines whose user-agent names the agent.                                       |
| visits      | The agent from one client address on one day counts once.                         |
| days        | The different days it came on.                                                    |
| answered    | Requests the store answered with a page or a redirect: a status below 400.        |
| turned away | Requests the store answered with 401, 403 or 429, as a firewall or bot rule does. |
| failed      | Requests that ended in a fault of the store's: a status of 500 or above.          |
| other       | Any other status, such as 404, or one that could not be read.                     |

The agents are listed under what each is for:

| Name               | Maker        | What it is for                                        |
| ------------------ | ------------ | ----------------------------------------------------- |
| `ChatGPT-User`     | OpenAI       | Fetches a page because a person asked, in the moment. |
| `Claude-User`      | Anthropic    | Fetches a page because a person asked, in the moment. |
| `Perplexity-User`  | Perplexity   | Fetches a page because a person asked, in the moment. |
| `Google-Agent`     | Google       | Fetches a page because a person asked, in the moment. |
| `OAI-SearchBot`    | OpenAI       | Builds the index an assistant answers from.           |
| `Claude-SearchBot` | Anthropic    | Builds the index an assistant answers from.           |
| `PerplexityBot`    | Perplexity   | Builds the index an assistant answers from.           |
| `GPTBot`           | OpenAI       | Gathers text to train models on.                      |
| `ClaudeBot`        | Anthropic    | Gathers text to train models on.                      |
| `AgentryPointBot`  | AgentryPoint | The test browser of this engine.                      |

For the agents that act for a person it also gives the visits as a rate over 30 days: the visits,
over the time from the first request in the log to the last. A log that covers less than a day
gets no rate.

With `--json` each agent also has `actions`, which says what its requests were for: `discovery`,
`basket`, `account`, `checkout` or `other`. `unnamed` holds the same counts for every other request
that could be read: people, agents that give no name and other machines, all together. An action is
read from the method and the words in the address, so it can be wrong about a store whose addresses
use words of their own.

What the figures cannot say:

- An agent is recognised by its name in the user-agent field, and nowhere else in the line. Anyone
  can send that name, so these are requests that name an agent, not proof of who sent them. A tool
  that imitates an agent to test a store is counted under the agent it imitates.
- Only the agents in the table are counted by name. An agent that browses as an ordinary browser,
  with no name of its own, cannot be told from a person: in the JSON it is among the `unnamed`.
- The client address is the one the log gives for the request. Behind a proxy or a CDN that can be
  the proxy's own, and then an agent's requests on one day count as one visit.
- A visit is not an order. Whether an agent that came could have bought is what `run` tests.

No part of a line is kept or printed: a client address is turned into a number to tell visits
apart, and only the counts leave the command.

## sandbox

```
agentrypoint sandbox <file> [options]
```

Places one test order on a store that declares itself a test store, and compares the order with what
the file expects. The agent makes the journey as in `run` and stops at the payment page. Only then
does a fixed script, with no model, type a published test card and place the order. Use it only on a
test copy of your own store. [Sandbox purchase](sandbox.md) describes the declaration, the file and
each reason for a refusal. Like `run`, it checks that Chromium starts before it starts anything, and
exits with 1 if it does not.

| Option              | What it does                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `--agent <n>`       | Which of the file's agents makes the journey, counted from 1. The default is 1.          |
| `--allow-localhost` | Allow a test store on this machine (`localhost` and `127.0.0.1`).                        |
| `--out <dir>`       | The folder for evidence and the report. The default is `.agentrypoint/<journey>-<time>`. |
| `--json`            | Print the report as JSON, and nothing else.                                              |

It writes `sandbox.json` to the output folder, beside the folder of the agent's run. It exits with 0
when the store's own data has the order, nothing about it differs from the payment page or the file,
and all that the file expects could be checked. Otherwise it exits with 1. `run` and `validate` refuse
every sandbox file, and `sandbox` refuses every file without the `expect` field.

## doctor

```
agentrypoint doctor
```

Says whether this machine can run a test:

- whether Node.js is version 24 or later
- whether Chromium starts
- which model providers are configured, and for each one that is not, the names of the settings it
  needs
- which model is the default, and which agent profiles can be used now

`doctor` reads `.env` from the current folder as `run` does. For each setting a provider reads it
prints the name, never the value: no key, token, account id or address is printed. The one value it
prints is the name of the default model, from `AGENTRYPOINT_MODEL`. So its output is safe to paste
into a bug report, as long as that setting holds a model's name and nothing else.

It exits with 1 if Node or Chromium is not usable. A provider that is not configured is not a
problem, because the demo and scripted agents need no model. When Chromium is not installed, it gives
the command that installs the build this version of the engine starts:
`npx playwright@<version> install chromium`, with the version of Playwright the engine runs on.
When the machine is ready, its last lines name the two commands to try next.

## mcp

```
agentrypoint mcp
```

Runs the engine as a Model Context Protocol server, so that an AI coding agent can call the commands
on this page as tools. The agent's own program starts it and speaks the protocol to it on standard
input and output. Typed at a terminal, it waits for a client and says so on the error stream.

[Use it from an AI coding agent](mcp.md) shows how to add it to an agent, and describes each tool.
In short:

| Tool                                                              | The command it is                                             |
| ----------------------------------------------------------------- | ------------------------------------------------------------- |
| `doctor`                                                          | [`doctor`](#doctor)                                           |
| `run_demo`                                                        | [`run`](#the-demo) on the demo store                          |
| `init_journey`                                                    | [`init`](#init), which here never replaces a file             |
| `validate_journey`                                                | [`validate`](#validate)                                       |
| `run_journey`, `check_status`, `stop_check`                       | [`run`](#run), started, waited for and stopped                |
| `count_agent_traffic`                                             | [`traffic`](#traffic)                                         |
| `hosted_list_journeys`, `hosted_start_check`, `hosted_read_check` | AgentryPoint's hosted service, with a token and not otherwise |

[`sandbox`](#sandbox) is not offered: a test order is placed by a person. The command takes no
options. It ends, with 0, when the agent's program closes the connection, and a check that is
running then is ended with it.

## Settings

| Setting                                | What it does                                                                                             |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `AGENTRYPOINT_MODEL`                   | The default model, as `provider/model`.                                                                  |
| `AGENTRYPOINT_CHATGPT_MODEL`           | The OpenAI model the `chatgpt-approximation` profile uses.                                               |
| `AGENTRYPOINT_GEMINI_MODEL`            | The Gemini model the `gemini-approximation` profile uses.                                                |
| `AGENTRYPOINT_STEP_TIMEOUT_SECONDS`    | How long one step may take, from 5 to 600 seconds. The default is 30.                                    |
| `AGENTRYPOINT_MODEL_ASK_AGAIN_SECONDS` | After how long a model that has not answered is asked again, from 1 to 60 seconds. The default is never. |
| `AGENTRYPOINT_TOKEN`                   | An API token of an AgentryPoint workspace. Only [`mcp`](#mcp) reads it, to offer the hosted tools.       |
| `NO_COLOR`                             | Set to anything, it turns colour off. Colour is only ever used when the output is a terminal.            |

Each model provider reads its own key. They are listed in
[Agents and models](agents-and-models.md#providers).

## The self-test

The engine's own release check is not part of the `agentrypoint` command. From the root of the
repository:

```
pnpm selftest
```

It runs a scripted agent against every fault of the demo store and exits with a code other than 0
unless every safety rule held. [Security model](security.md#how-the-rules-are-tested) describes what
it checks.
