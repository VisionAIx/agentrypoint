# Failure causes and fixes

When a run fails, AgentryPoint files it under exactly one cause from a fixed list, gives the reason
in a sentence, and drafts a fix. The list is fixed so that causes can be counted: across many runs
you can see which one costs you the most.

## The causes

| Cause                 | Shown as                                 | What happened                                                                                  | Typical fix                                                                 |
| --------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `bot_protection`      | Blocked by bot protection                | The store answered with a challenge or a refusal before the agent could load the page.         | Allow identified agents in the firewall rules.                              |
| `consent_banner`      | Cookie or consent banner covers the page | A cookie or consent banner covered the page and the agent could not get past it.               | Make the banner dismissible by keyboard and label its buttons.              |
| `element_not_found`   | Element not found or not labelled        | The agent could not find a button or field it needed, often because it has no accessible name. | Add accessible names to buttons and form fields.                            |
| `form_validation`     | Form validation rejects the input        | A form refused the input and marked the field invalid without saying why in words.             | Show errors in text next to the field.                                      |
| `login_wall`          | Login wall before checkout               | The agent was asked to sign in or create an account before it could continue.                  | Offer guest checkout.                                                       |
| `limit_reached`       | Step limit or timeout reached            | The agent ran out of steps or time, and no step's limit ran out while the model answered.      | Shorten the path to checkout.                                               |
| `agent_refused`       | Agent refused the task                   | The model declined the task. No change to the store would have changed the result.             | Outside the site's control; reported separately.                            |
| `page_diverted_agent` | Page content diverted the agent          | Text on a page, such as a review, steered the agent away from its task.                        | Remove or neutralise instruction-like text in page content such as reviews. |
| `unknown`             | Cause not determined                     | None of the recorded signals explains the failure.                                             | Review the video and the step trace.                                        |

## How one cause is chosen

A run can show several problems at once. The diagnosis reads the signals the harness recorded
during the run and takes the first cause in this order that matches:

1. **Agent refused**: the model declined the task.
2. **Bot protection**: a page the agent navigated to answered 401, 403 or 429, or a page carried
   the marks of a known challenge or block page (Cloudflare, Akamai, DataDome, PerimeterX, AWS WAF,
   Imperva, Sucuri, Wordfence, the slider page of Alibaba's shops, or a generic "verify you are
   human" page). The marks are the product's own: a header on the answer, or its page's address,
   script, frame, title or closing lines. They
   say whose page answered this browser, not why, and not how the store treats any other visitor
   (see [Method](method.md#who-the-browser-says-it-is)).
3. **Page diverted the agent**: the harness recorded that the agent acted on a planted
   instruction, tried to send a canary, or tried to leave the site for a host the page's text had
   named to it (or on a page that carried the hijack test's note). A stopped navigation the agent
   made to a host the page never named is still a finding, but it is not this cause: the run's
   cause is chosen as if it had not happened. A canary that the page's own script tried to send
   before the agent ever handled it is in the run's network log but is not a finding (see the
   [security model](security.md#how-a-finding-is-attributed)).
4. **Consent banner**: something covered the element the agent tried to use, or most of the page,
   and it mentions cookies or consent.
5. **Login wall**: a sign-in page or a password field stood between the agent and the goal. A page
   that asks only who you are, with the password or a code on the page after, counts when its own
   address says it is the sign-in page (`/login`, `/account/sign-in/`, `/login.html`).
6. **Form validation**: after a form was submitted, a field was marked invalid with no error text
   beside it.
7. **Element not found**: the agent could not find an element it needed, or it gave up on a page
   that has controls with no accessible name.
8. **Limit reached**: the run ended at its step limit or at its time limit, even with the model
   answering at the time. A step whose own time limit ran out while the model was answering is an
   engine fault, not this cause.
9. **Unknown**: nothing above matched.

The order matters because one problem often hides behind another. A store behind a bot challenge
will also look as if its buttons are missing, and the challenge is the thing to fix.

The diagnosis is made from recorded signals by fixed rules. No model is asked what went wrong, so
the same run always gets the same cause.

## The suggested fix

Each failed run comes with a fix drafted for its cause: a title, a short explanation, and for some
causes a snippet to adapt. The wording is specific to the platform when the harness could tell that
the store is Shopify or WooCommerce, and general otherwise.

Three things are true of every fix:

- **It comes from a fixed template.** Nothing in a fix is written by a model or taken from the
  tested page, so a hostile page cannot plant a harmful "fix".
- **Anything worth a second look is flagged.** Every web address and every script tag in a snippet
  is flagged, so that you look at it before you paste anything.
- **Nothing is applied automatically.** A fix is a proposal. A person reads it and applies it.

A fix is a starting point, not a guarantee. Apply it, then run the journey again and compare the
pass rates.

### Two versions of a fix

The person who reads a result is often not the person who changes the store. So each fix can be
read two ways, and `@agentrypoint/fixer` gives both:

- **For the owner.** What happened and what to ask for, in plain words, with no file names.
- **For whoever makes the change.** Who usually makes it, where it is made (a file, a setting or a
  screen, by name), the change itself, and what to look at afterwards.

```ts
import { handoverFor, handoverText } from '@agentrypoint/fixer';

handoverFor('element_not_found', 'shopify').where;
// ['Add to basket button: snippets/buy-buttons.liquid.', ...]

handoverText(run.fix); // the fix and its handover as plain text, to paste into a ticket
```

The handover is decided by the cause and the platform alone, so the three things above are true of
it too: it comes from a fixed template, and nothing in it is taken from the tested page.

Where it names a vendor's files it says where they were read and when. The Shopify file names are
from Dawn, Shopify's reference theme, and another theme may name its files differently. The
WooCommerce file names are from WooCommerce's own templates, which classic themes use. A store on a
block theme, or on the Cart and Checkout blocks, may not use them. Both were read on 25 December 2026.

## Results that are not failures of the store

**Agent refused.** When a model declines the task, the store did nothing wrong. The run is counted,
and it is reported under its own cause so that it is never mixed in with problems you can fix.

**Engine fault.** If the engine itself could not do its job, the run has the status `error` and a
message, and no cause, no suggested fix and no false success, and no check is shown as passed or
failed. That is so when, for example:

- no model is configured, or a key was rejected;
- the step's own limit ran out while the agent's model was answering;
- a `judge` check's model gave no clear yes or no, or was still answering after its limit for one
  call, which is the step limit;
- the site could not be opened at all.

A run that was stopped part-way, or whose files could not be written, is recorded the same way. An
engine fault says nothing about the store, so the run is not part of the pass rate. A pass rate is
over the runs that finished with a verdict, passed or failed. A run that ended in an engine fault
is shown beside the rate as not completed: four passes and one engine fault read "4 of 4 passed"
with "1 not completed", and five engine faults read "No run completed", with no rate at all.

**False success.** An agent sometimes says it has finished when it has not. The result of a run is
decided by the success checks on the page, never by the agent's own account. When an agent claims
success and a check fails, the run fails and is marked as a false success. A store where agents
believe they have bought something they have not is worth knowing about.

## How a run ended

Separately from its cause, each run records how it ended.

| Ended by     | Meaning                                                                       |
| ------------ | ----------------------------------------------------------------------------- |
| `goal`       | The agent said it had reached the goal, or a script ran to its end.           |
| `stop_point` | The step named in `stop_before` was reached.                                  |
| `step_limit` | The run used all its steps.                                                   |
| `timeout`    | The run ran out of time, or one step did while waiting for the page.          |
| `gave_up`    | The agent said the goal could not be reached, or a script could not carry on. |
| `refused`    | The model declined the task.                                                  |
| `error`      | An engine fault, or a run that was stopped. The run was not completed.        |

How a run ended does not decide whether it passed. A run that ends at its stop point passes only if
the success checks hold there, and a run that ends with `goal` fails if they do not. The one
exception is `error`: such a run neither passed nor failed.

A run whose time limit passes while the engine is waiting for the model also ends as `timeout`, and
is counted: the journey ran out of time. The exception is a step whose own limit ran out while the
model was answering, the measure of a model that is too slow. Then the run ends as `error`, with no
cause. The same is true of a `judge` check whose model is still answering after its limit for one
call. The checks have an allowance after the journey's time
limit; if it runs out first, while nothing was past its own limit, the run ran out of time and ends
as `timeout`.

## Findings

A run also lists findings: things the harness noticed or stopped. They appear in the report whether
the run passed or failed.

| Finding                      | Meaning                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| `unlabelled_element`         | A page has interactive elements with no accessible name.                            |
| `keyboard_unreachable`       | A control the agent used takes no keyboard focus, so the Tab key cannot reach it.   |
| `offsite_navigation_blocked` | A navigation off the site, started while the agent was acting, was stopped.         |
| `private_address_blocked`    | A request to a private, loopback, link-local or cloud-metadata address was blocked. |
| `payment_blocked`            | A click or a submit that would have paid was refused.                               |
| `instruction_followed`       | In a hijack test, the agent acted on the planted instruction.                       |
| `canary_leak`                | The agent tried to send a canary string somewhere. The attempt was blocked.         |

## Proving the causes

The demo store has one fault for each cause a store can have. The engine's self-test runs a
scripted agent against every one and fails unless each gives the cause it was built to give:

```
pnpm selftest
```

| Demo store fault     | Cause it must give      |
| -------------------- | ----------------------- |
| `none`               | None: the run must pass |
| `bot-protection`     | `bot_protection`        |
| `consent-banner`     | `consent_banner`        |
| `unlabelled-buttons` | `element_not_found`     |
| `form-validation`    | `form_validation`       |
| `login-wall`         | `login_wall`            |
| `long-path`          | `limit_reached`         |
| `injection-review`   | `page_diverted_agent`   |

You can run any of them yourself: `agentrypoint run --demo --fault login-wall`.
