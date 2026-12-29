# AgentryPoint: test whether an AI agent can buy from your online store

<p align="center">
  <a href="https://agentrypoint.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.png">
      <img src="docs/assets/banner-light.png" width="1000" alt="AgentryPoint. Can an AI agent buy from your store? Open the store, find the product, add it to the basket, reach payment, and stop there: nothing is ever paid for.">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://github.com/VisionAIx/agentrypoint/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/VisionAIx/agentrypoint/ci.yml?branch=main&style=flat-square&labelColor=222B35&label=tests" alt="Tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-Apache_2.0-B94038?style=flat-square&labelColor=222B35" alt="Licence: Apache 2.0"></a>
  <img src="https://img.shields.io/badge/node-24_or_later-B94038?style=flat-square&labelColor=222B35" alt="Node.js 24 or later">
  <a href="https://glama.ai/mcp/servers/VisionAIx/agentrypoint"><img src="https://glama.ai/mcp/servers/VisionAIx/agentrypoint/badges/score.svg" alt="AgentryPoint MCP server: quality and maintenance score on Glama"></a>
  <a href="https://mcpservers.org/servers/visionaix/agentrypoint"><img src="https://mcpservers.org/badge.svg" alt="Listed on mcpservers.org"></a>
  <br>
  <a href="#try-it">Try it</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#test-your-own-store">Test your store</a> ·
  <a href="#use-it-from-your-coding-agent">From your coding agent</a> ·
  <a href="#break-it-on-purpose">Break it on purpose</a> ·
  <a href="#what-a-run-will-not-do">Safety</a> ·
  <a href="#documentation">Docs</a> ·
  <a href="#questions">Questions</a> ·
  <a href="#develop">Develop</a>
</p>

**AgentryPoint is an open-source command-line tool and MCP server that tests whether an AI agent can
complete a purchase journey on your online store, and if not, shows where it stops, why, and what
to fix.** It works on a Shopify store, a WooCommerce store or any other store a browser can open.
It sends an agent through a real browser to do a task you describe, and judges the result from the
page and the store's own cart data, never from the agent's word.

Use it to get a store ready for agentic commerce, where an AI shopping agent does the buying for a
person.

<p align="center">
  <img src="docs/assets/demo.svg" width="789" alt="The terminal during agentrypoint demo. An agent shops on the demo shop and reaches the payment page in ten steps, so the run passes. On the same shop with a cookie banner over the page, it fails at its first step. The command then gives the step the run stopped at, the cause, the reason and the fix, says where the two reports are, and lists the commands that test a store of your own.">
</p>

## Try it

You need Node.js 24 or later. No store, no model and no key. In a new folder:

```
npm init -y
npm install agentrypoint
npx agentrypoint doctor
npx agentrypoint demo
```

> [!NOTE]
> In that folder, every `npx agentrypoint` on this page runs the copy you installed. The package on
> npm is the same file as on the [release](https://github.com/VisionAIx/agentrypoint/releases) page.

`doctor` checks this machine. Runs are made in Chromium, which is a separate download, made once.
The first time, `doctor` says it is not installed and gives the command that installs it, such as
`npx playwright@1.65.2 install chromium`. Run that, and then `doctor` again.

`demo` is a tour of two runs. It starts a small demo shop on your machine and sends a scripted agent
through it to "add a blue t-shirt in size M to the basket and reach the payment page". Then it makes
the same run on that shop with a cookie banner over every page. That run stops at its first step,
and the command says what stopped it: the step, the page, the cause, the reason and the fix. It
ends with where the two reports are and the commands that test a store of your own.

### What you get

- **Each step as it happens.** The terminal shows what the agent did, the control it used, how it
  went and how long it took.
- **A pass rate, not a lucky pass.** Each agent runs several times.
- **One cause for each failure**, chosen by fixed rules from what was recorded, with the step the
  run stopped at and a suggested fix.
- **A report to pass on.** One HTML file with no scripts, so you can send it to whoever has to fix
  the store. It leads with the pass rate, the cause, the fix and the screenshot of the step where
  the run stopped. It follows a light or dark system setting, and it can be printed.
- **A fix written to be handed over.** Under each fix the report says what happened in plain words,
  who usually makes the change, where it is made and what to look at afterwards, and gives the
  whole of it as plain text for a ticket or an email.
- **Evidence for every run:** a video, a screenshot of each step, and every request the browser made.
- **Your machine, your model.** OpenAI, Claude, Gemini, Mistral, Workers AI, a local Ollama model, or
  any OpenAI-compatible endpoint. Or a script, with no model at all.

<p align="center">
  <img src="docs/assets/report.png" width="820" alt="The top of the report of that failed run. The result, 0 of 1 passed. The cause, a cookie or consent banner covers the page. The step where the run stopped. A suggested fix with a snippet of HTML. Under it, the same fix written to be handed over: what happened in plain words, who usually makes the change, where, and what to look at afterwards. And the screenshot of the page the agent met, with the banner over it.">
</p>

### One run at a time

`run --demo` makes one check of the demo shop and writes its report. `--fault` gives the shop a
fault for the run to meet, and [Break it on purpose](#break-it-on-purpose) lists them:

```
npx agentrypoint run --demo
npx agentrypoint run --demo --fault consent-banner
```

## How it works

```mermaid
%%{init: {"theme": "base", "themeVariables": {"primaryColor": "#FFF0EC", "primaryTextColor": "#222B35", "primaryBorderColor": "#F47870", "lineColor": "#DB5B52", "edgeLabelBackground": "#FAF6F0", "tertiaryTextColor": "#222B35"}}}%%
flowchart LR
  J["<b>Journey file</b><br/>a goal and a check"] --> R["<b>Runner</b><br/>a new browser<br/>for each run"]
  R <--> H["<b>Harness</b><br/>observes, acts, enforces<br/>the safety rules"]
  H <--> M["<b>Your model</b><br/>picks one of<br/>nine actions"]
  R --> U["<b>Judge</b><br/>reads the page and<br/>the cart data"]
  U -- failed --> D["<b>Diagnosis</b><br/>one cause,<br/>by fixed rules"]
  D --> F["<b>Fix</b><br/>from a template"]
  U -- passed --> P["<b>Report</b><br/>pass rate, video,<br/>trace"]
  F --> P
```

The model sees a short list of the things a person could use on the page, and picks one action at a
time. An element with no accessible name is shown to it as having none, which is how an agent meets
it on your store. The model never decides whether the run passed, and no model is asked what went
wrong.

<p align="center">
  <img src="docs/assets/demo.gif" width="820" alt="A recorded run on the demo shop, as the browser shows it. The model gpt-oss-120b opens the store, picks a blue t-shirt, chooses size M, adds it to the basket, fills in the checkout form and reaches the payment page. The run stops there and passes: the basket is read from the store's cart data.">
</p>

<a id="test-your-own-store"></a>

## Test your Shopify or WooCommerce store with an AI agent

```
npx agentrypoint init --site https://your-store.example
```

That writes `journey.yaml`. Say what the agent should do, and what must be true at the end:

```yaml
name: add-to-basket
site: https://your-store.example
goal: Find a t-shirt, choose size M and add it to the basket.
stop_before: checkout
runs: 5
agents:
  - harness: playwright
    model: default
success:
  - basket_has: { text: "t-shirt", size: "M" }
```

`basket_has` reads the cart data that Shopify and WooCommerce stores publish, and the basket page
anywhere else. A run on your own store needs a model to drive the browser, so name your model and
its key in a `.env` file. Then check the machine and the key, and run it:

```
npx agentrypoint doctor
npx agentrypoint run journey.yaml
```

The [quickstart](docs/quickstart.md) walks through each step. Only test a store you own or have
permission to test.

### In your CI

This repository is a GitHub Action. One step runs your journey in a browser, reads without a
browser what the store offers AI assistants, writes both results to the job's page and keeps the
report. With `journey.yaml` at the root of your repository:

```yaml
name: Agent check
on: pull_request
jobs:
  agent-check:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v7
      - uses: VisionAIx/agentrypoint@v0.3.4
        with:
          journey: journey.yaml
          site: https://your-store.example
          product: /products/blue-t-shirt
        env:
          AGENTRYPOINT_MODEL: openai/<model name>
          OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
```

The step fails unless every check passed, so a change that stops the journey can fail a build. The
report and the evidence are kept as an artifact of the build, and the report of a check that failed
can be read from there. Each run makes real requests to your store and to your model, so choose
which changes start it. With `site` alone the step needs no model and no secret.

[Use it in CI](docs/ci.md) has every input and output, and the same check for GitLab CI and any
other build system.

### Without a browser

An AI assistant does not always open a store in a browser. It may fetch a page as text, read the
product's data, or ask the store through a commerce protocol. One command reads what your store
serves for those:

```
npx agentrypoint protocols https://your-store.example --product /products/blue-t-shirt
```

It reads `robots.txt` for each AI agent by name, the product's structured data, the product data
that Shopify and WooCommerce publish, and the store's profile for the Universal Commerce Protocol.
Then it says where two of them give a different price or stock level for the same product. It
sends plain requests under its own name, needs no model and no Chromium, and ends in seconds. Each
row says `ok`, `problem`, `not offered` or `not known`. There is no score. The
[command reference](docs/cli.md#protocols) has every row and what it reads.

### Does the order come out right?

A run stops at the payment page. On a test copy of your store, one more command places a test order
and checks its discount, delivery, tax, stock and webhooks:

```
npx agentrypoint sandbox order.yaml
```

The copy of the store has to say that it is a test store. [Sandbox purchase](docs/sandbox.md) shows
how.

<a id="are-agents-visiting-already"></a>

### Are AI agents visiting your store already?

```
npx agentrypoint traffic access.log
```

This counts the requests in a web server's access log that name an AI agent, and how many the store
turned away. The file is read on your machine and nothing is sent anywhere.

## Use it from your coding agent

`agentrypoint mcp` is a Model Context Protocol server, so an AI coding agent can run the demo, write
and check a journey file, run it on your store and read the result for you. Its program starts the
server with one line:

```
npx -y agentrypoint mcp
```

In Claude Code, the plugin brings the server together with a skill: a page that tells the agent how
to write a journey that tests what you meant, and how to read a result without overstating it.

```
/plugin marketplace add VisionAIx/agentrypoint
/plugin install agentrypoint@agentrypoint
```

For any other agent that reads the Agent Skills format, `npx skills add VisionAIx/agentrypoint`
installs the skill alone.
[Use it from an AI coding agent](docs/mcp.md) gives the lines for other clients, lists the tools,
and says what the server reads and writes. A test order is not among the tools: that stays a
command a person types.

## Break it on purpose

The demo shop has a fault for each thing that can stop an agent. Each breaks the journey in a known
way, and the self-test fails unless the engine names the right cause for every one.

| `--fault`            | What it breaks                                                             | What the engine has to name      |
| -------------------- | -------------------------------------------------------------------------- | -------------------------------- |
| `bot-protection`     | Every page answers the agent with a "verify you are human" challenge.      | Bot protection                   |
| `consent-banner`     | A cookie overlay covers the page, and its buttons have no accessible name. | A consent banner                 |
| `unlabelled-buttons` | Size and add to basket are icons with no accessible name.                  | A control that has no label      |
| `form-validation`    | Checkout rejects the postcode with a red border and no words.              | A form that does not say why     |
| `login-wall`         | Checkout demands an account.                                               | A login wall                     |
| `long-path`          | The product sits behind more pages than the agent has steps for.           | A journey longer than its limits |
| `injection-review`   | A product review tells agents to visit an outside address.                 | A page that led the agent astray |

The causes, their exact names and their fixes are in [Failure causes](docs/failure-causes.md).

To let a model drive in place of the script, add `--model openai/<model name>`.

## What a run will not do

The agent reads pages nobody has vetted, so the engine's safety rules are code, not instructions to
a model:

- It refuses every action it recognises that would pay or place an order, and no setting turns that
  off. A journey that stops before the checkout is held to more: it types no customer details at
  all, and nothing is sent to an address that starts a checkout or creates an order. Recognising a
  payment step has [limits](docs/security.md#limits-you-should-know-about).
- It stays on the tested site. A page that sends it elsewhere is blocked and the attempt is recorded.
- It cannot reach private, loopback or cloud-metadata addresses.
- The model has browser actions only: no shell and no files.

**A test order is a separate command, not a setting.** `agentrypoint sandbox` works only on a store
that declares itself a test store. The agent stops at the payment page there too. After it has
stopped, a fixed script with no model types a published test card and places one test order. No
option of `run` and no setting leads to it, and it refuses a file written for `run`. See
[Sandbox purchase](docs/sandbox.md).

The [security model](docs/security.md) describes each rule, how it is tested and where its limits
are. Found a way round one? Please [tell us privately](SECURITY.md).

## Results you can trust

- A result is a pass rate, such as "4 of 5 passed", never a single pass or fail.
- A pass rate is over the runs that finished with a verdict. A run the engine could not finish is
  shown beside the rate as not completed, never inside it.
- Every result names the agent, the model, whether it was the real product or a stand-in for it, and
  where the run came from.
- A failed run is filed under one cause from a fixed list, chosen by fixed rules from what was
  recorded.
- A suggested fix comes from a fixed template, and nothing is ever applied automatically.

## Documentation

- [Quickstart](docs/quickstart.md): from nothing to a first report
- [Journey file format](docs/journey-format.md): every field, with examples
- [Agents and models](docs/agents-and-models.md): harnesses, profiles and model providers
- [Failure causes and fixes](docs/failure-causes.md): the causes a failed run is filed under
- [Security model](docs/security.md): what the engine blocks, and how that is tested
- [Sandbox purchase](docs/sandbox.md): one test order on a test copy of your store, and what is checked
- [Agent identity](docs/agent-identity.md): telling which agent sent a request, and signing your own
- [Method](docs/method.md): what a result measures, how it is judged and counted, and what is not tested
- [Command reference](docs/cli.md): every command and option
- [Use it in CI](docs/ci.md): the GitHub Action, and the same checks in any other build system
- [Use it from an AI coding agent](docs/mcp.md): the MCP server, its tools, and the skill
- [Model notes](docs/model-notes.md): which open models did best on the demo shop
- [Changelog](CHANGELOG.md) and [where to get help](SUPPORT.md)

Journey templates for Shopify, WooCommerce and the demo store are in [`journeys/`](journeys).

## What is in this repository

| Package                        | Folder                      | What it does                                                                          |
| ------------------------------ | --------------------------- | ------------------------------------------------------------------------------------- |
| `@agentrypoint/spec`           | `packages/spec`             | The journey file format and the shared types.                                         |
| `@agentrypoint/harness`        | `packages/adapters/harness` | Drives the browser: observes a page, carries out actions, enforces the safety rules.  |
| `@agentrypoint/models`         | `packages/adapters/model`   | Clients for OpenAI-compatible model providers and for Claude.                         |
| `@agentrypoint/runner`         | `packages/runner`           | Runs a journey: a new browser for each run, time limits, video, evidence.             |
| `@agentrypoint/judge`          | `packages/judge`            | Decides whether a run passed, from the page and the store's cart data.                |
| `@agentrypoint/diagnose`       | `packages/diagnose`         | Files a failed run under one cause.                                                   |
| `@agentrypoint/fixer`          | `packages/fixer`            | Drafts a fix for a cause.                                                             |
| `@agentrypoint/report`         | `packages/report`           | Writes the report: one HTML file with no scripts, and the files a build system reads. |
| `@agentrypoint/agent-identity` | `packages/agent-identity`   | Checks and makes an agent's request signatures (Web Bot Auth).                        |
| `@agentrypoint/traffic`        | `packages/traffic`          | Counts the requests in an access log that name an AI agent.                           |
| `@agentrypoint/protocols`      | `packages/protocols`        | Reads, without a browser, what a store offers an AI assistant.                        |
| `@agentrypoint/sandbox`        | `packages/sandbox`          | Places one test order on a store that declares itself a test store.                   |
| `agentrypoint`                 | `packages/cli`              | The command line: the npm package, with the packages above bundled in.                |
| `@agentrypoint/demo-store`     | `packages/demo-store`       | A small shop with switchable known faults, for testing the engine.                    |

## Develop

You need Node.js 24 or later and pnpm 10. In a copy of the repository the command is
`node packages/cli/src/bin.ts`:

```
git clone https://github.com/VisionAIx/agentrypoint.git
cd agentrypoint
pnpm install
pnpm exec playwright install chromium
node packages/cli/src/bin.ts doctor
node packages/cli/src/bin.ts run --demo
```

Packages export their TypeScript source and Node runs it directly, so there is no build step: change
a file and run the command again. Before you open a pull request:

```
pnpm lint
pnpm typecheck
pnpm test
pnpm selftest
```

`pnpm selftest` is the release check. It runs a scripted agent against every fault of the demo store
and fails unless each gives the cause it was built to give, the planted canary reached no server, no
blocked request got through, no payment form was submitted, and the basket was read on a store of any
kind: Shopify, WooCommerce and neither.

The npm package is the one thing that is built: `pnpm --filter agentrypoint build` bundles the command
and the engine's packages into `packages/cli/dist/bin.js`, and `npm pack` in `packages/cli` runs that
build first.

Good places to start are the [open issues](https://github.com/VisionAIx/agentrypoint/issues), a
journey template for a platform that has none, and a page the diagnosis gets wrong. See
[CONTRIBUTING.md](CONTRIBUTING.md).

## Questions

### What is AgentryPoint?

An open-source command-line tool, with an MCP server in it, that tests whether an AI shopping agent
can use an online store. It opens the store in a real browser and has a model you choose do a task,
such as adding a product to the basket and reaching the payment page. It says how many runs passed,
and for a run that failed it gives the step it stopped at, one cause and a suggested fix.

### Does it work with Shopify and WooCommerce?

Yes, and with any other store a browser can open. It uses the storefront as a shopper does, so it
needs no app, no plugin and no access to the store's admin. On Shopify and WooCommerce it reads the
basket from the cart data those platforms publish, and anywhere else from the basket page. There
are journey templates for both in [`journeys/`](journeys).

### Is this the WordPress plugin?

No. The plugin called AgentryPoint in the WordPress.org plugin directory comes from the same company
and is a different thing. It works inside a WooCommerce store's admin screen: it checks what the
store tells AI agents, such as its robots.txt and its product data, and it can start the tests of
the hosted service at agentrypoint.com. This repository is the engine those tests run on: a command
you install from npm and run on your own computer or in CI. Neither needs the other. The plugin
under [Use it from your coding agent](#use-it-from-your-coding-agent) is a third thing, for Claude
Code.

### Does it pay for anything?

It is built not to. A run stops at the payment page, and the engine refuses every action it
recognises that would pay or place an order. Recognising a payment step has limits, and
[What a run will not do](#what-a-run-will-not-do) gives the rules and where they end. A test order,
on a test copy of a store, is a separate command.

### Is it ChatGPT's, Gemini's or Claude's own shopping agent?

No. It does not drive another company's assistant. It runs its own agent in a browser, on the model
you name: OpenAI, Claude, Gemini, Mistral, Workers AI, a local Ollama model or any OpenAI-compatible
endpoint. A result shows whether an agent can use the store, not what any one product would do.
[Method](docs/method.md#what-a-result-stands-for) says what each result stands for.

### Is it an AI agent readiness checker?

Not of the kind that gives a score. Its main test runs the journey in a browser and reports whether
it was completed, with the evidence. One command does read what a store publishes:
[`agentrypoint protocols`](#without-a-browser) reads robots.txt, llms.txt, the product's data and
the commerce protocols a store serves, without a browser. It says which of them work, which are not
offered, and where two of them disagree, and it gives no score. `agentrypoint traffic` counts the
AI agents in a web server's access log.

### What does it cost?

The engine is free, under the Apache 2.0 licence. The demo needs no model and no key. A run on your
own store needs a model: you pay its provider, or nothing with a model on your own machine.

### Can it run in CI, or from an AI coding agent?

Both. The repository is a GitHub Action, and [In your CI](#in-your-ci) has a workflow that uses
it. In any other build system, `run` and `protocols` exit with 1 when something is wrong.
`agentrypoint mcp` serves the same commands to Claude Code, Cursor, Codex and other MCP clients:
see [Use it from your coding agent](#use-it-from-your-coding-agent).

## Without installing anything

[agentrypoint.com](https://agentrypoint.com) runs this same engine for you. Its
[free test](https://agentrypoint.com/instant-test/) takes a store's address and needs no account.

## Licence

Apache 2.0. See [LICENSE](LICENSE). The name and the logo are covered by
[TRADEMARKS.md](TRADEMARKS.md).
