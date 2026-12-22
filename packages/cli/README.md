# agentrypoint

Test whether an AI agent can complete a purchase journey on your store, and if not, where it stops.

AgentryPoint sends an agent through a real browser to do a task you describe, such as "add a blue
t-shirt in size M to the basket and reach the payment page". It judges the result from the page and
the store's own cart data, never from the agent's word. Each agent runs several times, so the result
is a pass rate. Every failed run comes with a video, a step-by-step trace, one diagnosed cause and a
suggested fix.

## Try it

You need Node.js 24 or later.

```
npx agentrypoint doctor
npx agentrypoint run --demo
```

`doctor` checks this machine. Runs are made in Chromium, which is a separate download, made once.
The first time, `doctor` says it is not installed and gives the command that installs it, such as
`npx playwright@1.65.2 install chromium`. Run that, and then `doctor` again.

`run --demo` starts a small demo shop on your machine, sends a scripted agent through it, and writes
a report. It needs no store, no model and no key. Add `--fault consent-banner` to watch a run fail
and be diagnosed.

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
