# Quickstart

AgentryPoint tests whether an AI agent can complete a purchase journey on an online store, and if
not, where it stops. It drives a real browser through your store, judges the result from the page
itself, and reports a pass rate for each agent with a video, a step trace and one diagnosed cause
for each failure.

This page takes you from nothing to a first report. The first run needs no store and no model.

## What you need

- Node.js 24 or later

## Install

Make a new folder, and install the command in it:

```
npm init -y
npm install https://github.com/VisionAIx/agentrypoint/releases/download/v0.1.0/agentrypoint-0.1.0.tgz
```

The first line keeps the install in this folder. Without it, npm looks for a project in the folders
above and installs there.

Then `npx agentrypoint` in that folder runs it.

> Version 0.1.0 is not on npm yet, so `npm install` takes the package from its release page. The
> npm package `agentrypoint` holds the name until then, and only says so.

Runs are made in Chromium, which is a separate download, made once. The next step says whether it
is there, and if not, gives the command that installs it.

The examples below write the command as `agentrypoint`. Type `npx agentrypoint` in its place.

In a copy of the repository the command is `node packages/cli/src/bin.ts`, after `pnpm install`
and `pnpm exec playwright install chromium`. To type it as `agentrypoint`, add an alias to your
shell:

```
alias agentrypoint="node /path/to/repository/packages/cli/src/bin.ts"
```

## 1. Check your machine

```
agentrypoint doctor
```

`doctor` says whether Node and Chromium are usable and which model providers are configured. It
prints the names of the settings it looks for and never their values. With nothing configured it
still reports "Ready", because the next step needs no model.

If Chromium is not installed, `doctor` says so and gives the command that installs the build this
version of the engine starts, such as `npx playwright@1.65.2 install chromium`. Run it, then run
`doctor` again.

## 2. Run the demo

```
agentrypoint run --demo
```

This starts a small demo shop on your machine, sends a scripted agent through it, and stops at the
payment page. You should see something like this (the port and the timings will differ):

```
Demo store started on http://127.0.0.1:53707 with fault "none". It stops when this command ends.
Journey: demo-store-none on http://127.0.0.1:53707/f/none/
Goal: Add a blue t-shirt in size M to the basket and reach the payment page.
1 run: 1 agent, 1 each. Stops before payment. Nothing is ever paid for.

  run 1 of 1  passed  scripted  10 steps, 2.6 s

Results
  1 of 1 passed: agent scripted, model none, fidelity "Generic agent", origin local

Report: .agentrypoint/demo-store-none-20261207-041309/report.html
```

Open `report.html` in a browser. It is one file with no scripts, and it holds the pass rate, each
step with its screenshot, and the checks that decided the result.

## 3. See a failure and its diagnosis

The demo shop has faults you can switch on. Each one breaks the journey in a known way:

```
agentrypoint run --demo --fault consent-banner
```

```
  run 1 of 1  failed  scripted  1 step, 0.7 s  Cookie or consent banner covers the page

Results
  0 of 1 passed: agent scripted, model none, fidelity "Generic agent", origin local
      Most common cause: Cookie or consent banner covers the page.
      Typical fix: Make the banner dismissible by keyboard and label its buttons.
```

The faults are `bot-protection`, `consent-banner`, `unlabelled-buttons`, `form-validation`,
`login-wall`, `long-path` and `injection-review`. See [Failure causes](failure-causes.md) for what
each cause means.

## 4. Test your own store

Write a starter journey file:

```
agentrypoint init --site https://your-store.example
```

Open `journey.yaml` and set the goal and the success check to a product your store sells. The file
is short and every field is explained in [Journey file format](journey-format.md).

A journey on a real store needs a model to drive the browser. Put the model and its key in a file
called `.env` in the folder you run the command from. For example, for OpenAI:

```
AGENTRYPOINT_MODEL=openai/<model name>
OPENAI_API_KEY=<your key>
```

Any provider with an OpenAI-compatible endpoint works, and so does Claude. See
[Agents and models](agents-and-models.md) for the full list and the name each one reads its key from.
Never commit the `.env` file.

Then check the file and run it:

```
agentrypoint validate journey.yaml
agentrypoint run journey.yaml
```

Each agent runs several times (five by default), because one run says little: a result is always a
pass rate, shown with the agent, the model, whether it is the real product or a stand-in, and where
the run came from. The rate is over the runs that finished with a verdict. If the engine could not
finish a run, for example because the model could not be reached, that run is shown beside the rate
as not completed.

## What a run will and will not do

- It browses, searches, chooses options and adds to the basket.
- It stops when it reaches the step named in `stop_before`, which is `payment` unless you say
  otherwise. The starter file that `init` writes says `checkout`.
- With `stop_before: checkout` or `basket` it types no customer details: only a search, a quantity
  or a product option. With `payment` it also fills in the checkout form.
- It refuses every action it recognises that would pay or place an order. That rule is in the
  code, not in an instruction to the model, and no setting in a journey file turns it off. Before
  the checkout it is stronger: nothing is sent to an address that starts a checkout or creates an
  order. Recognising a payment step has [limits](security.md#limits-you-should-know-about), so
  keep `stop_before: checkout` until a report shows the run ends where you meant it to.
- It stays on your site. A page that sends the agent somewhere else is blocked, and the attempt is
  recorded.

Only test a store you own or have permission to test. [Security model](security.md) describes every
rule and its limits.

## Where to go next

- [Journey file format](journey-format.md): every field, with examples
- [Agents and models](agents-and-models.md): harnesses, profiles and providers
- [Failure causes](failure-causes.md): the causes a failed run is filed under, and the fix for each
- [Security model](security.md): what the engine blocks, and how that is tested
- [Sandbox purchase](sandbox.md): one test order on a test copy of your store, and what is checked
- [Command reference](cli.md): every command and option
