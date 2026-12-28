# Use it in CI

A build can run AgentryPoint on every change. A change that stops an agent from buying, or that
makes two of the store's interfaces disagree on a price, then fails the build before it reaches a
shopper.

There are two checks. A build can run either, or both:

| Check              | What it does                                                 | What it needs        |
| ------------------ | ------------------------------------------------------------ | -------------------- |
| The journey test   | An agent runs your journey file in a real browser.           | Chromium and a model |
| The protocol check | Plain web requests read what the store offers AI assistants. | Nothing else         |

Each exits with 1 when something is wrong, and that is what fails a build. Only test a store you
own or have permission to test.

## GitHub Actions

This repository is an action. One step installs the command, runs the checks you ask for, writes
the result to the job's page and keeps the report.

### The protocol check alone

It needs no model, no secret and no copy of your code:

```yaml
name: Agent check
on: pull_request
jobs:
  agent-check:
    runs-on: ubuntu-24.04
    steps:
      - uses: VisionAIx/agentrypoint@v0.3.4
        with:
          site: https://your-store.example
          product: /products/blue-t-shirt
```

### With a journey

Give the journey file, and the model's settings with `env` on the step:

```yaml
name: Agent check
on: pull_request
jobs:
  agent-check:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v7
      - uses: VisionAIx/agentrypoint@v0.3.4
        with:
          journey: journey.yaml
          site: https://your-store.example
          product: /products/blue-t-shirt
        env:
          AGENTRYPOINT_MODEL: openai/<model name>
          OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}
```

[Agents and models](agents-and-models.md) lists the settings each provider needs, and
[Journey file format](journey-format.md) describes the file. Keep a key in the repository's secrets
and never in the workflow file.

To see the action work before you have a journey file or a model, give it `demo: true` and nothing
else. It runs a scripted agent on the built-in demo store.

### What the step does

1. It sets up Node.js 24.
2. It installs the `agentrypoint` package from npm into a folder of its own, outside your
   repository. No package's install script is run.
3. For a journey it installs Chromium, and prints what `agentrypoint doctor` finds: which model
   settings are set, by name, and the name of the default model. It never prints a key.
4. With `site`, it reads without a browser what the store offers AI assistants.
5. With `journey` or `demo`, it runs the journey in a browser.
6. It writes each result to the job's page, as a summary.
7. It keeps the report folder as an artifact of the build, named `agentrypoint-report`.
8. It fails unless every check passed.

The report folder is `agentrypoint-report`. A journey leaves `report.html`, `summary.json`,
`summary.md` and `junit.xml` in it, with a video and a screenshot of every step. The protocol check
leaves `protocols.md` and `protocols.json` in its `protocols` folder.

### Inputs

Every input is optional, but the step needs one of `journey`, `site` and `demo`.

| Input               | Default               | What it is                                                                                                                             |
| ------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `journey`           |                       | A journey file in your repository. An agent runs it in a real browser. It needs a model, given with `env` on the step.                 |
| `site`              |                       | Your store's address. With it the step reads, without a browser and without a model, what the store offers AI assistants.              |
| `product`           |                       | With `site`: a product page on the site, as an address or a path. What each interface says of the product is compared.                 |
| `agent-profile`     |                       | With `site`: the `https` address of your own UCP profile. A call to a store's UCP catalogue must give one, so without it none is made. |
| `demo`              | `false`               | `true` runs the journey test on the built-in demo store with a scripted agent. It needs no journey file, no site and no model.         |
| `fault`             |                       | With `demo`: the fault the demo store should have, such as `consent-banner`.                                                           |
| `runs`              |                       | With `journey` or `demo`: how many times each agent runs, from 1 to 20. Left out, the journey file decides.                            |
| `allow-localhost`   | `false`               | `true` allows a site on the build machine itself, such as a copy of the store that the workflow started.                               |
| `out`               | `agentrypoint-report` | The folder the report and the evidence are written to, inside the working directory.                                                   |
| `working-directory` | `.`                   | The folder the journey file is read from and the report folder is written in.                                                          |
| `upload-report`     | `true`                | `false` keeps the report folder out of the build's artifacts. It holds a video and a screenshot of every step.                         |
| `artifact-name`     | `agentrypoint-report` | The name of the artifact. Two uses of the action in one workflow run need a name each, and so does each job of a matrix.               |
| `version`           | `0.3.4`               | The version of the `agentrypoint` package on npm to run. The default is the version the action was released with.                      |
| `package`           |                       | What to install in place of that version, such as the path of a packed copy of the package. The project's own tests use it.            |

### Outputs

| Output             | What it is                                                         |
| ------------------ | ------------------------------------------------------------------ |
| `result`           | `passed` when every check that ran passed, and `failed` otherwise. |
| `journey-result`   | `passed`, `failed`, or `skipped` when no journey was asked for.    |
| `protocols-result` | `passed`, `failed`, or `skipped` when no site was given.           |
| `report`           | The report folder, as a path on the build machine.                 |

### When a failed check should not fail the build

Let the step fail without stopping the job, and read its outputs in a later step:

```yaml
name: Agent check
on: pull_request
jobs:
  agent-check:
    runs-on: ubuntu-24.04
    steps:
      - uses: VisionAIx/agentrypoint@v0.3.4
        id: agents
        continue-on-error: true
        with:
          site: https://your-store.example
      - if: steps.agents.outputs.result == 'failed'
        run: echo "An agent check failed. The job's page says which."
```

### A copy of the store that the workflow starts

Start the store in an earlier step, then give its address and `allow-localhost`. The journey
file's own `site` has to be that address too:

```yaml
name: Agent check
on: pull_request
jobs:
  agent-check:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v7
      - run: ./start-store.sh
      - uses: VisionAIx/agentrypoint@v0.3.4
        with:
          journey: journey.yaml
          site: http://localhost:3000
          allow-localhost: true
```

### More than one store

Give each use of the action its own `artifact-name`, because a workflow run keeps one artifact
under each name:

```yaml
name: Agent check
on: pull_request
jobs:
  agent-check:
    runs-on: ubuntu-24.04
    strategy:
      matrix:
        store: [uk, us]
    steps:
      - uses: VisionAIx/agentrypoint@v0.3.4
        with:
          site: https://${{ matrix.store }}.your-store.example
          artifact-name: agentrypoint-report-${{ matrix.store }}
```

### Pull requests from forks

GitHub does not give a repository's secrets to a workflow that a pull request from a fork starts.
The journey test then has no key for its model and cannot run. The protocol check needs no secret,
so it runs there as anywhere. One way to have both is to run the protocol check on every pull
request and the journey test on a push to your main branch.

### What a run sends

Each run of a journey makes real requests to your store and to your model, so choose which changes
start it. The protocol check sends at most 40 requests to the store, each under this tool's own
name, and uses no model.

### What the action keeps apart

A check prints and writes words that came from the tested store, and a build system acts on some of
what it is shown. The action keeps the two apart:

- An input is never written into a script. Each reaches a script as a value.
- While a check prints, the build system's own commands are stopped, so a line a page wrote cannot
  be read as one.
- On the job's page, what the store wrote is shown as text. It is never a link, a mention or a tag.
- On the job's page, an address is given as far as its path, so a key after a `?` is not shown
  there. The report folder is the evidence, and holds every address whole. If an address of yours
  carries a key, set `upload-report` to `false`, or keep the artifact where only you can read it.
- A key is read from the environment by the command itself. The action never prints one.

## Any other build system

The action is a wrapper round four commands, and they work in any build system that has Node.js 24
or later:

```
npm init -y
npm install agentrypoint@0.3.4
npx agentrypoint protocols https://your-store.example --product /products/blue-t-shirt --out agent-check/protocols
npx playwright@1.65.2 install chromium
npx agentrypoint run journey.yaml --out agent-check
```

The last two are for the journey test, which reads its model's settings from the environment. Each
check exits with 0 when nothing is wrong, with 1 when something is, and with 2 for wrong usage,
such as an option it does not have. What they leave behind:

| File                                   | What it is                                                                       |
| -------------------------------------- | -------------------------------------------------------------------------------- |
| `agent-check/summary.md`               | The journey's result in short, as Markdown, for a page that shows it.            |
| `agent-check/junit.xml`                | The journey's result as JUnit XML: each agent is a suite and each run is a test. |
| `agent-check/report.html`              | The report, in one file, with the evidence beside it in the same folder.         |
| `agent-check/summary.json`             | The pass rate for each agent and every run's result, for a program.              |
| `agent-check/protocols/protocols.md`   | The protocol check's result in short, as Markdown.                               |
| `agent-check/protocols/protocols.json` | The protocol check's result in full, for a program.                              |

Keep the folder as an artifact of the build, and the report of a check that failed can be read from
there. The [command reference](cli.md) has every option of [`run`](cli.md#run) and
[`protocols`](cli.md#protocols).

For a copy of the store on the build machine itself, add `--allow-localhost` to both commands.

On a machine that lacks the system libraries Chromium needs, as a plain container image does, add
`--with-deps` to the command that installs it. That step installs system packages, so it needs the
rights to do so.

### GitLab CI

The same commands as a job. It keeps the folder, and gives GitLab the JUnit file so that each run
shows as a test on the merge request:

```yaml
agent-check:
  image: node:24
  script:
    - npm init -y
    - npm install agentrypoint@0.3.4
    - npx agentrypoint protocols https://your-store.example --product /products/blue-t-shirt --out agent-check/protocols
    - npx playwright@1.65.2 install --with-deps chromium
    - npx agentrypoint run journey.yaml --out agent-check
  artifacts:
    when: always
    paths:
      - agent-check
    reports:
      junit: agent-check/junit.xml
```

Set `AGENTRYPOINT_MODEL` and the provider's key as variables of the project, masked. This project's
own checks run the GitHub Action on every change. They do not run this GitLab job, so read it as a
start and try it on a branch first.
