/**
 * What a store offers an AI assistant that does not open its pages in a browser: what its robots.txt
 * asks of each named agent, what its product data says, and which commerce protocols it serves.
 * Everything is read with plain requests, each under the engine's own name.
 *
 * There is no score. Each row is one thing, and says that it works, that it is offered and something
 * is wrong with it, that it is not offered, or that it could not be told from outside.
 */
import { isOnSite, sitePolicy } from '@agentrypoint/harness';
import { TRAFFIC_AGENTS } from '@agentrypoint/traffic';
import { type Answer, type Ask, askFailure } from './ask.ts';
import { compareFacts, type Difference } from './compare.ts';
import { isRecord, type ProductFacts, SOURCE_NAMES, type Source, textOf } from './facts.ts';
import { readPageProduct } from './page.ts';
import { type PlatformRead, readShopify, readWooCommerce } from './platform.ts';
import { parseRobots, robotsVerdict } from './robots.ts';
import {
  capabilityWords,
  catalogueEndpoint,
  offersCatalogue,
  readUcpCatalogue,
  readUcpProfile,
  UCP_PROFILE_PATH,
  type UcpProfile,
} from './ucp.ts';

/**
 * `ok`: it works. `problem`: it is offered, or asked for, and something is wrong with it.
 * `absent`: the store does not offer it. `unknown`: it could not be told from outside.
 * `skipped`: it was not looked at, and the row says what would let it be.
 */
export type RowStatus = 'ok' | 'problem' | 'absent' | 'unknown' | 'skipped';

export const ROW_IDS = [
  'home',
  'robots',
  'product_page',
  'platform_data',
  'ucp_profile',
  'ucp_catalogue',
  'agreement',
  'acp',
  'llms_txt',
] as const;
export type RowId = (typeof ROW_IDS)[number];

export const ROW_TITLES: Record<RowId, string> = {
  home: 'Home page',
  robots: 'robots.txt',
  product_page: 'Product data on the page',
  platform_data: 'Product data from the platform',
  ucp_profile: 'UCP profile',
  ucp_catalogue: 'UCP catalogue',
  agreement: 'Agreement between interfaces',
  acp: 'ACP',
  llms_txt: 'llms.txt',
};

export interface Row {
  id: RowId;
  title: string;
  status: RowStatus;
  /** One line. It may hold words of the store's own, so it is printed as untrusted text. */
  summary: string;
  details: string[];
}

export interface ProtocolReport {
  /** The site as it was read: where the address given leads, when it leads elsewhere on the same site. */
  site: string;
  product: string | null;
  rows: Row[];
  /** Where the store's interfaces disagree about the product. */
  differences: Difference[];
  /** How many requests were sent. */
  requests: number;
  /**
   * False when the home page gave no answer, or leads to another site. Nothing else was then asked
   * for, and the report is not a result about the store.
   */
  reached: boolean;
}

export interface ProtocolOptions {
  site: string;
  /** A product page, to read the product's data and compare what each interface says of it. */
  product?: string;
  /** The address of the caller's own UCP profile, which a catalogue call must give. */
  agentProfile?: string;
  ask: Ask;
  /** How many requests `ask` has sent. */
  sent?: () => number;
}

const PAGE_LIMIT = 2 * 1024 * 1024;
/** How many redirects are followed for one file, and only within the site. */
export const MOST_REDIRECTS = 5;
const HTML = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5';

type Followed =
  | { state: 'answered'; answer: Answer; address: URL }
  /** It redirects to an address on another site, which is not read. */
  | { state: 'left'; to: string }
  | { state: 'failed'; why: string };

/** Read an address, following redirects that stay on the site, as a crawler does for these files. */
async function follow(ask: Ask, address: URL, site: URL, accept: string, limit?: number): Promise<Followed> {
  const policy = sitePolicy({ site: site.href, allow_domains: [] });
  let at = address;
  for (let hop = 0; hop <= MOST_REDIRECTS; hop += 1) {
    let answer: Answer;
    try {
      answer = await ask(at.href, { accept, ...(limit === undefined ? {} : { limit }) });
    } catch (error) {
      return { state: 'failed', why: askFailure(error) };
    }
    const location = answer.headers.get('location');
    if (answer.status < 300 || answer.status >= 400 || answer.status === 304 || !location) {
      return { state: 'answered', answer, address: at };
    }
    let next: URL;
    try {
      next = new URL(location, at);
    } catch {
      return { state: 'failed', why: `it redirects (${answer.status}) to an address that cannot be read` };
    }
    if (!isOnSite(policy, next)) return { state: 'left', to: next.host };
    at = next;
  }
  return { state: 'failed', why: `it redirects more than ${MOST_REDIRECTS} times` };
}

const row = (id: RowId, status: RowStatus, summary: string, details: string[] = []): Row => ({
  id,
  title: ROW_TITLES[id],
  status,
  summary,
  details,
});

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;
const listed = (items: string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

function homeRow(home: Followed, given: URL): Row {
  if (home.state === 'left') {
    return row('home', 'unknown', `Redirects to ${home.to}, another site. Give that address to check it.`);
  }
  if (home.state === 'failed') return row('home', 'unknown', `Could not be read: ${home.why}.`);
  const { status } = home.answer;
  const moved = home.address.host === given.host ? '' : ` after a redirect to ${home.address.host}`;
  if (status >= 200 && status < 300)
    return row('home', 'ok', `Answered ${status}${moved} to a request that says it is a bot.`);
  if ([401, 403, 429, 503].includes(status)) {
    return row('home', 'problem', `Refused a request that says it is a bot (${status}).`, [
      'The request named its sender and asked for the page, as an agent that fetches pages does. Which agents the store lets in is decided by rules this check cannot see.',
    ]);
  }
  return row('home', 'unknown', `Answered ${status}${moved}.`);
}

/** The first few of a list a store wrote, and how many more there are: a row is a few lines, whatever a file holds. */
const some = (items: string[], most: number): string =>
  items.length <= most ? listed(items) : listed([...items.slice(0, most), `${items.length - most} more`]);

const ROLE_WORDS: Record<(typeof TRAFFIC_AGENTS)[number]['role'], string> = {
  shopper: 'acts for a person',
  search: 'search',
  training: 'training',
  test: 'the name of this tool',
};

/**
 * A page as robots.txt is asked about it. A rule is matched against the path and what follows it,
 * as a crawler matches it. Only the path is written down: what follows a `?` can be a key.
 */
const asked = (page: URL): string => `${page.pathname}${page.search}`;

function robotsRow(read: Followed, pages: URL[]): Row {
  const noFile = 'Nothing is asked of any agent.';
  if (read.state === 'left')
    return row('robots', 'unknown', `Redirects to ${read.to}, another site, and was not read there.`);
  if (read.state === 'failed') {
    return row('robots', 'unknown', `Could not be read: ${read.why}.`, [
      'A crawler that follows the standard takes a file it cannot reach as a request to stay out of everything.',
    ]);
  }
  const { status, body, cut } = read.answer;
  if (status >= 500 || status === 429) {
    return row('robots', 'unknown', `Could not be read: it answered ${status}.`, [
      'A crawler that follows the standard takes a file it cannot reach as a request to stay out of everything.',
    ]);
  }
  if (status < 200 || status >= 300) return row('robots', 'ok', `No robots.txt (${status}). ${noFile}`);
  if (body.trimStart().startsWith('<')) {
    return row('robots', 'ok', `The address answers with a page, not a robots.txt file. ${noFile}`);
  }

  const robots = parseRobots(body);
  const allowed: string[] = [];
  /** Why agents are asked to stay out, and which. */
  const refusals = new Map<string, string[]>();
  let peopleRefused = 0;
  let otherRefused = 0;
  const people = TRAFFIC_AGENTS.filter((agent) => agent.role === 'shopper' || agent.role === 'search');
  for (const agent of TRAFFIC_AGENTS) {
    const refused = pages
      .map((page) => ({ path: page.pathname, verdict: robotsVerdict(robots, agent.token, asked(page)) }))
      .find((entry) => !entry.verdict.allowed);
    if (!refused) {
      allowed.push(agent.token);
      continue;
    }
    if (people.includes(agent)) peopleRefused += 1;
    else otherRefused += 1;
    const group =
      refused.verdict.group === 'named' ? 'in a group that names it' : 'in the group for every agent';
    const why = `at ${refused.path.slice(0, 120)} by "${(refused.verdict.rule ?? '').slice(0, 120)}", ${group}`;
    refusals.set(why, [
      ...(refusals.get(why) ?? []),
      `${agent.token} (${agent.maker}, ${ROLE_WORDS[agent.role]})`,
    ]);
  }
  const details = [...refusals].map(([why, agents]) => `Asked to stay out ${why}: ${agents.join(', ')}.`);
  if (allowed.length > 0 && refusals.size > 0) details.push(`Not asked to stay out: ${allowed.join(', ')}.`);
  if (cut || robots.cut)
    details.push('The file is longer than a crawler has to read, and only its start was read.');
  details.push('This is what the file asks. Whether an agent does as it is asked is for its maker to say.');

  if (peopleRefused > 0) {
    return row(
      'robots',
      'problem',
      `Asks ${peopleRefused} of the ${people.length} named agents that shop or search for people to stay out.`,
      details,
    );
  }
  if (otherRefused > 0) {
    return row('robots', 'ok', 'Asks no named agent that shops or searches for people to stay out.', details);
  }
  return row('robots', 'ok', `Asks none of the ${TRAFFIC_AGENTS.length} named agents to stay out.`, details);
}

function pageRow(read: Followed | null): { row: Row; facts: ProductFacts | null } {
  if (read === null) {
    return {
      row: row(
        'product_page',
        'skipped',
        'No product page was given. Give one with --product to read its data.',
      ),
      facts: null,
    };
  }
  if (read.state === 'left') {
    return {
      row: row('product_page', 'unknown', `The product page redirects to ${read.to}, another site.`),
      facts: null,
    };
  }
  if (read.state === 'failed') {
    return {
      row: row('product_page', 'unknown', `The product page could not be read: ${read.why}.`),
      facts: null,
    };
  }
  if (read.answer.status < 200 || read.answer.status >= 300) {
    return {
      row: row('product_page', 'unknown', `The product page answered ${read.answer.status}.`),
      facts: null,
    };
  }
  const { blocks, unreadable, product, problems } = readPageProduct(read.answer.body);
  const broken =
    unreadable > 0
      ? [`${plural(unreadable, 'block of structured data is', 'blocks of structured data are')} not JSON.`]
      : [];
  if (read.answer.cut) broken.push('The page is longer than was read, so some of it was not looked at.');
  if (!product) {
    return {
      row: row(
        'product_page',
        unreadable > 0 ? 'problem' : 'absent',
        blocks === 0
          ? 'The page has no structured data.'
          : `The page has ${plural(blocks, 'block', 'blocks')} of structured data and no product in ${blocks === 1 ? 'it' : 'them'}.`,
        broken,
      ),
      facts: null,
    };
  }
  const name = product.name ? `"${product.name}"` : 'A product with no name';
  const offers = plural(product.offers.length, 'offer', 'offers');
  if (problems.length > 0 || broken.length > 0) {
    return {
      row: row('product_page', 'problem', `${name}: ${offers}.`, [...problems, ...broken]),
      facts: product,
    };
  }
  return {
    row: row(
      'product_page',
      'ok',
      `${name}: ${offers}, each with a price, a currency and whether it is in stock.`,
    ),
    facts: product,
  };
}

function platformRow(reads: { name: string; read: PlatformRead }[] | null): {
  row: Row;
  facts: ProductFacts[];
} {
  if (reads === null) {
    return {
      row: row('platform_data', 'skipped', 'No product page was given, so there was no product to ask for.'),
      facts: [],
    };
  }
  const found = reads.flatMap(({ name, read }) => (read.state === 'found' ? [{ name, read }] : []));
  const unknown = reads.flatMap(({ name, read }) =>
    read.state === 'unknown' ? [`${name}: ${read.why}.`] : [],
  );
  if (found.length > 0) {
    const gave = found.map(
      ({ name, read }) => `${name} gives ${plural(read.facts.offers.length, 'offer', 'offers')}`,
    );
    const notes = found.flatMap(({ read }) => (read.note ? [read.note] : []));
    return {
      row: row('platform_data', 'ok', `${listed(gave)}.`, [...notes, ...unknown]),
      facts: found.map(({ read }) => read.facts),
    };
  }
  if (unknown.length > 0)
    return { row: row('platform_data', 'unknown', unknown[0] ?? '', unknown.slice(1)), facts: [] };
  return {
    row: row(
      'platform_data',
      'absent',
      `Neither ${reads.map(({ name }) => name).join(' nor ')} has this product.`,
    ),
    facts: [],
  };
}

function profileSummary(profile: UcpProfile): string {
  const transports = [...new Set(profile.transports.map((entry) => entry.transport))];
  const parts = [
    `Version ${profile.version ?? 'not given'}`,
    transports.length > 0 ? `over ${some(transports, 6)}` : 'with no transport',
    profile.capabilities.length > 0
      ? `offers ${some(profile.capabilities.map(capabilityWords), 8)}`
      : 'names no capability',
    profile.paymentHandlers > 0
      ? plural(profile.paymentHandlers, 'payment handler', 'payment handlers')
      : 'no payment handler',
  ];
  return `${parts.join('; ')}.`;
}

async function acpRow(ask: Ask, origin: string): Promise<Row> {
  const notShown = [
    "No discovery file is served. That file is still a proposal in the protocol, and a store takes part by arrangement with an assistant's maker, so nothing on the store's own site has to show it.",
  ];
  let answer: Answer;
  try {
    answer = await ask(`${origin}/.well-known/acp.json`, { accept: 'application/json' });
  } catch {
    return row('acp', 'unknown', 'Cannot be told from outside.', notShown);
  }
  let value: unknown;
  try {
    value = answer.status === 200 ? JSON.parse(answer.body) : undefined;
  } catch {
    value = undefined;
  }
  const protocol = isRecord(value) && isRecord(value.protocol) ? value.protocol : null;
  if (!isRecord(value) || protocol?.name !== 'acp')
    return row('acp', 'unknown', 'Cannot be told from outside.', notShown);
  const words = (list: unknown): string =>
    (Array.isArray(list) ? list : [])
      .slice(0, 10)
      .flatMap((entry) => textOf(entry, 40) ?? [])
      .join(', ');
  const capabilities = isRecord(value.capabilities) ? value.capabilities : {};
  return row(
    'acp',
    'ok',
    `Serves a discovery file: version ${textOf(protocol.version, 20) ?? 'not given'}; transports: ${words(value.transports) || 'none'}; services: ${words(capabilities.services) || 'none'}.`,
    ['The discovery file is still a proposal in the protocol, so an assistant may not read it.'],
  );
}

async function llmsRow(ask: Ask, origin: URL): Promise<Row> {
  const read = await follow(
    ask,
    new URL('/llms.txt', origin),
    origin,
    'text/plain,text/markdown;q=0.9,*/*;q=0.5',
  );
  if (read.state !== 'answered' || read.answer.status !== 200)
    return row('llms_txt', 'absent', 'Not served.');
  const text = read.answer.body.trim();
  if (text === '' || text.startsWith('<')) return row('llms_txt', 'absent', 'Not served.');
  const lines = text.split(/\r\n|\r|\n/);
  // A line with a Markdown link: `](`, then an address, then `)`. Found by searching, in one pass.
  const links = lines.filter((line) => {
    const at = line.indexOf('](');
    return at >= 0 && line.indexOf(')', at + 3) > 0;
  }).length;
  return row(
    'llms_txt',
    'ok',
    `Served: ${plural(lines.length, 'line', 'lines')}, ${plural(links, 'link', 'links')}.`,
    ['It is reported as a fact. Nothing a purchase needs depends on it.'],
  );
}

/** A row lists this many differences. The report holds every one. */
const MOST_DIFFERENCES_LISTED = 20;

const DIFFERENCE_WORDS: Record<Difference['code'], string> = {
  price_differs: 'Price',
  currency_differs: 'Currency',
  availability_differs: 'Stock',
};

function agreementRow(facts: ProductFacts[]): { row: Row; differences: Difference[] } {
  const { sources, compared, differences } = compareFacts(facts);
  const names = (list: Source[]): string => listed(list.map((source) => SOURCE_NAMES[source]));
  if (sources.length < 2) {
    return {
      row: row(
        'agreement',
        'skipped',
        'Fewer than two interfaces gave the product, so there was nothing to compare.',
      ),
      differences,
    };
  }
  if (compared === 0) {
    return {
      row: row(
        'agreement',
        'unknown',
        `${names(sources)} name their offers in ways that could not be matched.`,
      ),
      differences,
    };
  }
  if (differences.length === 0) {
    return {
      row: row(
        'agreement',
        'ok',
        `${plural(compared, 'offer', 'offers')} read the same in ${names(sources)}.`,
      ),
      differences,
    };
  }
  const details = differences.slice(0, MOST_DIFFERENCES_LISTED).map((difference) => {
    const said = difference.says.map((entry) => `${entry.value} in ${names(entry.sources)}`).join('; ');
    const offer =
      difference.sku && difference.sku !== difference.offer
        ? `${difference.offer} (${difference.sku})`
        : difference.offer;
    return `${DIFFERENCE_WORDS[difference.code]} of ${offer}: ${said}.`;
  });
  const more = differences.length - MOST_DIFFERENCES_LISTED;
  if (more > 0) {
    details.push(`And ${plural(more, 'more difference', 'more differences')}, which --json lists.`);
  }
  details.push(
    'An assistant may read any one of these, so some shopper is told what the store does not mean.',
  );
  return {
    row: row(
      'agreement',
      'problem',
      `${plural(differences.length, 'difference', 'differences')} in ${plural(compared, 'offer', 'offers')} across ${names(sources)}.`,
      details,
    ),
    differences,
  };
}

/** The host of the catalogue's endpoint when it is not on the site, where no message is sent. */
function elsewhere(profile: UcpProfile, policy: ReturnType<typeof sitePolicy>): string | null {
  const endpoint = catalogueEndpoint(profile);
  if (endpoint === null) return null;
  try {
    const url = new URL(endpoint);
    return isOnSite(policy, url) ? null : url.host;
  } catch {
    return null;
  }
}

export async function checkProtocols(options: ProtocolOptions): Promise<ProtocolReport> {
  const { ask } = options;
  const given = new URL(options.site);
  const policy = sitePolicy({ site: given.href, allow_domains: [] });
  // A page of another site is not read, whoever asks: the check is of one store.
  if (options.product !== undefined && !isOnSite(policy, new URL(options.product, given))) {
    throw new Error('The product page is not on the site.');
  }
  const home = await follow(ask, given, given, HTML, PAGE_LIMIT);
  if (home.state !== 'answered') {
    const rest = ROW_IDS.filter((id) => id !== 'home').map((id) =>
      row(id, 'skipped', 'Not looked at, because the home page could not be read.'),
    );
    return {
      site: given.href,
      product: null,
      rows: [homeRow(home, given), ...rest],
      differences: [],
      requests: options.sent?.() ?? 0,
      reached: false,
    };
  }
  // Where the address leads on the same site is the site: `www.` in front, or https for http.
  const site = home.address;
  const origin = new URL(site.origin);
  const product = options.product === undefined ? null : new URL(options.product, site);
  const local = site.protocol === 'http:';

  const pages = product ? [site, product] : [site];

  const [robots, page, profile, acp, llms] = await Promise.all([
    follow(ask, new URL('/robots.txt', origin), origin, 'text/plain,*/*;q=0.5'),
    product ? follow(ask, product, site, HTML, PAGE_LIMIT) : null,
    readUcpProfile(ask, origin.origin, local),
    acpRow(ask, origin.origin),
    llmsRow(ask, origin),
  ]);

  const onPage = pageRow(page);
  // The page as it was read, where it redirected: the platform's data is beside that address.
  const productAt = page?.state === 'answered' ? page.address : product;
  const platforms = productAt
    ? [
        { name: "Shopify's product data", read: await readShopify(ask, productAt) },
        { name: "WooCommerce's Store API", read: await readWooCommerce(ask, site, productAt) },
      ]
    : null;
  const fromPlatform = platformRow(platforms);

  let profileRow: Row;
  let catalogueRow: Row;
  let fromCatalogue: ProductFacts | null = null;
  if (profile.state === 'absent') {
    profileRow = row('ucp_profile', 'absent', profile.why);
    catalogueRow = row('ucp_catalogue', 'absent', 'No profile, so no catalogue is offered this way.');
  } else if (profile.state === 'unknown') {
    profileRow = row('ucp_profile', 'unknown', `${UCP_PROFILE_PATH} could not be read: ${profile.why}`);
    catalogueRow = row(
      'ucp_catalogue',
      'unknown',
      'The profile could not be read, so neither could what it offers.',
    );
  } else if (profile.profile === null) {
    profileRow = row(
      'ucp_profile',
      'problem',
      profile.problems[0] ?? 'The profile could not be read.',
      profile.problems.slice(1),
    );
    catalogueRow = row(
      'ucp_catalogue',
      'unknown',
      'The profile could not be read, so neither could what it offers.',
    );
  } else {
    const served = profile.profile;
    profileRow = row('ucp_profile', profile.problems.length > 0 ? 'problem' : 'ok', profileSummary(served), [
      ...profile.problems,
      ...profile.notes,
      ...(served.olderVersions.length > 0
        ? [`It also names profiles for ${listed(served.olderVersions)}.`]
        : []),
    ]);
    const offered = served.capabilities.filter((name) => name.includes('.catalog.')).map(capabilityWords);
    const catalogue = some(offered, 8);
    if (!offersCatalogue(served)) {
      catalogueRow = row('ucp_catalogue', 'absent', 'The profile offers no catalogue.');
    } else if (!productAt) {
      catalogueRow = row(
        'ucp_catalogue',
        'skipped',
        `Offered (${catalogue}). No product page was given, so there was no product to ask for.`,
      );
    } else if (!options.agentProfile) {
      catalogueRow = row('ucp_catalogue', 'skipped', `Offered (${catalogue}), and not called.`, [
        "A call must give the address of the caller's own UCP profile, which the store may read. Give yours with --agent-profile to have the catalogue asked for the product.",
      ]);
    } else if (elsewhere(served, policy) !== null) {
      catalogueRow = row(
        'ucp_catalogue',
        'skipped',
        `Offered (${catalogue}), and not called: its endpoint is on ${elsewhere(served, policy)}, another site.`,
      );
    } else {
      const handle = productAt.pathname.replace(/\/+$/, '').split('/').at(-1) ?? '';
      const read = await readUcpCatalogue(ask, served, {
        agentProfile: options.agentProfile,
        productPage: productAt,
        query: onPage.facts?.name ?? handle.replaceAll('-', ' '),
      });
      if (read.state === 'found') {
        fromCatalogue = read.facts;
        catalogueRow = row(
          'ucp_catalogue',
          'ok',
          `Gives the product with ${plural(read.facts.offers.length, 'variant', 'variants')}.`,
        );
      } else if (read.state === 'not_listed') {
        catalogueRow = row(
          'ucp_catalogue',
          'unknown',
          `Answered with ${plural(read.products, 'product', 'products')}, none of them the product of the page.`,
        );
      } else {
        catalogueRow = row('ucp_catalogue', 'unknown', read.why);
      }
    }
  }

  const facts = [onPage.facts, ...fromPlatform.facts, fromCatalogue].filter((entry) => entry !== null);
  const agreement = agreementRow(facts);

  return {
    site: site.href,
    product: productAt?.href ?? null,
    rows: [
      homeRow(home, given),
      robotsRow(robots, pages),
      onPage.row,
      fromPlatform.row,
      profileRow,
      catalogueRow,
      agreement.row,
      acp,
      llms,
    ],
    differences: agreement.differences,
    requests: options.sent?.() ?? 0,
    reached: true,
  };
}
