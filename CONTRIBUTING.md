# Contributing

Thank you for helping. A few rules keep the engine trustworthy.

- **Node 24 and pnpm 10.** Run `pnpm install`, then `pnpm test` and `pnpm typecheck` before opening a pull request.
- **Source runs as written.** Packages export their TypeScript source and Node runs it directly, so
  relative imports end in `.ts`, and only erasable TypeScript syntax is used (no enums, namespaces or
  parameter properties).
- **Safety rules live in code.** Navigation limits, blocked private addresses and the payment block are
  enforced by the harness, never by a prompt. A change that weakens one needs a test and a reason.
- **The self-test is the release gate.** `pnpm selftest` runs every known fault on the demo store and
  must reproduce each expected cause.
- **No secrets.** Never commit an environment file or a key. `.env.example` lists names only.
- **Results are pass rates.** A result is never reported as a single pass or fail, and a report always
  names the agent, the model and whether it is the real product or an approximation.

## Licence of contributions

The engine is licensed under the Apache License, Version 2.0. As section 5 of that licence says, a
contribution you submit for inclusion is licensed under the same terms, unless you state otherwise.

## Security problems

Please do not open a public issue for a security problem. See [SECURITY.md](SECURITY.md).
