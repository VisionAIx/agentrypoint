# AgentryPoint

Can an AI agent buy from your store? This plugin gives Claude a skill for finding out with
AgentryPoint, an open-source engine that sends an agent through a real browser to do a shopper's
task on an online store, such as "add a blue t-shirt in size M to the basket and reach the payment
page".

With the skill, Claude can:

- write a journey file that tests what you meant, without hints that would test the hint instead
  of the store;
- run the journey with the engine you have installed, and wait for it;
- read the result without overstating it: a pass rate for each agent, the step where a failed run
  stopped, one cause from a fixed list, and a suggested fix;
- count the AI agents in a web server's access log.

It works for Shopify, WooCommerce and other storefronts. Test only a store you own or have
permission to test: each run makes real requests to it.

## What this plugin is

One skill: a page of instructions for Claude. It has no MCP server, no hook and no script. It
installs nothing and fetches nothing.

The engine is a separate tool that you install yourself. The page that says how is
https://github.com/VisionAIx/agentrypoint/blob/main/docs/quickstart.md#install. When the engine is
not on your machine, the skill tells Claude to stop and give you that page. Until then Claude can
still write a journey file for later, and https://agentrypoint.com/instant-test/ tests a store from
its address with nothing installed.

## What runs, and what leaves your machine

- **The plugin itself** runs nothing and sends nothing.
- **The engine**, when Claude runs it for you, works on your machine. It opens Chromium, makes
  requests to the store named in the journey file, and writes its evidence (a report, a video and a
  trace of each run) to a folder named `.agentrypoint/` in the working folder.
- **A run on a real store uses a language model** that you choose, with your own key. The engine
  reads the key from your settings and sends what the agent sees of the store's pages to that
  model's provider. The skill tells Claude not to ask for a key and not to print one.
- **The engine refuses every action it recognises that would pay or place an order.** Recognising a
  payment step has limits, which are listed at
  https://github.com/VisionAIx/agentrypoint/blob/main/docs/security.md#limits-you-should-know-about.
- **Nothing is sent to AgentryPoint**, unless you choose its hosted service and set its token
  yourself.

## The MCP server

The engine also has a Model Context Protocol server, which gives Claude the same steps as tools.
It is not part of this plugin. The page that says how to connect it is
https://github.com/VisionAIx/agentrypoint/blob/main/docs/mcp.md.

## Licence

Apache-2.0. The source is at https://github.com/VisionAIx/agentrypoint.
