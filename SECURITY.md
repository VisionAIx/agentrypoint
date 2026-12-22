# Security

AgentryPoint drives a browser through pages nobody has vetted, so its safety rules are enforced in
code. [docs/security.md](docs/security.md) describes each rule, how it is tested and where its
limits are.

## Reporting a problem

Please report a security problem privately, not in a public issue: use **Report a vulnerability**
on this repository's Security tab. Include the version (`agentrypoint --version`), what you did and
what happened. We aim to reply within five working days.

Reports we especially want:

- a way to make a run pay for something or place an order;
- a way for a page to send the agent to another site, to a private or loopback address, or to a cloud
  metadata address;
- a way for a page to read a model key, a file or anything else outside the browser;
- a way for a page to change a run's verdict.

## Supported versions

Security fixes go into the latest published version of the `agentrypoint` npm package.
