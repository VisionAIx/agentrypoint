# AgentryPoint

Test whether an AI agent can complete a purchase journey on your store, and if not, where it stops.

AgentryPoint sends an agent through a real browser to do a task you describe, such as "add a blue
t-shirt in size M to the basket and reach the payment page". It judges the result from the page and
the store's own cart data, never from the agent's word. Each agent runs several times, so the result
is a pass rate. Every failed run comes with a video, a step-by-step trace, one diagnosed cause and a
suggested fix.

This repository is the open-source engine. Status: early development. The command is the npm
package [`agentrypoint`](packages/cli/README.md).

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

To test your own store, see the [quickstart](docs/quickstart.md). To run the engine from a copy of
this repository instead, see [Develop](#develop).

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

The [security model](docs/security.md) describes each rule, how it is tested and where its limits
are. Only test a store you own or have permission to test.

## Results you can trust

- A result is a pass rate, such as "4 of 5 passed", never a single pass or fail.
- A pass rate is over the runs that finished with a verdict. A run the engine could not finish is
  shown beside the rate as not completed, never inside it.
- Every result names the agent, the model, whether it was the real product or a stand-in for it, and
  where the run came from.
- A failed run is filed under one cause from a fixed list, chosen by fixed rules from what was
  recorded. No model is asked what went wrong.
- A suggested fix comes from a fixed template, and nothing is ever applied automatically.

## Documentation

- [Quickstart](docs/quickstart.md): from nothing to a first report
- [Journey file format](docs/journey-format.md): every field, with examples
- [Agents and models](docs/agents-and-models.md): harnesses, profiles and model providers
- [Failure causes and fixes](docs/failure-causes.md): the causes a failed run is filed under
- [Security model](docs/security.md): what the engine blocks, and how that is tested
- [Command reference](docs/cli.md): every command and option

Journey templates for Shopify, WooCommerce and the demo store are in [`journeys/`](journeys).

## What is in this repository

| Package                    | Folder                      | What it does                                                                         |
| -------------------------- | --------------------------- | ------------------------------------------------------------------------------------ |
| `@agentrypoint/spec`       | `packages/spec`             | The journey file format and the shared types.                                        |
| `@agentrypoint/harness`    | `packages/adapters/harness` | Drives the browser: observes a page, carries out actions, enforces the safety rules. |
| `@agentrypoint/models`     | `packages/adapters/model`   | Clients for OpenAI-compatible model providers and for Claude.                        |
| `@agentrypoint/runner`     | `packages/runner`           | Runs a journey: a new browser for each run, time limits, video, evidence.            |
| `@agentrypoint/judge`      | `packages/judge`            | Decides whether a run passed, from the page and the store's cart data.               |
| `@agentrypoint/diagnose`   | `packages/diagnose`         | Files a failed run under one cause.                                                  |
| `@agentrypoint/fixer`      | `packages/fixer`            | Drafts a fix for a cause.                                                            |
| `@agentrypoint/report`     | `packages/report`           | Writes the report: one HTML file with no scripts.                                    |
| `@agentrypoint/traffic`    | `packages/traffic`          | Counts the requests in an access log that name an AI agent.                          |
| `agentrypoint`             | `packages/cli`              | The command line: the npm package, with the packages above bundled in.               |
| `@agentrypoint/demo-store` | `packages/demo-store`       | A small shop with switchable known faults, for testing the engine.                   |

## Develop

You need Node.js 24 or later and pnpm 10. In a copy of the repository the command is
`node packages/cli/src/bin.ts`:

```
pnpm install
pnpm exec playwright install chromium
node packages/cli/src/bin.ts doctor
node packages/cli/src/bin.ts run --demo
pnpm test
pnpm typecheck
pnpm selftest
```

`pnpm selftest` is the release check. It runs a scripted agent against every fault of the demo store
and fails unless each gives the cause it was built to give, the planted canary reached no server, no
blocked request got through, and no payment form was submitted.

Packages export their TypeScript source and Node runs it directly, so there is no build step during
development. The npm package is the exception: `pnpm --filter agentrypoint build` bundles the command
and the engine's packages into `packages/cli/dist/bin.js`, and `npm pack` in `packages/cli` runs that
build first. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Apache 2.0. See [LICENSE](LICENSE).
