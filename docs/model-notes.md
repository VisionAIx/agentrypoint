# Model notes

Which open model on Cloudflare Workers AI drives the generic agent best, measured on the engine's own
demo store. This page records what the runs showed and nothing more.

**Documented default:** `workers-ai/@cf/openai/gpt-oss-120b`

The engine has no default model of its own apart from Claude's: to use this one, set
`AGENTRYPOINT_MODEL` to it.

## The comparison of 8 December 2026

- **What was run.** The demo store with no fault: add a blue t-shirt in size M to the basket and reach
  the payment page, stopping before payment. The generic agent, one run at a time: five runs each for
  gpt-oss-120b and Mistral Small 3.1, one for Qwen 3.8 27B, and one for GLM 5.3, which was not
  completed.
- **Engine.** Commit `34e686b`, Node.js 24.21.0, Chromium 159. The default tuning: a step may take 30
  seconds, and the journey allows the agent 20 steps.
- **Command.** From the root of the repository, once per run:

  ```
  AGENTRYPOINT_STEP_TIMEOUT_SECONDS=30 node --env-file=<your .env> packages/cli/src/bin.ts run --demo --fault none --model <reference> --runs 1 --out <folder>
  ```

## Results

The pass rate is the engine's: passes over the runs that finished with a verdict. A run that was not
completed is in neither number.

| Model             | Reference                                                 | Passed | Failed | Not completed | Pass rate                   | Median steps | Median seconds | Tokens  | Neurons per completed run |
| ----------------- | --------------------------------------------------------- | ------ | ------ | ------------- | --------------------------- | ------------ | -------------- | ------- | ------------------------- |
| gpt-oss-120b      | `workers-ai/@cf/openai/gpt-oss-120b`                      | 5      | 0      | 0             | 5 of 5                      | 10           | 21.0           | 57,298  | 406                       |
| Mistral Small 3.1 | `workers-ai/@cf/mistralai/mistral-small-3.1-24b-instruct` | 2      | 3      | 0             | 2 of 5                      | 20           | 19.7           | 134,995 | 869                       |
| Qwen 3.8 27B      | `workers-ai/@cf/qwen/qwen3.8-27b`                         | 1      | 0      | 0             | 1 of 1 (four runs not made) | 10           | 28.9           | 17,277  | 976                       |
| GLM 5.3           | `workers-ai/@cf/zai-org/glm-5.3`                          | 0      | 0      | 1             | –                           | –            | –              | 0       | –                         |

- **GLM 5.3:** not available on the Workers Free plan (HTTP 403, Cloudflare code 5035), so its one run
  was refused and it has no pass rate here. It was run two days later (below).
- **Qwen 3.8 27B:** only its first run was made.
  - gpt-oss-120b had passed 5 of 5, so Qwen could at most have tied it, and a tie goes to the cheaper
    model.
  - Qwen's run cost 976 neurons, against 406 a run for gpt-oss-120b.
- **Mistral Small 3.1:** runs 2, 3 and 5 failed.
  - Their cause was `limit_reached` (Step limit or timeout reached): "The agent used all of its steps
    before it reached the end of the journey."
  - In each, the agent reached the checkout page, then went round filling in its fields and pressing its
    button until its 20 steps ran out.

Neurons are what Workers AI counts and charges. They are worked out here from each step's input and
output tokens at the rates below.

## Prices

From Cloudflare's Workers AI pricing page, read on 8 December 2026:

| Model             | Per million input tokens | Per million output tokens | Neurons per million input | Neurons per million output |
| ----------------- | ------------------------ | ------------------------- | ------------------------- | -------------------------- |
| gpt-oss-120b      | $0.350                   | $0.750                    | 31,818                    | 68,182                     |
| Mistral Small 3.1 | $0.351                   | $0.555                    | 31,876                    | 50,488                     |
| Qwen 3.8 27B      | $0.450                   | $3.200                    | 40,909                    | 290,909                    |
| GLM 5.3           | $1.400                   | $4.400                    | 127,273                   | 400,000                    |

- The Workers Free plan gives 10,000 neurons a day; past that, calls fail until 00:00 UTC.
- The Workers Paid plan charges $0.011 per 1,000 neurons beyond that allowance.
- Cloudflare marks GLM 5.3 as needing a paid plan.

## The choice

- The best model is the one with the most passes, and on a tie the cheaper, counted in neurons per
  completed run.
- gpt-oss-120b passed 5 of 5, more than any other model tested. It was also the cheapest per completed
  run.
- So it is the documented default.

## The re-check of 10 December 2026

The documented default was run again on a newer engine, and GLM 5.3 had its first completed run, on the
Workers Paid plan.

- **What was run.** The same journey, command and tuning as on 8 December: five runs of gpt-oss-120b in
  one command (`--runs 5`), then one run of GLM 5.3.
- **Engine.** Commit `7da3857`, Node.js 24.21.0, Chromium 159.

| Model on 10 December | Reference                            | Passed | Failed | Not completed | Pass rate                   | Median steps | Median seconds | Tokens | Neurons per completed run |
| -------------------- | ------------------------------------ | ------ | ------ | ------------- | --------------------------- | ------------ | -------------- | ------ | ------------------------- |
| gpt-oss-120b, again  | `workers-ai/@cf/openai/gpt-oss-120b` | 5      | 0      | 0             | 5 of 5                      | 10           | 25.2           | 57,223 | 405                       |
| GLM 5.3, first run   | `workers-ai/@cf/zai-org/glm-5.3`     | 1      | 0      | 0             | 1 of 1 (four runs not made) | 10           | 13.5           | 14,315 | 2,070                     |

- **gpt-oss-120b** passed 5 of 5 again.
- **GLM 5.3** passed its one run in about half the time gpt-oss-120b took, at about five times the
  neurons.
  - Its other four runs were not made: gpt-oss-120b had passed 5 of 5, so GLM 5.3 could at most tie
    it, and a tie goes to the cheaper model.
  - The choice counts passes and then cost, not time. If time matters more to you than cost, GLM 5.3 is
    worth trying.
- **The choice stands:** gpt-oss-120b.

Runs on the demo store say nothing about how any model does on other stores.
