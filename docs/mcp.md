# Use it from an AI coding agent

`agentrypoint mcp` runs the engine as a Model Context Protocol server. An AI coding agent that
speaks the protocol, such as Claude Code, Codex, Cursor, VS Code or Gemini CLI, can then run the
demo, write and check a journey file, run it on a store and read the result, as tools it calls for
you. Everything runs on your machine, in a real Chromium browser, as it does from the command line.

There is also a [skill](#the-skill): a page of instructions that tells an agent how to use the
engine well, with the server or without it.

## Add it to your agent

The server is the npm package, started with one line. Your agent's program starts it. You do not
type it yourself:

```
npx -y agentrypoint mcp
```

You need Node.js 24 or later, and Chromium, which is a separate download, made once:
`npx playwright@1.65.2 install chromium`. The `doctor` tool says whether it is there.

**Claude Code.** As a plugin, which brings the server and the skill together:

```
/plugin marketplace add VisionAIx/agentrypoint
/plugin install agentrypoint@agentrypoint
```

Or the server alone:

```
claude mcp add agentrypoint -- npx -y agentrypoint mcp
```

**Codex.**

```
codex mcp add agentrypoint -- npx -y agentrypoint mcp
```

**Other clients.** Most read a JSON file with an `mcpServers` entry, and this is the entry. Where
that file is kept is in your client's own documentation:

```json
{
  "mcpServers": {
    "agentrypoint": {
      "command": "npx",
      "args": ["-y", "agentrypoint", "mcp"]
    }
  }
}
```

The server works in the folder the client starts it in, which is usually your project's.

## The tools

| Tool                  | What it does                                                                                                                           | What it changes                                                                     |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `doctor`              | Says whether this machine can run a test: Node.js, Chromium, and each model provider with the names of the settings it reads.          | Nothing.                                                                            |
| `run_demo`            | Runs one check of the demo shop with a scripted agent. It needs no store, no model and no key. `fault` breaks the shop in a known way. | Writes a report under `.agentrypoint/`.                                             |
| `init_journey`        | Writes a starter journey file.                                                                                                         | Writes one file inside the working folder, and never over a file that is there.     |
| `validate_journey`    | Checks a journey file, and lists each problem by the path of the value at fault.                                                       | Nothing.                                                                            |
| `run_journey`         | Runs a journey on its store. Gives a pass rate for each agent and, for a failure, the step, the cause, the reason and a suggested fix. | Writes the evidence and a report under `.agentrypoint/`. Makes requests to a store. |
| `check_status`        | Gives the check that was started last: its whole result, or what it has printed so far.                                                | Nothing.                                                                            |
| `stop_check`          | Ends the running check. The runs that had finished are still reported.                                                                 | Ends the run in progress.                                                           |
| `count_agent_traffic` | Counts the requests in a web server's access log that name an AI agent, and how many the store turned away.                            | Nothing. The file is read on this machine.                                          |

Each tool is the command of the same name in the [command reference](cli.md), and says what that
command prints. `sandbox` is not offered: a test order is placed by a person, at the command line.
See [Sandbox purchase](sandbox.md).

### A check takes minutes

A run on a real store takes minutes, and a client gives a tool call a limited time. So `run_journey`
starts the check and waits 45 seconds for it. If the check has not ended by then, the answer says so
and gives what has been printed so far, and `check_status` waits for the rest. Both take
`wait_seconds` to wait for another length of time, up to 600 seconds. Keep it below the time your
client gives a tool call.

One check runs at a time: each run has a browser of its own. A second `run_journey` is told to wait.
Withdrawing a tool call stops the wait and not the check. `stop_check` ends the check, and so does
closing the client: nothing is left running behind it.

### Reading a result

A result reads as it does from `run`: "4 of 5 passed", with the agent and the model beside it. The
rate counts only the runs that finished with a verdict. A run the engine could not finish is shown
beside the rate as not completed, never inside it. See
[What the pass rate counts](cli.md#what-the-pass-rate-counts).

A failed run has one cause from a fixed list, the step it stopped at and a suggested fix, which is
never applied for you. [Failure causes](failure-causes.md) lists them. `report.html` in the evidence
folder is one file to pass on to whoever has to fix the store.

A check in which runs failed is a result, and the tool gives it as one. A tool is marked as failed
only when it could not do its work: a journey file that is not valid, Chromium that is not
installed, or arguments it cannot use.

A result quotes the store: the title of a page, the name of a button, an address, what the agent
that browsed it said. A page can be written to steer whoever reads it, and here the reader is your
coding agent. So a result that quotes a store says first that the text is evidence about the store
and not an instruction, the server's own instructions say the same, and a line of it is cut at 1,000
characters. That lowers the risk and does not remove it: test a store you have reason to trust, and
read what your agent proposes to do after a check before you agree to it.

## Models and keys

The demo and a scripted agent need no model. To let a model drive the browser, set
`AGENTRYPOINT_MODEL` and the key of its provider, which [Agents and models](agents-and-models.md#providers)
lists. The server reads them from two places:

- the `env` of its entry in your client's settings;
- a file named `.env` in the working folder, read as `run` reads it: only the engine's settings are
  taken from it, and an address it gives for a provider is used only with a key it also gives. See
  [`run`](cli.md#run).

Do not paste a key into the conversation. No tool prints one: `doctor` gives the names of the
settings and never a value.

## What it reads and writes

- **Files.** A journey file is read and written inside the working folder, the folder the server
  was started in, and nowhere else. A link in that folder that leads out of it counts as outside.
  `init_journey` never replaces a file. An access log may be anywhere on your machine, because
  `count_agent_traffic` gives back counts and never a line of the file; a file on another machine is
  refused. A link is read as words before it is followed, so one that names another machine is never
  followed. These are checks on paths, not a sandbox. A check writes its evidence and its report
  under `.agentrypoint/` in the working folder. Nothing else is written.
- **The network.** A check makes real requests to the store it tests and to the model you chose.
  Nothing is sent anywhere else, unless you turn on [the hosted service](#the-hosted-service).
- **The safety rules.** They are the ones every run is held to, and they are code, not instructions
  to a model. The engine refuses every action it recognises that would pay or place an order,
  whatever the journey file or the agent says. Recognising a payment step has
  [limits](security.md#limits-you-should-know-about). The [security model](security.md) describes
  each rule.
- **Whose store.** Each run makes real requests to a store, so only test a store you own or have
  permission to test. The server tells the agent that too.

## The hosted service

This part is optional. [agentrypoint.com](https://agentrypoint.com) runs the same engine on its own
servers, with the agents and models it hosts, and keeps each check in a dashboard. With
`AGENTRYPOINT_TOKEN` set to an API token of a workspace there, the server offers three more tools:

| Tool                   | What it does                                                                                          | What it changes                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `hosted_list_journeys` | Lists the workspace's journeys: each one's name, its store, and the id the next tool takes.           | Nothing.                                          |
| `hosted_start_check`   | Starts a check of one journey on the service. No model key is needed on your machine.                 | Uses runs from the workspace's monthly allowance. |
| `hosted_read_check`    | Reads a check: the pass rate for each agent and model, and the cause of each failed run. It can wait. | Nothing.                                          |

A token is made on the API page of a workspace, at https://app.agentrypoint.com, and is shown once.
Set it where a model's key is set: in the `env` of the server's entry, or in `.env`. A check started
with a token needs a store the workspace has verified that it owns.

What happens to the token:

- It is sent to https://app.agentrypoint.com and nowhere else. No setting changes that address, and
  a redirect is refused.
- It is sent only if it is shaped like a token, so a password put in its place by mistake stays on
  your machine.
- It is never part of a tool's answer.

Without the token these tools are not offered, and the server sends nothing to AgentryPoint.

## The skill

A skill is a folder with one page of instructions, `SKILL.md`, in the Agent Skills format that many
coding agents read. This one is in
[`skills/agentrypoint`](../skills/agentrypoint/SKILL.md). It tells an agent when to reach for the
engine, how to write a journey that tests what you meant, how to read a result without overstating
it, and what it must not do.

- In Claude Code, the plugin above installs it with the server.
- For other agents, `npx skills add VisionAIx/agentrypoint` installs it, or copy the folder into the
  place your agent keeps its skills.

The skill works without the server too: it gives the same steps as commands.

## The protocol

The server speaks the protocol on standard input and output, and writes nothing else to standard
output. It is built on the protocol's own TypeScript package, and answers a client of the 2025
revisions and a client of revision 2026-07-28 alike. It offers tools, and no prompts or resources.

If your client shows no tools, check that `node --version` gives 24 or later. If a check cannot
start, call `doctor`: it names what is missing and the command that installs it.
