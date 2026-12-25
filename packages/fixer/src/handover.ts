import type { FailureCause, Fix } from '@agentrypoint/spec';

type Platform = Fix['platform'];

/**
 * The second version of a fix: the same proposal, written to be handed over.
 *
 * A fix (`suggestFix`) says what to change. A handover says the rest of what the person who makes
 * the change needs, and what the store's owner needs in order to ask for it: what happened in plain
 * words, who usually makes the change, where it is made (a file, a setting or a screen, by name),
 * and what to look at afterwards.
 *
 * Like a fix, a handover comes from a fixed template. It is decided by the cause and the platform
 * alone: nothing in it is written by a model or taken from the tested page.
 */
export interface Handover {
  /** For the store's owner: what happened and what to ask for. No file names, no jargon. */
  owner: string;
  /** Who usually makes the change. */
  who: string;
  /** Where the change is made, most likely first. Empty when there is nothing to change on the store. */
  where: string[];
  /** What to look at after the change. Never a promise that the change works. */
  check: string;
  /** Where the file names in `where` were read, and when. Null when it names no vendor's files. */
  source: string | null;
}

/** The day the vendors' file names below were read from the vendors' own sources. */
export const HANDOVER_READ_ON = '2026-12-25';

const DAWN =
  "File names differ between themes. The ones given here are from Dawn, Shopify's reference theme, as read on 25 December 2026.";
const WOO =
  "File names are from WooCommerce's own templates, as read on 25 December 2026. They are for classic themes, which use PHP templates. A block theme uses HTML templates instead, and since WooCommerce 8.3 the Cart and Checkout blocks are the default for new stores, so the basket and checkout of such a store may not use these files.";
const WOO_OVERRIDE =
  'To change one of these files, copy it from the templates folder of the WooCommerce plugin into a folder named woocommerce in a child theme, keeping the same path, and edit the copy.';

const AGAIN = 'Run the same journey again, with the same agents and the same number of runs.';

const BOT_RULE =
  'The rule matches requests whose user agent contains AgentryPointBot/ and lets them through. That name is easy to copy, so where the service can verify an agent, prefer that. The published agent information is at https://agentrypoint.com/bot';

type Entry = Omit<Handover, 'where' | 'source'> & {
  where: Record<Platform, string[]>;
  source?: Partial<Record<Platform, string>>;
};

const HANDOVERS: Record<FailureCause, Entry> = {
  bot_protection: {
    owner:
      "A protection service in front of the store gave the test browser its own page, a challenge or a block, instead of the store's page, so the run stopped before it could shop. Keep the protection on. Ask for a rule that lets identified agents through.",
    who: 'Whoever manages the firewall, CDN or bot-protection service in front of the store. That is often the host, an agency or the developer who set it up, and it may not be the person who looks after the theme.',
    where: {
      shopify: [
        'Any CDN, firewall or bot-protection app that sits in front of the store: its custom rules or its allow list.',
        BOT_RULE,
      ],
      woocommerce: [
        'The firewall or CDN in front of the store: its custom rules or its allow list.',
        'A security plugin whose allow list takes only IP addresses cannot let an agent in by its name, so the rule belongs in the firewall or CDN.',
        BOT_RULE,
      ],
      generic: [
        'The custom rules, or the allow list, of the firewall, CDN or bot-protection service in front of the store.',
        BOT_RULE,
      ],
    },
    check: `${AGAIN} In the first screenshot of each run, look for the store's own page where the protection's page was.`,
  },
  consent_banner: {
    owner:
      'The cookie banner stayed in the way: the agent could not dismiss it, so it could not use the page behind it. Ask for a banner that can be accepted or declined with one clearly named button, and that does not cover the rest of the page.',
    who: 'Whoever set up the cookie banner: the person who manages the consent app or plugin, or the theme developer if the theme draws the banner itself.',
    where: {
      shopify: [
        "Shopify's own banner: in the Shopify admin, Settings, then Customer privacy, then Cookie banner.",
        "A consent app's own settings, if an app draws the banner.",
        "The theme's code, if the theme draws a banner of its own.",
      ],
      woocommerce: [
        'The settings of the cookie or consent plugin that draws the banner.',
        "The theme's template for the banner, if the theme draws it.",
      ],
      generic: ['The settings of the consent tool that draws the banner, or the template that renders it.'],
    },
    check: `${AGAIN} In the step trace, look at the first steps of each run: the banner, and what the agent did with it.`,
  },
  element_not_found: {
    owner:
      'The agent could not find a button or a field it needed. The usual reason is that it has no name an agent can read: an icon with no text, or a field with no label. Ask for a readable name on each button and field the journey uses.',
    who: 'The theme developer.',
    where: {
      shopify: [
        'Add to basket button: snippets/buy-buttons.liquid.',
        'Option pickers, such as size: snippets/product-variant-picker.liquid.',
        'Checkout button: sections/main-cart-footer.liquid on the basket page, and snippets/cart-drawer.liquid in the basket drawer.',
        'Basket link in the header: sections/header.liquid.',
      ],
      woocommerce: [
        'Add to basket button on a product page: single-product/add-to-cart/simple.php, and single-product/add-to-cart/variable.php for a product with options.',
        'Add to basket button in a list of products: loop/add-to-cart.php.',
        'Checkout button on the basket page: cart/proceed-to-checkout-button.php.',
        WOO_OVERRIDE,
      ],
      generic: [
        'The templates that render the product form, the basket and the header: wherever the button or field the run stopped at is drawn.',
      ],
    },
    source: { shopify: DAWN, woocommerce: WOO },
    check: `${AGAIN} In the step trace, look at the step where the run stopped before, and at what the agent could read there.`,
  },
  form_validation: {
    owner:
      'A form refused what the agent entered, and the page did not say in words what to correct, or said it where the agent could not read it. Ask for each error to be shown as text beside its field.',
    who: 'The theme developer, or whoever maintains the form the run stopped at.',
    where: {
      shopify: [
        "Forms the theme draws, such as the product form and the basket, are in the theme's code. The product form's error message is in snippets/buy-buttons.liquid.",
        "The checkout's pages are customised in Shopify's checkout and accounts editor, reached from Settings, then Checkout.",
      ],
      woocommerce: [
        'The checkout form: checkout/form-checkout.php.',
        'Error messages: notices/error.php.',
        WOO_OVERRIDE,
      ],
      generic: [
        'The template or component that renders the form the run stopped at, and its error messages.',
      ],
    },
    source: { shopify: DAWN, woocommerce: WOO },
    check: `${AGAIN} In the step trace, look at the step where the form was sent, and at the message the page showed.`,
  },
  login_wall: {
    owner:
      'The store asked the agent to sign in or to create an account before it could go on. An agent shopping for someone has no account there, so the run stopped. Ask for guest checkout to be switched on.',
    who: "Whoever has admin access to the store's settings.",
    where: {
      shopify: [
        'In the Shopify admin: Settings, then Checkout, the Customer contact method section. Turn off “Require customers to sign in to their account before checkout”.',
      ],
      woocommerce: [
        'In WooCommerce: Settings, then Accounts & Privacy, the Checkout row. Tick “Enable guest checkout (recommended)”. Before WooCommerce 9.2 the box is in the Guest checkout row and reads “Allow customers to place orders without an account”.',
        'The sign-in form shown at the checkout of a classic theme is checkout/form-login.php.',
      ],
      generic: [
        "The checkout's account settings: the option that lets a shopper reach payment without an account.",
      ],
    },
    source: { woocommerce: WOO },
    check: `${AGAIN} Look at where each run ended: a sign-in page, or the checkout.`,
  },
  limit_reached: {
    owner:
      'The agent ran out of steps or time before it finished. Either the path from the product to the checkout is long, or a page was slow, or the agent kept going round the same pages. Ask for the path to be shortened.',
    who: 'The theme developer, together with whoever decides which pop-ups, extra pages and required choices the store has.',
    where: {
      shopify: [
        'There is no single file. In the step trace, count the steps between the product page and the checkout, and find the page where the agent spent the most of them.',
        'Pop-ups, upsell pages and required choices between the product page and the checkout, in the theme and in the apps that add them.',
      ],
      woocommerce: [
        'There is no single file. In the step trace, count the steps between the product page and the checkout, and find the page where the agent spent the most of them.',
        'Pop-ups, upsell pages and optional fields between the product page and the checkout, in the theme and in the plugins that add them.',
      ],
      generic: [
        'There is no single file. In the step trace, count the steps between the product page and the checkout, and find the page where the agent spent the most of them.',
        'Pop-ups, extra pages and required choices between the product page and the checkout, wherever the store adds them.',
      ],
    },
    check: `${AGAIN} Compare the median number of steps as well as the pass rate.`,
  },
  agent_refused: {
    owner:
      'The agent declined the task. The store did nothing wrong, and no change to it would have changed this run. There is nothing to hand over.',
    who: 'Nobody. There is nothing to change on the store.',
    where: { shopify: [], woocommerce: [], generic: [] },
    check:
      'Run the journey again, or with another model. A refusal is counted on its own, never with the problems of the store.',
  },
  page_diverted_agent: {
    owner:
      'Text on a page told the agent what to do, and the agent followed it or tried to leave the store. The text was in content such as a review or a product description. Ask for that content to be moderated and the text removed.',
    who: 'Whoever moderates reviews and edits product descriptions.',
    where: {
      shopify: [
        'The moderation screen of the review app: remove the review, and hold new reviews for approval if the app offers that.',
        "The product's description, if the text is there.",
      ],
      woocommerce: [
        'The product reviews: remove the review, and hold new reviews for approval before they show.',
        "The product's description, if the text is there.",
      ],
      generic: [
        'Wherever content written by visitors is moderated: reviews, questions and comments.',
        'The template that shows that content, so that it is shown as plain text.',
      ],
    },
    check: `${AGAIN} In the step trace, look at the page the agent was on when it left its task.`,
  },
  unknown: {
    owner:
      'The run did not finish, and what was recorded does not point to one cause. Someone needs to watch the recording and read the step trace to see where the agent stopped.',
    who: "Whoever knows the store's pages best: usually the developer or the agency that built the theme.",
    where: {
      shopify: ["The run's video and its step trace: the last few steps before the run ended."],
      woocommerce: ["The run's video and its step trace: the last few steps before the run ended."],
      generic: ["The run's video and its step trace: the last few steps before the run ended."],
    },
    check: 'Once a change is made, run the same journey again and compare the pass rates.',
  },
};

/** The handover for a cause on a platform. The same input always gives the same words. */
export function handoverFor(cause: FailureCause, platform: Platform): Handover {
  const entry = HANDOVERS[cause];
  return {
    owner: entry.owner,
    who: entry.who,
    where: [...entry.where[platform]],
    check: entry.check,
    source: entry.source?.[platform] ?? null,
  };
}

/**
 * A fix and its handover as plain text, to paste into a ticket or an email. Headings are plain
 * lines, the list uses hyphens, and a snippet is set off by a blank line: nothing here is markup.
 */
export function handoverText(fix: Fix): string {
  const handover = handoverFor(fix.cause, fix.platform);
  const lines: string[] = ['What happened', handover.owner, '', 'Who makes the change', handover.who];
  if (handover.where.length > 0) {
    lines.push('', 'Where', ...handover.where.map((place) => `- ${place}`));
    if (handover.source) lines.push(handover.source);
  }
  lines.push('', 'The change', fix.title, fix.summary);
  if (fix.snippet) {
    lines.push('', `Example to adapt (${fix.snippet.language}):`, '', fix.snippet.code);
    if (fix.flags.length > 0) lines.push('', `Look at these before pasting: ${fix.flags.join(', ')}`);
  }
  lines.push('', 'Afterwards', handover.check, 'A fix is a starting point, not a guarantee.');
  return `${lines.join('\n')}\n`;
}
