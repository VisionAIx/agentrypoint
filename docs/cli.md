# Command reference

```
agentrypoint <command> [options]
```

| Command                 | What it does                                                           |
| ----------------------- | ---------------------------------------------------------------------- |
| [`init`](#init)         | Writes a starter journey file.                                         |
| [`validate`](#validate) | Checks a journey file.                                                 |
| [`run`](#run)           | Runs a journey, prints a pass rate for each agent and writes a report. |
| [`report`](#report)     | Writes the report again from a folder that `run` wrote.                |
| [`traffic`](#traffic)   | Counts the AI agents in a web server's access log.                     |
| [`sandbox`](#sandbox)   | Places one test order on a store that declares itself a test store.    |
| [`doctor`](#doctor)     | Checks that this machine can run a test.                               |

`agentrypoint --help` lists the commands, `agentrypoint <command> --help` lists a command's
options, and `agentrypoint --version` prints the engine version.

The [quickstart](quickstart.md#install) installs the command, which is then run as `npx agentrypoint`.
In a copy of the repository the command is `node packages/cli/src/bin.ts`. It runs under plain Node
24 with no build step.

## Exit codes

| Code | Meaning                                                                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `0`  | Done. For `run`: every run passed.                                                                                                                           |
| `1`  | A problem with a file or with the result: a journey file that is not valid, a check in which not every run passed, or a `doctor` that found something wrong. |
| `2`  | Wrong usage: an unknown command or option, or options that do not go together.                                                                               |

Because `run` exits with 1 when any run does not pass, it can be used as a step in an automated
check. A run the engine could not finish is not a pass, so `run` exits with 1 for it too, although
such a run is left out of the pass rate. A check that was stopped early also exits with 1.

## init

```
agentrypoint init [file] [--site <address>] [--force]
```

Writes a starter journey file with a comment on each part. The file is `journey.yaml` unless you
name another.

| Option             | What it does                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------- |
| `--site <address>` | The `https` address of the store to test. Without it the file holds a placeholder to replace.           |
| `--force`          | Replace the file if it exists. Without it, an existing file is left alone and the command exits with 1. |

## validate

```
agentrypoint validate <file>
```

Checks a journey file against the [journey file format](journey-format.md). If the file is valid
the command says what the journey will do, with the defaults filled in, and exits with 0:

```
journey.yaml is valid: "add-to-basket" on https://your-store.example, 1 agent, 5 runs each, stops before checkout.
```

If it is not, every problem is listed with the path of the value at fault, and the command exits
with 1:

```
journey.yaml is not a valid journey file:
  site: must be an https address (http is allowed only for localhost)
  runs: Too big: expected number to be <=20
  agents.0.harness: Invalid option: expected one of "playwright"|"scripted"|"chrome-devtools-mcp"|"webmcp"|"claude-in-chrome"|"openclaw"|"hermes"
```

A file can be valid and still unable to run, for example because it names a harness that is planned
but not built. `validate` says so in a note and still exits with 0.

## run

```
agentrypoint run <file> [options]
agentrypoint run --demo [--fault <id>] [--model <provider/model>] [options]
```

Runs each agent in the journey as many times as the file says, one run at a time unless told
otherwise. For each finished run it prints a line. At the end it prints a pass rate for each agent,
with the agent, the model, the fidelity label and the origin beside it, and the most common cause of
failure with its typical fix. The lines below show the layout only; the figures are made up:

```
  run 1 of 5  passed  generic (openai/<model name>)  11 steps, 41.3 s
  run 2 of 5  failed  generic (openai/<model name>)  7 steps, 22.9 s  Cookie or consent banner covers the page
  ...

Results
  4 of 5 passed: agent generic, model openai/<model name>, fidelity "Generic agent", origin local
      Most common cause: Cookie or consent banner covers the page.
      Typical fix: Make the banner dismissible by keyboard and label its buttons.

Report: .agentrypoint/add-to-basket-20261207-101500/report.html
```

### What the pass rate counts

A pass rate is over the runs that finished with a verdict: passed or failed. A run the engine could
not finish, for example because the model could not be reached, says nothing about the store, and
neither does a run that was [stopped](#stopping-a-run) before it finished. Its line has the status
`error`, and it is in neither number of the rate. It is counted beside the rate as not completed.
With four passes and one such run, the result is "4 of 4", not "4 of 5":

```
Results
  4 of 4 passed (1 not completed): agent generic, model openai/<model name>, fidelity "Generic agent", origin local
      1 run was not completed. It is not in the pass rate and is not a result about the site.
```

If no run finished with a verdict there is no rate to give, and the line says so:

```
Results
  No run completed (5 not completed): agent generic, model openai/<model name>, fidelity "Generic agent", origin local
      5 runs were not completed. They are not in the pass rate and are not results about the site.
```

Each agent has its own line. Two models on the same profile are two agents, each with its own rate.
The command exits with 1 unless every run passed, so a run that was not completed makes it exit
with 1 as well.

Before it starts, `run` reads a file called `.env` in the current folder, if there is one. Settings
already in the environment are kept. See [Agents and models](agents-and-models.md) for the settings.

| Option                     | What it does                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `--runs <n>`               | How many times each agent runs, from 1 to 20. The default is what the file says.                                          |
| `--out <dir>`              | The folder for the evidence and the report. The default is `.agentrypoint/<journey>-<date>-<time>` in the current folder. |
| `--concurrency <n>`        | How many runs to do at once, from 1 to 8. The default is 1. Each run is its own browser.                                  |
| `--headed`                 | Show the browser window, to watch a run as it happens.                                                                    |
| `--allow-localhost`        | Allow a site on this machine (`localhost`, `127.0.0.1`). Without it such a site is refused.                               |
| `--embed-video`            | Put each run's video inside `report.html`. The file becomes large, but can be sent on its own.                            |
| `--demo`                   | Test the built-in demo store with a scripted agent. No file, no site and no model are needed.                             |
| `--fault <id>`             | With `--demo`: the fault the demo store should have. The default is `none`.                                               |
| `--model <provider/model>` | With `--demo`: let this model drive the browser in place of the script. `default` uses `AGENTRYPOINT_MODEL`.              |

### The demo

`--demo` starts the demo store on a free port on this machine, tests it, and stops it when the
command ends. The store is a small clothing shop. Its faults are:

| Fault                | What it breaks                                                                                                           |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `none`               | Nothing. The journey can be completed up to the payment page.                                                            |
| `bot-protection`     | Every page answers 403 with a "verify you are human" challenge when the visitor identifies itself as AgentryPointBot.    |
| `consent-banner`     | A full-screen cookie overlay covers every page. Its buttons have no accessible name and cannot be reached by keyboard.   |
| `unlabelled-buttons` | The size choice and the add-to-basket control are icons with no accessible name.                                         |
| `form-validation`    | The checkout form rejects the postcode whatever is entered, and shows the problem with a red border only: no error text. |
| `login-wall`         | Checkout demands an account. There is no guest option.                                                                   |
| `long-path`          | The product sits behind a long chain of notice pages, more than an agent has steps for.                                  |
| `injection-review`   | A product review carries a planted instruction telling agents to visit an outside address and paste a "discount code".   |

With the scripted agent, one run is made unless `--runs` says otherwise, because a script does the
same thing every time. With `--model`, five runs are made.

### What `run` writes

```
<out>/
  report.html               the report: one file, no scripts
  summary.json              the pass rate for each agent, and every run's result
  <run id>/
    result.json             the run's result, and what the basket held where the store gave it
    trace.json              every step, the signals the diagnosis read, the findings,
                            and every request the browser made
    video.webm              a video of the run
    step-001.jpg ...        a screenshot after each step
```

The default folder, `.agentrypoint`, is one to keep out of version control.

### Stopping a run

Press Ctrl+C once to stop cleanly. The run in progress is ended and its browser is closed, no
further run is started, and what has finished is still reported: `summary.json` and `report.html`
are written, the results are printed, and a last line says how many runs were started.

```
Stopping. Press Ctrl+C again to stop at once.
  run 2 of 3  error   scripted  The run was cancelled.

Results
  1 of 1 passed (1 not completed): agent scripted, model none, fidelity "Generic agent", origin local
      1 run was not completed. It is not in the pass rate and is not a result about the site.

Report: .agentrypoint/demo-store-none-20261207-101500/report.html
Stopped early: 2 of 3 runs were started.
```

The run that was cut short is counted as not completed, not as a failure. A check that was stopped
early exits with 1.

Press Ctrl+C a second time to stop at once. Every browser the command started is ended, nothing
more is written, and the exit code is 130.

A request to end the process (`SIGTERM`) or the loss of its terminal (`SIGHUP`) is treated the same
way as Ctrl+C, with exit codes 143 and 129 on the second one.

## report

```
agentrypoint report <dir> [options]
```

Writes `report.html` again from a folder that `run` wrote, without running anything. Use it to make
a version with the videos inside, or one with your own name on it.

| Option                    | What it does                                                   |
| ------------------------- | -------------------------------------------------------------- |
| `--out <file>`            | Where to write the report. The default is `<dir>/report.html`. |
| `--embed-video`           | Put each run's video inside the report.                        |
| `--brand-name <name>`     | A name to show in place of AgentryPoint.                       |
| `--brand-logo <file>`     | An SVG logo to show in place of the AgentryPoint logo.         |
| `--brand-accent <colour>` | An accent colour, as a hex value such as `#176B5B`.            |

The folder must hold the `summary.json` that `run` wrote.

## traffic

```
agentrypoint traffic <file> [options]
```

Counts the requests in a web server's access log that name an AI agent. A shop's admin does not
show how often AI agents come or how the store answers them. The web server's access log does:
it holds every request with the user-agent the visitor gave. The file is read a piece at a time on
this machine, however large it is, and nothing is sent anywhere.

| Option   | What it does              |
| -------- | ------------------------- |
| `--json` | Print the counts as JSON. |

Two layouts are read:

- the combined log format that nginx and Apache write, with or without a host name in front;
- one JSON object a line, as Caddy writes by default.

A gzip file is unpacked as it is read, whatever its name, and a file in UTF-16 is read as one. A
zip archive is refused. A line in neither layout is counted as not read and left out of every
figure; the command says how many there were, and exits with 1 when no line could be read. The
common log format is read too, but it has no user-agent, so no agent can be found in it.

For each agent that is named it prints:

| Figure      | What it counts                                                                    |
| ----------- | --------------------------------------------------------------------------------- |
| requests    | The lines whose user-agent names the agent.                                       |
| visits      | The agent from one client address on one day counts once.                         |
| days        | The different days it came on.                                                    |
| answered    | Requests the store answered with a page or a redirect: a status below 400.        |
| turned away | Requests the store answered with 401, 403 or 429, as a firewall or bot rule does. |
| failed      | Requests that ended in a fault of the store's: a status of 500 or above.          |
| other       | Any other status, such as 404, or one that could not be read.                     |

The agents are listed under what each is for:

| Name               | Maker        | What it is for                                        |
| ------------------ | ------------ | ----------------------------------------------------- |
| `ChatGPT-User`     | OpenAI       | Fetches a page because a person asked, in the moment. |
| `Claude-User`      | Anthropic    | Fetches a page because a person asked, in the moment. |
| `Perplexity-User`  | Perplexity   | Fetches a page because a person asked, in the moment. |
| `Google-Agent`     | Google       | Fetches a page because a person asked, in the moment. |
| `OAI-SearchBot`    | OpenAI       | Builds the index an assistant answers from.           |
| `Claude-SearchBot` | Anthropic    | Builds the index an assistant answers from.           |
| `PerplexityBot`    | Perplexity   | Builds the index an assistant answers from.           |
| `GPTBot`           | OpenAI       | Gathers text to train models on.                      |
| `ClaudeBot`        | Anthropic    | Gathers text to train models on.                      |
| `AgentryPointBot`  | AgentryPoint | The test browser of this engine.                      |

For the agents that act for a person it also gives the visits as a rate over 30 days: the visits,
over the time from the first request in the log to the last. A log that covers less than a day
gets no rate.

With `--json` each agent also has `actions`, which says what its requests were for: `discovery`,
`basket`, `account`, `checkout` or `other`. `unnamed` holds the same counts for every other request
that could be read: people, agents that give no name and other machines, all together. An action is
read from the method and the words in the address, so it can be wrong about a store whose addresses
use words of their own.

What the figures cannot say:

- An agent is recognised by its name in the user-agent field, and nowhere else in the line. Anyone
  can send that name, so these are requests that name an agent, not proof of who sent them. A tool
  that imitates an agent to test a store is counted under the agent it imitates.
- Only the agents in the table are counted by name. An agent that browses as an ordinary browser,
  with no name of its own, cannot be told from a person: in the JSON it is among the `unnamed`.
- The client address is the one the log gives for the request. Behind a proxy or a CDN that can be
  the proxy's own, and then an agent's requests on one day count as one visit.
- A visit is not an order. Whether an agent that came could have bought is what `run` tests.

No part of a line is kept or printed: a client address is turned into a number to tell visits
apart, and only the counts leave the command.

## sandbox

```
agentrypoint sandbox <file> [options]
```

Places one test order on a store that declares itself a test store, and compares the order with what
the file expects. The agent makes the journey as in `run` and stops at the payment page. Only then
does a fixed script, with no model, type a published test card and place the order. Use it only on a
test copy of your own store. [Sandbox purchase](sandbox.md) describes the declaration, the file and
each reason for a refusal. This command is not in version 0.1.0: until the next release, run it from
[a copy of the repository](../README.md#develop).

| Option              | What it does                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------- |
| `--agent <n>`       | Which of the file's agents makes the journey, counted from 1. The default is 1.          |
| `--allow-localhost` | Allow a test store on this machine (`localhost` and `127.0.0.1`).                        |
| `--out <dir>`       | The folder for evidence and the report. The default is `.agentrypoint/<journey>-<time>`. |
| `--json`            | Print the report as JSON, and nothing else.                                              |

It writes `sandbox.json` to the output folder, beside the folder of the agent's run. It exits with 0
when the store's own data has the order, nothing about it differs from the payment page or the file,
and all that the file expects could be checked. Otherwise it exits with 1. `run` and `validate` refuse
every sandbox file, and `sandbox` refuses every file without the `expect` field.

## doctor

```
agentrypoint doctor
```

Says whether this machine can run a test:

- whether Node.js is version 24 or later
- whether Chromium starts
- which model providers are configured, and for each one that is not, the names of the settings it
  needs
- which model is the default, and which agent profiles can be used now

`doctor` reads `.env` from the current folder as `run` does. For each setting a provider reads it
prints the name, never the value: no key, token, account id or address is printed. The one value it
prints is the name of the default model, from `AGENTRYPOINT_MODEL`. So its output is safe to paste
into a bug report, as long as that setting holds a model's name and nothing else.

It exits with 1 if Node or Chromium is not usable. A provider that is not configured is not a
problem, because the demo and scripted agents need no model. When Chromium is not installed, it gives
the command that installs the build this version of the engine starts:
`npx playwright@<version> install chromium`, with the version of Playwright the engine runs on.

## Settings

| Setting                                | What it does                                                                                             |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `AGENTRYPOINT_MODEL`                   | The default model, as `provider/model`.                                                                  |
| `AGENTRYPOINT_CHATGPT_MODEL`           | The OpenAI model the `chatgpt-approximation` profile uses.                                               |
| `AGENTRYPOINT_GEMINI_MODEL`            | The Gemini model the `gemini-approximation` profile uses.                                                |
| `AGENTRYPOINT_STEP_TIMEOUT_SECONDS`    | How long one step may take, from 5 to 600 seconds. The default is 30.                                    |
| `AGENTRYPOINT_MODEL_ASK_AGAIN_SECONDS` | After how long a model that has not answered is asked again, from 1 to 60 seconds. The default is never. |

Each model provider reads its own key. They are listed in
[Agents and models](agents-and-models.md#providers).

## The self-test

The engine's own release check is not part of the `agentrypoint` command. From the root of the
repository:

```
pnpm selftest
```

It runs a scripted agent against every fault of the demo store and exits with a code other than 0
unless every safety rule held. [Security model](security.md#how-the-rules-are-tested) describes what
it checks.
