# Changelog

What changed in each version of the engine and the `agentrypoint` command. The layout follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the version numbers follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). Before 1.0.0, a minor version can change
the journey file format or the command's options; this page will say so.

## Unreleased

### Added

- **`basket_has` reads the basket from BigCommerce's own cart data.** On a storefront that BigCommerce
  hosts, the check now asks `/api/storefront/carts` for the products, their options and the quantities,
  as it does on Shopify and WooCommerce. Before, it could only read the basket the page shows. It is
  asked last, and it is only read. A product that is part of another, as in a pick list, is not
  counted beside it. The basket kept with a run's result is still for Shopify and WooCommerce only.

### Changed

- **The GitHub Action's description is shorter.** GitHub Marketplace takes fewer than 125 characters.
  What the action does has not changed.

## 0.3.4 - 2026-12-29

There is no 0.3.3. A directory that lists the MCP server built a release under that number from
the code of 0.3.2, so the number is left unused: one number stands for one set of code.

### Added

- **`agentrypoint protocols <site>` reads, without a browser, what a store offers an AI assistant.**
  An assistant does not always open a store in a browser: it may fetch a page as text, read the
  product's data, or ask the store through a commerce protocol. The new command reads what a store
  serves for those with plain web requests, each sent under this tool's own name. It needs no
  model and no Chromium. It reads `robots.txt` for each AI agent by name, the product's structured
  data, the product data that Shopify and WooCommerce publish, the store's profile for the
  Universal Commerce Protocol and, when you give the address of a profile of your own, its
  catalogue. It says where two of those give a different price, currency or stock level for one
  offer. Each row says `ok`, `problem`, `not offered`, `not known` or `not checked`, and there is
  no score. `--json` prints the result for a program, `--out` writes it to a folder as JSON and as
  Markdown for a job's page, where an address is given as far as its path, and `--demo` checks the
  demo store, with `--fault interface-mismatch` for a shop whose interfaces disagree on purpose.
  The command exits with 1 when a row is a problem. It is in the command line only, and is not one of
  the MCP server's tools.
- **The repository is a GitHub Action.** One step of a workflow, `uses: VisionAIx/agentrypoint`
  at a release's tag, installs the command, runs a journey in a browser, reads without a browser
  what a store offers AI assistants, writes both results to the job's page, keeps the report folder
  as an artifact and fails unless every check passed. With `site` alone it needs no model and no
  secret. No input is written into a script, and while a check prints, the build system's own
  commands are stopped, so a line a tested page wrote cannot be read as one. `docs/ci.md` has every
  input and output, and the same checks for GitLab CI and other build systems.
- **`run` writes its result for a build system as well.** Beside `report.html` and `summary.json`
  there are now `summary.md`, the result in short as Markdown, and `junit.xml`, in which each agent
  is a suite and each run is a test. A failed run is a failure filed under its cause, with where it
  stopped, why, and the fix. A run that could not be completed is an error, because it is not a
  result about the site. An address in either file is cut to its site and path, so nothing that
  follows a `?` or sits before an `@` is carried into a page a build system shows.

### Changed

- **Every MCP tool gives all four hints.** Eight of the eleven left out whether a call changes
  anything that is there, or whether a second call does more than the first, and a client reads a
  hint that is left out as the worse of the two. What the tools do has not changed.

## 0.3.2 - 2026-12-28

### Changed

- **The two front pages say what AgentryPoint is in their first lines.** The repository's README and
  the npm package's now open with what it is, an open-source command-line tool and MCP server, and
  with the stores it works on: Shopify, WooCommerce and any other a browser can open. Each has a
  section of questions people ask, among them whether this is the WordPress plugin (it is not) and
  whether it is any vendor's own shopping agent (it is not). The npm package's description and
  keywords name Shopify and WooCommerce. Nothing in the command changes.
- **The folder for a directory of plugins speaks of the command alone.** The copy of the skill in
  `plugins/agentrypoint` no longer names the MCP server, its tools or the token of the hosted
  service, and the folder's page no longer points to the page about connecting the server. A
  directory lists only what it could review, and a server the plugin does not carry is not that.
  The rest of that copy is still the skill as given out, word for word, and the test that holds the
  two together now names each part that differs. The folder's own version is 0.3.2. The skill as
  given out, and the plugin at the top of the repository, which brings the MCP server, are as they
  were.
- **Five of the MCP server's tools say more about themselves.** `doctor`, `init_journey`,
  `validate_journey`, `stop_check` and `count_agent_traffic` now say when to call another tool
  instead, what the answer holds, and what happens in the cases an agent meets, such as a file that
  is already there or no check to stop. What the tools do is unchanged.
- **The copy of the skill in `plugins/agentrypoint` still names 0.3.1.** The folder is with a
  directory for review and stays as it was given, to the byte. Its commands run whatever copy of
  the command is installed, so nothing in it depends on the number.

### Fixed

- **A request sent from the payment step is stopped even if the page has left that step before the
  request is looked at.** This is a safety fix. On the payment step nothing but a plain read may
  be sent. The engine judged that by the page's address at the moment it looked at the request,
  so a page that reached the payment step, sent a request and moved to another address in the same
  instant had the request let through. Now a page that has been on the payment step and left it
  is held to that rule until the agent acts again, for requests and for WebSockets alike, and the
  rule is asked each time anything is decided. The engine also reads where a request says it was
  sent from (its `Referer`), which holds a payment step in a frame of its own to the rule as well.
  This can only stop more, never less: a request that was sent before the payment step and was
  still waiting to be signed when the page had been there and left is now stopped too.
  [The security page](docs/security.md) says so among its limits. It was found by a test on
  macOS, where a page's timers run late and several at once, and not on a store.
- **A request is judged by how the page stood when it was sent, even if the agent has acted since.**
  This is a safety fix, and follows from the one above. Before a request is allowed the name of its
  host is looked up, which can take long. If the agent began its next action meanwhile, a request
  from a page that had just left the payment step was let through. How the page stood is now taken
  before anything is waited for. And a page the agent last saw as a payment step by what it showed
  (card fields, with an address that names no payment step) is held in the same way once it shows
  none, until the agent acts again. Both were found by a review of the fix above, and each has a
  test that failed before the change.
- **Four tests no longer go by a page's clock.** In headless Chromium on GitHub's macOS runners a
  page's timer fires up to 150 ms late, and timers set for different moments fire together. Tests
  that had a page do one thing after another by timers failed there about one run in three. They
  now have the page wait for what has happened (the shop has the first request, the signer has
  been asked), or count the time itself. Each was seen to fail against an engine broken on
  purpose. What each one checks is unchanged but for one: of two requests alike, the one sent
  before the payment step is now stopped as well, by the fix above.
- **Four findings of the code scan are closed, with nothing changed in what the engine does.** A
  pattern for a quoted string in a signed header is written so that its range is plain to read and
  matches what it did. Three were in tests: two wrote a script out of a value, and one encoded
  only the first of a letter. Dependabot now watches the npm packages as well as the workflows.
- **The reader of signature headers is tried on text made at random.** The text of a signature
  header comes from whoever sends the request. Three tests now make such text thousands of times
  over and check that the reader reads it or refuses it without ever throwing, and that what it
  reads is the same when written out in the exact form and read again. They found nothing. They
  use `fast-check`, which is a development dependency and is not in the published package.

## 0.3.1 - 2026-12-28

### Added

- **A folder for a directory of plugins that takes no program: `plugins/agentrypoint`.** It holds
  the skill alone, with an icon and a page about itself. This copy of the skill installs nothing
  and fetches nothing. Its commands run the copy of the command that is already installed
  (`npx --no-install agentrypoint doctor`), and when there is none it tells the agent to stop and
  give the person the install page. Everything else in it is the skill as given out, word for word,
  and a test holds the two together. The plugin at the top of the repository, which brings the MCP
  server, is as it was.

### Fixed

- **A sign-in page that asks who you are first is a login wall.** Many shops ask for an email
  address or a phone number on one page, and for the password or a code on the next. Such a page has
  no password field, so a run that was sent to it and could go no further was filed under "Step
  limit or timeout reached". It is now a login wall when the page's own address says it is the
  sign-in page (`/login`, `/account/sign-in/`, `/login.html`) and the page asks for something. An
  email field on any other page, such as an offer, is not one.
- **The slider page of Alibaba's shops is bot protection.** A visitor the shop doubts is sent to a
  page with a slider to drag. The page answers 200 and carries none of the marks the engine knew, so
  a run that never got past it was filed under "Step limit or timeout reached" too. The page is now
  known by its own address and its own container, and the run's cause is "Blocked by bot
  protection", with the mark `alibaba-challenge`. A page that only uses the same words is not one.

Both were found by running the engine on shops that are open to everyone, on 28 December 2026.

## 0.3.0 - 2026-12-27

### Added

- **`agentrypoint mcp` serves the engine to an AI coding agent.** It is a Model Context Protocol
  server on standard input and output, started by the agent's own program with
  `npx -y agentrypoint mcp`. Its tools are the commands: check the machine, run the demo, write and
  check a journey file, run it and read the result, and count the AI agents in an access log. A
  check is started and then waited for in pieces, so a run of minutes fits a client that gives a
  tool call one. One check runs at a time, and a check is ended when the client leaves. `sandbox`
  is not offered: a test order is placed by a person. It answers a client of the 2025 revisions of
  the protocol and a client of revision 2026-07-28 alike. A tool is called by a model, so a journey
  file is read and written inside the working folder and nowhere else, links followed, and a result
  that quotes a store says first that the text is evidence and not an instruction. See
  [Use it from an AI coding agent](docs/mcp.md).
- **Three tools for AgentryPoint's hosted service, offered only with a token.** With
  `AGENTRYPOINT_TOKEN` set to an API token of a workspace, the server also lists the workspace's
  journeys, starts a check of one on the service and reads it. The token goes to
  https://app.agentrypoint.com and nowhere else, is sent only if it is shaped like a token, and is
  never part of an answer. Without it nothing is sent to AgentryPoint.
- **A skill for coding agents**, in [`skills/agentrypoint`](skills/agentrypoint/SKILL.md), in the
  Agent Skills format: when to reach for the engine, how to write a journey that tests what was
  meant, how to read a result without overstating it, and what not to do. A Claude Code plugin in
  this repository installs it together with the server.

### Changed

- **`.env` gives the engine's settings and nothing else.** From the `.env` file in the folder a
  command is run in, only the engine's own settings and each provider's are taken. Before, every
  name in the file went into the command's environment. And an address the file gives for a
  provider, `MODEL_BASE_URL` or `DASHSCOPE_BASE_URL`, is used only with a key the file also gives.
  With a key from your environment the address is left out and the command says so, so that a file
  in a folder you opened does not choose where your key is sent. If you kept the key in your shell
  and the address in `.env`, put both in one place.
- **`init` never writes through a link.** Unless told to replace it, the file is made only if
  nothing has its name.
- The package has one more dependency, `@modelcontextprotocol/server`, the protocol's own TypeScript
  package. Only `agentrypoint mcp` loads it.

## 0.2.1 - 2026-12-26

### Changed

- The report, the README and its pictures have AgentryPoint's new logo and colours, as on
  agentrypoint.com. The report's own logo is on a light band. A report with your name or logo keeps
  a dark band, now midnight blue in place of green, and its default accent is coral: give
  `--brand-accent` to choose your own.
- In the report, the block that explains a failure has an even border. Its small label is in the
  failure colour, in place of a thick coloured edge down one side.
- The pages install the command with `npm install agentrypoint`. A CI job in the README pins
  the version.

## 0.2.0 - 2026-12-25

### Added

- **`agentrypoint sandbox` places one test order on a store that declares itself a test store.** The
  agent makes the journey under the same rules as in any run and stops at the payment page. After it
  has stopped, a fixed script with no model types a published test card, places one test order, and
  compares what the store's own data says of it with what the page showed and what the file expects:
  discount, delivery, tax, total, stock and webhooks. An order that the store's data does not have, or
  does not say is new and paid for, does not pass. It is refused unless the store serves
  `/.well-known/agentrypoint-sandbox.json`, and refused when a key for live payments is found. `run`
  is as it was: it refuses every action it recognises that would pay or place an order, and no option
  or journey file turns that off. The demo store has a test shop at `/sandbox/` to try it on. See
  [Sandbox purchase](docs/sandbox.md).
- **A package that says which agent sent a request.** `@agentrypoint/agent-identity` checks an
  agent's signature (Web Bot Auth: HTTP Message Signatures, RFC 9421) against the keys the agent
  publishes, tells a proven agent from one that only gives a name, and holds a small policy of what
  each may do. It runs on Node, on Cloudflare Workers and in a browser, opens no connection by
  itself and has no dependencies. See [Agent identity](docs/agent-identity.md).
- **A run's requests can be signed.** Code that uses the engine's packages can give a run a `signer`
  (`createSigner` in the same package makes one). Only requests to the tested site are signed, and
  what a run may do is the same. The `agentrypoint` command does not sign.
- **A result keeps what the basket held.** `result.json` can now have a `basket`: each product, its
  variant, quantity and price, for the first 20 lines, and the total, from the store's own cart data
  when the run ended. On WooCommerce a line can also have `unit_tax`: the tax on one, and whether the
  price has it in it. It is evidence and decides nothing. It is left out when the store gave no such
  data and when the run could not be finished. A run with no `basket_has` check now reads the cart once
  at the end (`/cart.js`, then WooCommerce's cart), for at most five seconds and inside the checks' own
  time.
- **The demo store describes its products to machines.** Its product pages carry structured data, and
  it answers Shopify's `/products/<handle>.js`, WooCommerce's `/wp-json/wc/store/v1/products`, a UCP
  profile at `/.well-known/ucp` and a UCP catalogue at `/api/ucp/mcp`, at the root of the site and under
  each shop at `/f/`. The test shop at `/sandbox/` has none of these. A new shop,
  `/f/interface-mismatch/`, disagrees with itself on purpose: its catalogue gives an old price and its
  structured data says that one size is sold out. It breaks no journey.
- **`traffic --json` says what the requests were for.** Each agent has `actions`: how many of its
  requests were for discovery, the basket, an account, the checkout or something else, read from the
  method and the address. `unnamed` gives the same for every request that names no agent. What the
  command prints without `--json` is unchanged.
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
- **A fix has a second version, written to be handed over.** Beside what to change, it says what
  happened in plain words for the store's owner, who usually makes the change, where it is made (a
  file, a setting or a screen, by name) and what to look at afterwards. It comes from a fixed
  template for the cause and the platform: no model writes it, and nothing in it is taken from the
  tested page. The file names are from Dawn, Shopify's reference theme, and from WooCommerce's own
  templates, as read on 25 December 2026, and the text says so. The report shows it under each
  suggested fix, with the whole of it as plain text to paste into a ticket or an email, and it does
  so for result files written before this version too. `@agentrypoint/fixer` exports `handoverFor`
  and `handoverText`. `result.json` is unchanged. See [Failure causes](docs/failure-causes.md).
- **A journey can run in a phone-sized window.** `screen: phone` shows the pages in a window 390
  wide and 844 tall; `desktop`, 1280 by 800, is the default. Only the size changes: the browser, the
  user agent it sends and the way it is driven are the same, and there is no touch input, so a store
  that chooses its pages by user agent serves the same pages to both. The result of a `phone` run
  carries `"screen": "phone"`, and a journey that names no screen writes its results as before. See
  [Journey format](docs/journey-format.md#the-screen).
- **`agentrypoint demo` is a tour of two runs.** It tests the demo shop as it should be, then the
  same shop with a fault, and prints what stopped the second run: the step, the page, the cause, the
  reason and the fix. It ends with where the two reports are and the commands that test a store of
  your own. The fault is `consent-banner` unless `--fault` names another. `--open` opens the failing
  run's report in your default browser, and nothing is opened unless you ask. It needs no store, no
  model and no key. It exits with 0 when the first run passed and the second failed, which is what
  the tour is for. `run --demo` still makes one check of the demo shop.
- **A run prints each step as it happens.** `run` and `demo` print what the agent did, the control it
  used, how it went and how long it took, under the page it was done on. Colour is used only in a
  terminal, and not when `NO_COLOR` is set, in CI or when `TERM` is `dumb`. Output that is piped or
  saved is plain text, wrapped at 100 characters. Words that come from a page are printed without
  control characters and terminal escape sequences. `--no-steps` prints one line for each run and no
  steps, and so does `--concurrency` above 1. The line for each run is as it was.
- **`run --open` opens the report in your default browser when the check ends.** Nothing is opened
  unless you ask, and a report that cannot be opened does not change the exit code.
- **`run`, `sandbox` and `demo` check for Chromium before they start.** When it is not installed
  they print one message with the command that installs it and exit with 1. No demo shop is started
  and no folder is written.
- **A report links to each run's video and trace.** The links are relative to the report, so they
  still work when the whole folder is moved. A video that is missing, or outside the report's
  folder, is named and not linked. `renderReport` takes `reportDir` for a report that is written
  somewhere other than beside its evidence, and `report --out` uses it. `--embed-video` still puts
  the video inside the file.

### Changed

- **The report leads with the answer.** Under each agent's pass rate there is one block for each
  cause of its failed runs: the cause, the step where the first such run stopped, its page, the
  suggested fix with its snippet, and the screenshot of that step. Each run then shows its steps as
  a strip of screenshots, and a screenshot is enlarged when you choose it. The report follows a light
  or dark system setting, and it still prints. It also shows the basket at the end of a run, and
  the screen a run was made on, when the result has them. It is still one HTML file with no scripts
  and a content security policy that allows none, every value from a run is escaped as before, and
  `--brand-name`, `--brand-logo` and `--brand-accent` do what they did. `summary.json` and the
  evidence files are unchanged.
- **`run` ends with what stopped the run.** For an agent's most common cause it now gives the step
  the first such run stopped at, the page, the reason, the fix and its summary, then the report and
  the next one or two commands. `Typical fix:` has become `Fix:`, with the fix that was drafted for
  that run, when it has one. A command it suggests is written the way `run` was started itself:
  `npx agentrypoint` under `npx`, and `node packages/cli/src/bin.ts` in a copy of the repository.
  The pass-rate line, the `Most common cause:` line and the exit codes are unchanged.
- **`init` says what a run on your own store needs.** After it writes the file it lists the steps:
  set the site and the goal, give it a model and its key, then `doctor`, `validate` and `run`. The
  file it writes is unchanged.
- **`agentrypoint` with no command says where to start, and exits with 0.** It used to print the
  usage with an error and exit with 2. A command that does not exist still exits with 2.

- **The WooCommerce fix for instructions found in page content names no settings screen.** It told
  the reader to open Settings, then Products. It now says what to do: hold product reviews for
  approval before they show, remove the reviews that carry such text, and remove such text from
  descriptions.
- **The runner's main entry is smaller.** `runOnceWithTuning` and `runCheckWithTuning` are no longer
  exported from `@agentrypoint/runner`. They were made for its own tests. Use `runOnce` and
  `runCheck`.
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
- **More addresses that place an order are refused.** Magento's PayPal Express order address, and two
  of PrestaShop Checkout, were not in the table of order addresses. Opening one can place an order, so
  they are now refused on every journey, for a read too.
- **A cart could stall the judge.** A product name with a very long run of spaces, or a model reply
  built the same way, took up to a minute to read. Both now take time in proportion to their length.
- **`&amp;lt;` in a product name was read as `<`.** It is now read as `&lt;`, which is what it says.

### Security

- **What is typed into a password, a one-time code or a card field is left out of the record.** The
  text is entered on the page as before. The step in `result.json` and `trace.json`, the report and
  the lines the command prints hold `(hidden)` in its place, and say "hidden text". A field counts
  when it is of type `password`, when its `autocomplete` names a password, a one-time code, or a
  card's number, expiry or security code, or when its name speaks of one of these. A step that
  ended before a field could be looked at (no field of that name, a covered field, an element that
  is not a text field) keeps no text either. Text typed into any other field is recorded as it
  was.
- **The report shows a step's outcome as text.** `agentrypoint report <dir>` reads a `summary.json`,
  and one made by somebody else could put markup where the outcome of a step belongs. It is now
  escaped like every other value, and the report's content security policy also refuses forms and
  a base address.
- **`--open` starts the system's own program.** On Windows and macOS the program that opens the
  report is named by its full path, so a file of the same name in the folder a check is run from is
  not started in its place. It starts in a system folder, and without the model keys and other
  secrets of the environment the command was run in.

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
