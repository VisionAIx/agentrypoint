# agentrypoint: test whether an AI agent can buy from your online store

<p align="center">
  <img src="https://raw.githubusercontent.com/VisionAIx/agentrypoint/main/docs/assets/banner-dark.png" width="1000" alt="AgentryPoint. Can an AI agent buy from your store?">
</p>

<p align="center">
  <a href="https://github.com/VisionAIx/agentrypoint/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/VisionAIx/agentrypoint/ci.yml?branch=main&style=flat-square&labelColor=222B35&label=tests" alt="Tests"></a>
  <a href="https://github.com/VisionAIx/agentrypoint/actions/workflows/selftest.yml"><img src="https://img.shields.io/github/actions/workflow/status/VisionAIx/agentrypoint/selftest.yml?branch=main&style=flat-square&labelColor=222B35&label=self-test" alt="Self-test against every known fault"></a>
  <a href="https://github.com/VisionAIx/agentrypoint/blob/main/LICENSE"><img src="https://img.shields.io/badge/licence-Apache_2.0-B94038?style=flat-square&labelColor=222B35" alt="Licence: Apache 2.0"></a>
</p>

AgentryPoint is an open-source command-line tool and MCP server that tests whether an AI agent can
complete a purchase journey on your online store, and if not, shows where it stops, why, and what
to fix. It works on a Shopify store, a WooCommerce store or any other store a browser can open.

It sends an agent through a real browser to do a task you describe, such as "add a blue
t-shirt in size M to the basket and reach the payment page". It judges the result from the page and
the store's own cart data, never from the agent's word. Each agent runs several times, so the result
is a pass rate. Every failed run comes with a video, a step-by-step trace, one diagnosed cause and a
suggested fix.

## Try it

You need Node.js 24 or later. No store, no model and no key. In a new folder:

```
npm init -y
npm install agentrypoint
npx agentrypoint doctor
npx agentrypoint demo
```

In that folder, `npx agentrypoint` runs the copy you installed. The package on npm is the same file
as on the [release](https://github.com/VisionAIx/agentrypoint/releases) page.

`doctor` checks this machine. Runs are made in Chromium, which is a separate download, made once.
The first time, `doctor` says it is not installed and gives the command that installs it, such as
`npx playwright@1.65.2 install chromium`. Run that, and then `doctor` again.

`demo` is a tour of two runs on a small demo shop that it starts on your machine. A scripted agent
shops there and reaches the payment page, and then meets the same shop with a cookie banner over
every page. The command says what stopped the second run and how to fix it, and where the two
reports are. `run --demo` makes one such run, and `--fault consent-banner` gives the shop that fault.

<p align="center">
  <img src="https://raw.githubusercontent.com/VisionAIx/agentrypoint/main/docs/assets/demo.gif" width="820" alt="A recorded run on the demo shop: the agent finds a blue t-shirt, chooses size M, adds it to the basket, fills in the checkout form, and the run stops at the payment page.">
</p>

To test your own store, start with `npx agentrypoint init`, and see the
[quickstart](https://github.com/VisionAIx/agentrypoint/blob/main/docs/quickstart.md).

## From an AI coding agent

`agentrypoint mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server: an AI
coding agent can run the demo, write and check a journey file, run it and read the result for you.
Its program starts the server with `npx -y agentrypoint mcp`. See
[Use it from an AI coding agent](https://github.com/VisionAIx/agentrypoint/blob/main/docs/mcp.md)
for the line each client takes, the tools, and the skill that goes with them.

## What a run will not do

The safety rules are code, not instructions to a model. The harness refuses every action it
recognises that would pay or place an order, and no setting turns that off; recognising a payment
step has
[limits](https://github.com/VisionAIx/agentrypoint/blob/main/docs/security.md#limits-you-should-know-about).
It stays on the tested site, it cannot reach private, loopback or cloud-metadata addresses, and the
model has browser actions only. Only test a store you own or have permission to test.

## Questions

**Does it work with Shopify and WooCommerce?** Yes, and with any other store a browser can open. It
uses the storefront as a shopper does, so it needs no app, no plugin and no access to the store's
admin. On Shopify and WooCommerce it reads the basket from the cart data those platforms publish.

**Is this the WordPress plugin?** No. The plugin called AgentryPoint in the WordPress.org plugin
directory comes from the same company and is a different thing: it works inside a WooCommerce
store's admin screen. This package is the engine, a command you run on your own computer or in CI.
Neither needs the other.

**Is it ChatGPT's, Gemini's or Claude's own shopping agent?** No. It runs its own agent in a
browser, on the model you name. A result shows whether an agent can use the store, not what any one
product would do.

**What does it cost?** The engine is free, under the Apache 2.0 licence. The demo needs no model and
no key. A run on your own store needs a model: you pay its provider, or nothing with a model on
your own machine.

More questions are answered in the
[repository's README](https://github.com/VisionAIx/agentrypoint#questions).

## Documentation

- [Quickstart](https://github.com/VisionAIx/agentrypoint/blob/main/docs/quickstart.md)
- [Command reference](https://github.com/VisionAIx/agentrypoint/blob/main/docs/cli.md)
- [Use it from an AI coding agent](https://github.com/VisionAIx/agentrypoint/blob/main/docs/mcp.md)
- [Journey file format](https://github.com/VisionAIx/agentrypoint/blob/main/docs/journey-format.md)
- [Agents and models](https://github.com/VisionAIx/agentrypoint/blob/main/docs/agents-and-models.md)
- [Security model](https://github.com/VisionAIx/agentrypoint/blob/main/docs/security.md)

## Licence

Apache 2.0. The source is at [github.com/VisionAIx/agentrypoint](https://github.com/VisionAIx/agentrypoint).
