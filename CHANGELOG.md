# Changelog

What changed in each version of the engine and the `agentrypoint` command. The layout follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the version numbers follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0.0, a minor version can change
the journey file format or the command's options; this page will say so.

## Unreleased

### Added

- **A finding for a control the keyboard cannot reach.** When the agent uses a control that takes
  no keyboard focus (a `div` with a click handler, a link with no address, a button taken out of
  the Tab order, a hidden checkbox behind a label), the run records `keyboard_unreachable` with
  the control and its page. It is read from the markup just before the control is used, and the
  focus is not moved. It says what the markup shows and is not a statement about any accessibility
  standard: a member of an arrow-key group, a card with a link inside it and a custom element that
  draws its own inside are all taken to be reachable.

### Fixed

- **A blocked order could be missing from its step.** When a page sent an order form a moment after the
  click, the request was refused and never reached the shop, but the step said `ok` where it should say
  `blocked`. After a link or a submit button, the engine now waits longer for the request to begin.
- **A cart could stall the judge.** A product name with a very long run of spaces, or a model reply
  built the same way, took up to a minute to read. Both now take time in proportion to their length.
- **`&amp;lt;` in a product name was read as `<`.** It is now read as `&lt;`, which is what it says.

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
