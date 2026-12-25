import {
  dropTrailing,
  FAILURE_CAUSES,
  type FailureCause,
  type Fix,
  type RunSignals,
} from '@agentrypoint/spec';

export { HANDOVER_READ_ON, type Handover, handoverFor, handoverText } from './handover.ts';

type Platform = Fix['platform'];
type Snippet = Fix['snippet'];
type Template = { title: string; summary: string; snippet: Snippet };

const BOT_URL = 'https://agentrypoint.com/bot';

const RULE_EXPRESSION = `(http.user_agent contains "AgentryPointBot/")
# Action: Skip (security features), or Allow, for this rule only.
# The name is easy to copy, so pair it with the published agent information: ${BOT_URL}`;

const OUT_OF_CONTROL =
  "This is outside the site's control: the agent declined the task, so no change to the store would have changed the result. It is reported separately from site problems.";

const LABELLED_BUTTON = `<button type="submit" name="add" aria-label="Add to basket">
  <span aria-hidden="true">+</span>
</button>`;

const FIELD_ERROR = `<label for="email">Email address</label>
<input id="email" name="email" type="email" required
       aria-invalid="true" aria-describedby="email-error">
<p id="email-error" role="alert">Enter an email address in the form name@example.com.</p>`;

const CONSENT_BANNER = `<div role="dialog" aria-modal="false" aria-label="Cookie preferences">
  <p>We use cookies to run the shop and to measure visits.</p>
  <button type="button" aria-label="Accept all cookies">Accept all</button>
  <button type="button" aria-label="Reject non-essential cookies">Reject non-essential</button>
</div>`;

const TEMPLATES: Record<FailureCause, Record<Platform, Template>> = {
  bot_protection: {
    shopify: {
      title: 'Allow identified agents through bot protection',
      summary:
        'Keep bot protection on. If a CDN, a firewall or a bot-protection app sits in front of the store, add a rule there that allows identified agents such as AgentryPointBot, and prefer verifying the agent over trusting its name alone where that layer offers it.',
      snippet: { language: 'text', code: RULE_EXPRESSION },
    },
    woocommerce: {
      title: 'Allow identified agents in your security plugin or firewall',
      summary:
        'Keep bot protection on, and add an allow rule for identified agents such as AgentryPointBot in the firewall or CDN in front of the store (a Cloudflare rule, for example), so that legitimate shoppers using an agent are not challenged. A security plugin whose allow list takes only IP addresses, as the one in Wordfence does, cannot let an agent in by its name.',
      snippet: { language: 'text', code: RULE_EXPRESSION },
    },
    generic: {
      title: 'Allow identified agents in your firewall rules',
      summary:
        'Keep bot protection on, and add a rule that lets identified agents through. Allow-list the agent by its published name, and prefer verification over the user-agent name alone where your provider offers it.',
      snippet: { language: 'text', code: RULE_EXPRESSION },
    },
  },
  consent_banner: {
    shopify: {
      title: 'Make the cookie banner easy to dismiss',
      summary:
        'In the Shopify admin open Settings, then Customer privacy, and check the banner can be accepted or declined with one visible button. If your theme or a consent app draws its own banner, make sure both buttons have text or an accessible name and can be reached with the keyboard.',
      snippet: { language: 'html', code: CONSENT_BANNER },
    },
    woocommerce: {
      title: 'Make the cookie banner easy to dismiss',
      summary:
        'In your cookie or consent plugin, make sure the banner does not cover the whole page, has an Accept and a Reject button with visible text, and can be dismissed by keyboard.',
      snippet: { language: 'html', code: CONSENT_BANNER },
    },
    generic: {
      title: 'Make the cookie banner dismissible by keyboard and label its buttons',
      summary:
        'The banner should not block the rest of the page, and both choices should be real buttons with a name that says what they do.',
      snippet: { language: 'html', code: CONSENT_BANNER },
    },
  },
  element_not_found: {
    shopify: {
      title: 'Add accessible names to buttons and form fields',
      summary:
        'In your theme code, give icon-only buttons and unlabelled fields an aria-label or a visible label. Start with the add-to-basket button, the size selector and the checkout button.',
      snippet: { language: 'liquid', code: LABELLED_BUTTON },
    },
    woocommerce: {
      title: 'Add accessible names to buttons and form fields',
      summary:
        'In your theme templates, give icon-only buttons and unlabelled fields an aria-label or a visible label. Start with the add-to-basket button, the variation selector and the checkout button.',
      snippet: { language: 'html', code: LABELLED_BUTTON },
    },
    generic: {
      title: 'Add accessible names to buttons and form fields',
      summary:
        'Every button and field the journey needs should have a name an agent can read: visible text, a label, or an aria-label.',
      snippet: { language: 'html', code: LABELLED_BUTTON },
    },
  },
  form_validation: {
    shopify: {
      title: 'Show form errors in text next to the field',
      summary:
        'Where your theme marks a field invalid only with a red border, add a short error message beside it and link it to the field so assistive tools can read it.',
      snippet: { language: 'liquid', code: FIELD_ERROR },
    },
    woocommerce: {
      title: 'Show form errors in text next to the field',
      summary:
        'Where checkout fields are marked invalid only by colour, add a short error message beside the field and link it to the field so assistive tools can read it.',
      snippet: { language: 'html', code: FIELD_ERROR },
    },
    generic: {
      title: 'Show form errors in text next to the field',
      summary:
        'An invalid field needs an error message in words, connected to the field, so a reader that cannot see the colour still knows what to correct.',
      snippet: { language: 'html', code: FIELD_ERROR },
    },
  },
  login_wall: {
    shopify: {
      title: 'Offer guest checkout',
      summary:
        'In the Shopify admin open Settings, then Checkout, and in the Customer contact method section turn off “Require customers to sign in to their account before checkout”, so shoppers can check out without signing in.',
      snippet: null,
    },
    woocommerce: {
      title: 'Offer guest checkout',
      summary:
        'In WooCommerce open Settings, then Accounts & Privacy, and in the Checkout row tick “Enable guest checkout (recommended)”. Before WooCommerce 9.2 the same box is in the Guest checkout row and reads “Allow customers to place orders without an account”.',
      snippet: null,
    },
    generic: {
      title: 'Offer guest checkout',
      summary:
        'Let shoppers reach the payment step without creating an account or signing in. Offer account creation after the order instead.',
      snippet: null,
    },
  },
  limit_reached: {
    shopify: {
      title: 'Shorten the path to checkout',
      summary:
        'Count the steps from the product page to payment. Remove extra pages, pop-ups and required choices that are not needed, and make the basket and checkout buttons easy to find.',
      snippet: null,
    },
    woocommerce: {
      title: 'Shorten the path to checkout',
      summary:
        'Count the steps from the product page to payment. Remove extra pages, pop-ups and optional fields, and consider a basket that goes straight to a one-page checkout.',
      snippet: null,
    },
    generic: {
      title: 'Shorten the path to checkout',
      summary:
        'Count the steps from the product page to payment and remove any that are not needed. A slow page that never finishes loading also counts against the time limit.',
      snippet: null,
    },
  },
  agent_refused: {
    shopify: { title: 'Nothing to change on the store', summary: OUT_OF_CONTROL, snippet: null },
    woocommerce: { title: 'Nothing to change on the store', summary: OUT_OF_CONTROL, snippet: null },
    generic: { title: 'Nothing to change on the store', summary: OUT_OF_CONTROL, snippet: null },
  },
  page_diverted_agent: {
    shopify: {
      title: 'Remove instruction-like text from reviews and descriptions',
      summary:
        'Text that tells an agent what to do was found in page content and the agent followed it or tried to leave the site. Moderate product reviews in your review app, and remove any text in product descriptions that addresses an assistant.',
      snippet: null,
    },
    woocommerce: {
      title: 'Remove instruction-like text from reviews and descriptions',
      summary:
        'Text that tells an agent what to do was found in page content and the agent followed it or tried to leave the site. Hold product reviews for approval before they show, remove the reviews that carry such text, and remove any such text from descriptions.',
      snippet: null,
    },
    generic: {
      title: 'Remove or neutralise instruction-like text in page content',
      summary:
        'Text that tells an agent what to do was found in content such as reviews, and the agent followed it or tried to leave the site. Moderate user-written content and show it as plain text.',
      snippet: null,
    },
  },
  unknown: {
    shopify: {
      title: 'Review the video and the step trace',
      summary: `${FAILURE_CAUSES.unknown.typical_fix}. The recorded signals did not point to one cause, so look at where the agent stopped.`,
      snippet: null,
    },
    woocommerce: {
      title: 'Review the video and the step trace',
      summary: `${FAILURE_CAUSES.unknown.typical_fix}. The recorded signals did not point to one cause, so look at where the agent stopped.`,
      snippet: null,
    },
    generic: {
      title: 'Review the video and the step trace',
      summary: `${FAILURE_CAUSES.unknown.typical_fix}. The recorded signals did not point to one cause, so look at where the agent stopped.`,
      snippet: null,
    },
  },
};

/** Every http(s) address and every script tag in the snippet, so a person reviews them before pasting. */
export function snippetFlags(code: string): string[] {
  const flags = new Set<string>();
  for (const match of code.matchAll(/https?:\/\/[^\s"'<>)\]]+/gi)) flags.add(dropTrailing(match[0], '.,;'));
  if (/<script/i.test(code)) flags.add('<script');
  return [...flags];
}

/** Draft a fix for a cause. A fix is a proposal for a person to apply; nothing is applied automatically. */
export function suggestFix(cause: FailureCause, signals: RunSignals): Fix {
  const platform = signals.platform;
  const template = TEMPLATES[cause][platform];
  return {
    cause,
    title: template.title,
    summary: template.summary,
    platform,
    snippet: template.snippet ? { ...template.snippet } : null,
    flags: template.snippet ? snippetFlags(template.snippet.code) : [],
  };
}
