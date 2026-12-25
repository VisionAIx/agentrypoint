# agentrypoint

<p align="center">
  <img src="https://raw.githubusercontent.com/VisionAIx/agentrypoint/main/docs/assets/banner-dark.png" width="1000" alt="AgentryPoint. Can an AI agent buy from your store?">
</p>

<p align="center">
  <a href="https://github.com/VisionAIx/agentrypoint/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/VisionAIx/agentrypoint/ci.yml?branch=main&style=flat-square&labelColor=092B24&label=tests" alt="Tests"></a>
  <a href="https://github.com/VisionAIx/agentrypoint/actions/workflows/selftest.yml"><img src="https://img.shields.io/github/actions/workflow/status/VisionAIx/agentrypoint/selftest.yml?branch=main&style=flat-square&labelColor=092B24&label=self-test" alt="Self-test against every known fault"></a>
  <a href="https://github.com/VisionAIx/agentrypoint/blob/main/LICENSE"><img src="https://img.shields.io/badge/licence-Apache_2.0-176B5B?style=flat-square&labelColor=092B24" alt="Licence: Apache 2.0"></a>
</p>

Test whether an AI agent can complete a purchase journey on your store, and if not, where it stops,
why, and what to fix.

AgentryPoint sends an agent through a real browser to do a task you describe, such as "add a blue
t-shirt in size M to the basket and reach the payment page". It judges the result from the page and
the store's own cart data, never from the agent's word. Each agent runs several times, so the result
is a pass rate. Every failed run comes with a video, a step-by-step trace, one diagnosed cause and a
suggested fix.

## Try it

You need Node.js 24 or later. No store, no model and no key. In a new folder:

```
npm init -y
npm install https://github.com/VisionAIx/agentrypoint/releases/download/v0.2.0/agentrypoint-0.2.0.tgz
npx agentrypoint doctor
npx agentrypoint demo
```

Version 0.2.0 is not on npm yet, so `npm install` takes the package from its
[release](https://github.com/VisionAIx/agentrypoint/releases). In that folder, `npx agentrypoint`
runs that copy. Without the install, `npx agentrypoint` fetches the package that holds the name on
npm, which only says so.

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

## What a run will not do

The safety rules are code, not instructions to a model. The harness refuses every action it
recognises that would pay or place an order, and no setting turns that off; recognising a payment
step has
[limits](https://github.com/VisionAIx/agentrypoint/blob/main/docs/security.md#limits-you-should-know-about).
It stays on the tested site, it cannot reach private, loopback or cloud-metadata addresses, and the
model has browser actions only. Only test a store you own or have permission to test.

## Documentation

- [Quickstart](https://github.com/VisionAIx/agentrypoint/blob/main/docs/quickstart.md)
- [Command reference](https://github.com/VisionAIx/agentrypoint/blob/main/docs/cli.md)
- [Journey file format](https://github.com/VisionAIx/agentrypoint/blob/main/docs/journey-format.md)
- [Agents and models](https://github.com/VisionAIx/agentrypoint/blob/main/docs/agents-and-models.md)
- [Security model](https://github.com/VisionAIx/agentrypoint/blob/main/docs/security.md)

## Licence

Apache 2.0. The source is at [github.com/VisionAIx/agentrypoint](https://github.com/VisionAIx/agentrypoint).
