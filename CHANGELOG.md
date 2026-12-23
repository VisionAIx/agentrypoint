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
  standard, and it errs towards reachable: a member of an arrow-key group, the words inside a link
  or a button that takes focus, a label whose control takes focus, a hidden box whose label holds
  what takes focus, a card with a link inside it and any custom element are all taken to be
  reachable.
- **Four more protection products are recognised by their own marks.** A run's
  `challenge_markers` can now hold `aws-waf-challenge` (the `x-amzn-waf-action` header AWS WAF
  puts on its CAPTCHA and Challenge answers), `imperva-block` (the frame its page loads from its
  own resource path, when the frame's address carries one of the error codes Imperva documents as
  a CAPTCHA or a block: its page for a store that did not answer is not one), `sucuri-block` (its block page's title, or its Block ID and Block
  reason lines beside its name) and `wordfence-block` (the closing lines of its block pages, in
  English). HUMAN's challenge is also recognised by its challenge script's address. Words and
  titles alone count only on a short page, so a help article about one of these products is not a
  block.

- **`AGENTRYPOINT_MODEL_ASK_AGAIN_SECONDS`** asks a model that is slow to answer the same thing again,
  twice at most, and uses the first answer. It is off unless set, because a provider may charge for
  each call.

- **The self-test reads a basket on a store on Shopify, on WooCommerce and on neither.** The demo store
  answers both platforms' cart data unless told not to (`cartData`), so a check that could not pass
  anywhere else went unseen.

### Changed

- **A basket nobody could read is no longer held against the agent.** When the agent says it has
  finished and the only check that did not pass is a basket the engine could not read, the run has no
  verdict. It used to be a failed run with a false success.
- **A challenge the browser passed is not held against the pages after it.** AWS WAF's Challenge
  action is a script that a browser can pass without anyone seeing it, so its mark stays only
  while the latest page still carries it. Its CAPTCHA action stays for the whole run.
- **The WooCommerce fix for bot protection no longer points at Wordfence's allow list.** That list
  takes IP addresses, and an agent publishes a name, so the fix now says where a rule by name can
  be made and that such a plugin cannot let an agent in by its name.

### Fixed

- **`basket_has` with only a `quantity` failed every run on a store that is not Shopify or
  WooCommerce,** even with the product in the basket. It now counts the lines the basket page shows.
  `quantity` with a `text` is counted the same way, and basket pages are known by their names in more
  languages.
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
