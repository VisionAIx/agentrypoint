# Contributing

Thank you for helping. This page says where to start, and the few rules that keep the engine
trustworthy. Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## Where to start

- **A wrong diagnosis.** A run filed under the wrong cause, or a pass that should be a fail, is the
  most useful thing you can report. The rules are fixed, so a small piece of HTML that shows the
  problem becomes a test. They are in `packages/diagnose` and `packages/judge`.
- **A journey template.** [`journeys/`](journeys) has templates for Shopify and WooCommerce. A
  template for another platform needs no TypeScript.
- **An agent.** The harnesses listed as planned in [Agents and models](docs/agents-and-models.md) are
  not built yet. Open an issue first, so that we can agree the shape of one.
- **An issue** marked [good first issue](https://github.com/VisionAIx/agentrypoint/labels/good%20first%20issue).

For anything larger than a fix, please open an issue before you write the code.

## Set up

```
git clone https://github.com/VisionAIx/agentrypoint.git
cd agentrypoint
pnpm install
pnpm exec playwright install chromium
node packages/cli/src/bin.ts run --demo
```

The demo needs no store, no model and no key, and neither do the tests.

## Rules

- **Node 24 and pnpm 10.** Run `pnpm lint`, `pnpm typecheck` and `pnpm test` before opening a pull
  request. The same three run on every pull request.
- **Source runs as written.** Packages export their TypeScript source and Node runs it directly, so
  relative imports end in `.ts`, and only erasable TypeScript syntax is used (no enums, namespaces or
  parameter properties).
- **Safety rules live in code.** Navigation limits, blocked private addresses and the payment block are
  enforced by the harness, never by a prompt. A change that weakens one needs a test and a reason.
- **The self-test is the release gate.** `pnpm selftest` runs every known fault on the demo store and
  must reproduce each expected cause, and must read the basket on a store of any kind. It runs on every
  pull request too.
- **No secrets.** Never commit an environment file or a key. `.env.example` lists names only.
- **Results are pass rates.** A result is never reported as a single pass or fail, and a report always
  names the agent, the model and whether it is the real product or an approximation.

## Licence of contributions

The engine is licensed under the Apache License, Version 2.0. As section 5 of that licence says, a
contribution you submit for inclusion is licensed under the same terms, unless you state otherwise.

## Security problems

Please do not open a public issue for a security problem. See [SECURITY.md](SECURITY.md).
