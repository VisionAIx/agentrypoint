# Changelog

What changed in each version of the engine and the `agentrypoint` command. The layout follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the version numbers follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0.0, a minor version can change
the journey file format or the command's options; this page will say so.

## 0.1.0 - 2026-12-23

The first public release.

- **`run`** sends an agent through a real browser on your store, several times, and gives a pass rate.
  `run --demo` does it on a small shop on your own machine, with no store, model or key.
- **A judge** that reads the final page and the store's own cart data, on Shopify and WooCommerce, and
  never the agent's word.
- **A diagnosis** that files each failed run under one cause, by fixed rules, with a suggested fix.
- **A report** in one HTML file with no scripts, beside a video, a trace and a screenshot of each step.
- **Safety rules in code:** it refuses every action it recognises that would pay or place an order,
  stays on the tested site, and cannot reach private or cloud-metadata addresses.
- **Your own model:** OpenAI, Claude, Gemini, Mistral, GLM, Qwen, OpenRouter, Cloudflare Workers AI,
  Ollama, or any OpenAI-compatible endpoint.
- **`traffic`** counts the AI agents in a web server's access log, on your own machine.
- **`init`, `validate`, `report` and `doctor`** write a starter journey, check one, write a report
  again, and check the machine.
