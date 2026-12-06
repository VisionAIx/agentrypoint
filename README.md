# AgentryPoint

Test whether an AI agent can complete a purchase journey on your store, and if not, where it stops.

This repository holds the open-source engine: the journey file format, the browser runner, model
adapters, the judge, failure diagnosis, suggested fixes, the HTML report, the `agentrypoint` command
and a demo store with known faults.

Status: early development. Full documentation is being written in `docs/`.

## Develop

```
pnpm install
pnpm exec playwright install chromium
pnpm test
pnpm selftest
```

Licensed under Apache 2.0.
