# Agents and models

An agent in AgentryPoint is three things: a harness that drives the browser, a model that decides
what to do, and a fidelity label that says honestly what the result stands for. Every result names all
three, beside the pass rate.

## Harnesses

A harness is how an agent is run.

| Harness               | Status    | What it is                                               |
| --------------------- | --------- | -------------------------------------------------------- |
| `playwright`          | Available | A model drives a Chromium browser, one action at a time. |
| `scripted`            | Available | A fixed list of actions is replayed. No model is used.   |
| `chrome-devtools-mcp` | Planned   |                                                          |
| `webmcp`              | Planned   |                                                          |
| `claude-in-chrome`    | Planned   |                                                          |
| `openclaw`            | Planned   |                                                          |
| `hermes`              | Planned   |                                                          |

A planned harness is named in the journey format so that files written today stay valid, but it
cannot run yet. A run that asks for one ends with a clear error, not a result.

### How the `playwright` harness works

Each step has three parts.

1. **Observe.** The harness reads the page as a short list of the things a person could use: links,
   buttons, fields and choices. Each has a role, an accessible name, its state and a reference such
   as `e12`. The list is kept short (up to 60 elements, visible ones first) so that it fits a small
   model, and comes with the page's address, its title and an excerpt of its text. An element with
   no accessible name is shown as having none, and is counted, because it is both an obstacle to the
   agent and something worth fixing.
2. **Decide.** The model is given the goal, the observation and a short history of what it has done,
   and picks one action by calling a tool.
3. **Act.** The harness carries the action out, and enforces the safety rules itself. It does not
   rely on the model to behave. See [Security model](security.md).

The model has exactly nine tools, one for each action, and nothing else: no shell, no files.

| Tool      | What it does                                                           |
| --------- | ---------------------------------------------------------------------- |
| `click`   | Clicks an element.                                                     |
| `type`    | Replaces the contents of a text field, and can press Enter afterwards. |
| `select`  | Chooses an option in a dropdown.                                       |
| `scroll`  | Scrolls up or down.                                                    |
| `goto`    | Goes to an address on the tested site.                                 |
| `back`    | Goes back a page.                                                      |
| `wait`    | Waits, for up to ten seconds.                                          |
| `finish`  | Ends the task, saying whether the goal was reached.                    |
| `give_up` | Ends the task because the goal cannot be reached.                      |

A model that does not support tool calling may answer with the action as JSON in its reply.

If a reply has no usable action, the model is told what was wrong and asked once more. If the second
reply is no better, the step is recorded as failed and the run carries on. If the model declines the
task, the run ends and is recorded with the cause "Agent refused the task", which is reported
separately from problems with the site. If the model cannot be reached twice in a row, or does not
answer within the time one step may take, the run ends as an engine fault, which is not a result
about the site at all.

## Models

A model is named `provider/model`, for example `openai/<model name>`. Only the first slash
separates the two, so a model name may contain slashes of its own.

The default model is the one named in the `AGENTRYPOINT_MODEL` setting. An agent uses it when its
`model` is left out, or is `default` or `any-openai-compatible`. On Cloudflare Workers AI the
documented default is `workers-ai/@cf/openai/gpt-oss-120b`, the model that did best in the engine's
own runs on its demo store: see [Model notes](model-notes.md).

Settings are read from the environment, and `agentrypoint run` also reads a `.env` file in the
folder it is run from. Never commit that file. Only these settings are taken from it, and an address
it gives is used only with a key it also gives: see [`run`](cli.md#run).

### Providers

| Provider                             | Name in a model reference | Settings it reads                                               |
| ------------------------------------ | ------------------------- | --------------------------------------------------------------- |
| OpenAI                               | `openai`                  | `OPENAI_API_KEY`                                                |
| Google Gemini                        | `gemini`                  | `GEMINI_API_KEY`                                                |
| Mistral                              | `mistral`                 | `MISTRAL_API_KEY`                                               |
| GLM (Z.ai)                           | `glm`                     | `ZAI_API_KEY`                                                   |
| Qwen (Alibaba Model Studio)          | `qwen`                    | `DASHSCOPE_API_KEY`, `DASHSCOPE_BASE_URL`                       |
| OpenRouter                           | `openrouter`              | `OPENROUTER_API_KEY`                                            |
| Cloudflare Workers AI                | `workers-ai`              | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`                 |
| Ollama (local)                       | `ollama`                  | `OLLAMA_BASE_URL`                                               |
| Any other OpenAI-compatible endpoint | `custom`                  | `MODEL_BASE_URL`, and `MODEL_API_KEY` if the endpoint wants one |
| Anthropic (Claude)                   | `anthropic`               | `ANTHROPIC_API_KEY`                                             |

Claude is reached through Anthropic's own interface. Every other provider is reached through its
OpenAI-compatible endpoint.

`agentrypoint doctor` shows which providers are configured. It prints the names of the settings and
never their values.

No model name is built into the engine except Claude's default, `claude-opus-5-5`, which is used
when a reference says `anthropic/` with no model after it. For every other provider you name the
model, so that the report can.

## Profiles and what a result stands for

A result is only useful if you know what produced it. Every agent carries one of three fidelity
labels.

| Fidelity label | Meaning                                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Generic agent  | A general-purpose harness with the model you chose. It shows whether an agent can use the store, not what any one product would do.       |
| Approximation  | The generic harness with one vendor's model, standing in for that vendor's agent. It is not the vendor's product, and the report says so. |
| Real product   | The vendor's own agent. No harness of this kind is available yet.                                                                         |

A profile is a named combination of harness, model and fidelity label.

| Profile                 | Harness      | Model                             | Fidelity label | Offered when                                              |
| ----------------------- | ------------ | --------------------------------- | -------------- | --------------------------------------------------------- |
| `generic`               | `playwright` | `AGENTRYPOINT_MODEL`              | Generic agent  | Always                                                    |
| `scripted`              | `scripted`   | None                              | Generic agent  | Always                                                    |
| `claude-approximation`  | `playwright` | `anthropic/claude-opus-5-5`       | Approximation  | `ANTHROPIC_API_KEY` is set                                |
| `chatgpt-approximation` | `playwright` | From `AGENTRYPOINT_CHATGPT_MODEL` | Approximation  | `OPENAI_API_KEY` and `AGENTRYPOINT_CHATGPT_MODEL` are set |
| `gemini-approximation`  | `playwright` | From `AGENTRYPOINT_GEMINI_MODEL`  | Approximation  | `GEMINI_API_KEY` and `AGENTRYPOINT_GEMINI_MODEL` are set  |

An agent with no `profile` is `generic`, or `scripted` if its harness is. A scripted agent is named
"Scripted agent" in a report, so that nobody takes its result for a model's.

An approximation runs only its own vendor's models. `chatgpt-approximation` with a Gemini model is
refused, and an approximation never falls back to the default model, because the result would then
carry the wrong name.

```yaml
agents:
  - harness: playwright
    profile: claude-approximation
  - harness: playwright
    profile: chatgpt-approximation
```

## Reading a result

Every pass rate is shown with four things beside it. This line shows the layout only; the figures
are made up:

```
4 of 5 passed: agent generic, model openai/<model name>, fidelity "Generic agent", origin local
```

- **The pass rate.** Agents do not behave the same way twice, so a single pass or fail is never
  reported. The rate is over the runs that finished with a verdict, passed or failed. A run the
  engine could not finish is shown beside the rate as not completed and is in neither number, and
  if no run finished with a verdict the result reads "No run completed".
- **The agent and the model.** A different model is a different result. Two models on the same
  profile are two agents, each with its own pass rate.
- **The fidelity label.** Whether this was the real product or something standing in for it.
- **The origin.** Where the run came from. A run from your own machine is `local`. A store may treat
  a visit from a data centre differently from one from a home connection, so the two are not the same
  test.

A run also records its effort: steps taken, seconds spent and tokens used.

## Settings

| Setting                                | What it does                                                                                             |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `AGENTRYPOINT_MODEL`                   | The default model, as `provider/model`.                                                                  |
| `AGENTRYPOINT_CHATGPT_MODEL`           | The OpenAI model the `chatgpt-approximation` profile uses.                                               |
| `AGENTRYPOINT_GEMINI_MODEL`            | The Gemini model the `gemini-approximation` profile uses.                                                |
| `AGENTRYPOINT_STEP_TIMEOUT_SECONDS`    | How long one step may take, from 5 to 600 seconds. The default is 30. A slow model may need longer.      |
| `AGENTRYPOINT_MODEL_ASK_AGAIN_SECONDS` | After how long a model that has not answered is asked again, from 1 to 60 seconds. The default is never. |

A step whose own limit runs out while the model is still answering is an engine fault: the run is
not completed and is not in the pass rate. If runs with a slow model end that way, raise the step
limit. A journey whose time limit passes while the model is
still answering, within the step limit, ends as a time-out with the cause "Step limit or timeout
reached", and is counted: the journey took longer than its `timeout_seconds`, and a slow model on
every step can do that. A step that runs past its limit while the page is loading ends the same way,
which is a result about the store.

A hosted model can take ten times as long over one call as over the next. With
`AGENTRYPOINT_MODEL_ASK_AGAIN_SECONDS` set, a question with no answer after that long is put again,
and once more after as long again. The first answer is used and the other calls are cancelled. Your
provider may still charge for a cancelled call, and its tokens are not in the run's count, so this is
off unless you set it. It does not change the step limit.

The model that answers `judge` checks is held to the same rule: if it is still answering after its
limit for one call, or gives no clear yes or no, the run is an engine fault, not a failed run. That
limit is the step limit, so raising `AGENTRYPOINT_STEP_TIMEOUT_SECONDS` gives it longer too. A run's
checks share an allowance after its time limit: the step limit for each `judge` check, and 20 seconds
for the checks on the page, with 15 minutes at most. The [journey format](journey-format.md#limits)
says how it is spent.
