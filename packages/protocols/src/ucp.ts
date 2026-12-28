/**
 * The Universal Commerce Protocol, as far as a store shows it to anyone who asks: the profile it
 * serves at `/.well-known/ucp`, and what its catalogue says of a product.
 *
 * The profile is held to the protocol's own rules for serving one, because a platform that follows
 * them will not read a profile that breaks them. A catalogue call must give the address of the
 * caller's own profile, so one is made only when the person running the check has given theirs.
 */
import { type Answer, type Ask, askFailure } from './ask.ts';
import { isRecord, type Offer, type ProductFacts, textOf } from './facts.ts';

export const UCP_PROFILE_PATH = '/.well-known/ucp';
const SHOPPING = 'dev.ucp.shopping';
const MOST_PRODUCTS = 50;
const MOST_VARIANTS = 250;

export interface UcpTransport {
  service: string;
  transport: string;
  endpoint: string | null;
}

export interface UcpProfile {
  version: string | null;
  transports: UcpTransport[];
  /** The capabilities by their full names, such as `dev.ucp.shopping.catalog.search`. */
  capabilities: string[];
  paymentHandlers: number;
  /** Older versions the profile names a profile for. */
  olderVersions: string[];
}

export type UcpProfileRead =
  /** Something is served. `profile` is null when it could not be read as one. */
  | { state: 'served'; profile: UcpProfile | null; problems: string[]; notes: string[] }
  | { state: 'absent'; why: string }
  | { state: 'unknown'; why: string };

/** Whether an endpoint is one a platform would call: https, or plain http on this machine alone. */
function usable(endpoint: string, local: boolean): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' || (local && url.protocol === 'http:');
  } catch {
    return false;
  }
}

/** What the protocol asks of the `Cache-Control` a profile is served with, or null when it is met. */
function cacheProblem(header: string | null): string | null {
  const asks = 'The protocol asks for "public" and a max-age of at least 60 seconds';
  if (!header) return `The profile is served with no Cache-Control. ${asks}.`;
  const directives = header
    .toLowerCase()
    .split(',')
    .map((part) => part.trim());
  const age = directives
    .map((part) => /^max-age=(\d{1,12})$/.exec(part)?.[1])
    .find((found) => found !== undefined);
  const forbidden = directives.find((part) =>
    ['private', 'no-store', 'no-cache'].includes(part.split('=')[0] ?? ''),
  );
  const met = directives.includes('public') && age !== undefined && Number(age) >= 60 && !forbidden;
  return met ? null : `The profile is served with Cache-Control "${header.slice(0, 120)}". ${asks}.`;
}

/** `local` is true for a store on this machine, where plain http is what there is. */
export async function readUcpProfile(ask: Ask, origin: string, local: boolean): Promise<UcpProfileRead> {
  let answer: Answer;
  try {
    answer = await ask(`${origin}${UCP_PROFILE_PATH}`, { accept: 'application/json' });
  } catch (error) {
    return { state: 'unknown', why: askFailure(error) };
  }
  const { status } = answer;
  if (status >= 300 && status < 400 && status !== 304) {
    return {
      state: 'served',
      profile: null,
      problems: [
        `${UCP_PROFILE_PATH} answers ${status}, a redirect. The protocol forbids one, so a platform that follows it reads no profile.`,
      ],
      notes: [],
    };
  }
  if (status === 404 || status === 410)
    return { state: 'absent', why: `No profile at ${UCP_PROFILE_PATH} (${status}).` };
  if (status !== 200) return { state: 'unknown', why: `${UCP_PROFILE_PATH} answered ${status}.` };

  let value: unknown;
  try {
    value = JSON.parse(answer.body);
  } catch {
    // A store that answers every address with a page has no profile, whatever the status says.
    if (answer.body.trimStart().startsWith('<')) {
      return { state: 'absent', why: `${UCP_PROFILE_PATH} answers with a page, not a profile.` };
    }
    const why = answer.cut ? 'It is too long to be read.' : 'It is not JSON.';
    return {
      state: 'served',
      profile: null,
      problems: [`${UCP_PROFILE_PATH} is served but cannot be read. ${why}`],
      notes: [],
    };
  }
  const ucp = isRecord(value) ? value.ucp : undefined;
  if (!isRecord(ucp)) {
    return {
      state: 'served',
      profile: null,
      problems: ['The file has no "ucp" member, which a profile must have.'],
      notes: [],
    };
  }

  const problems: string[] = [];
  const notes: string[] = [];
  const version =
    typeof ucp.version === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ucp.version) ? ucp.version : null;
  if (version === null) problems.push('"ucp.version" is missing or is not a date such as 2026-08-25.');
  if (!isRecord(ucp.services))
    problems.push('"ucp.services" is missing. It must be there even when it is empty.');
  if (!isRecord(ucp.payment_handlers)) {
    problems.push('"ucp.payment_handlers" is missing. It must be there even when it is empty.');
  }

  const transports: UcpTransport[] = [];
  for (const [service, entries] of Object.entries(isRecord(ucp.services) ? ucp.services : {}).slice(0, 20)) {
    for (const entry of (Array.isArray(entries) ? entries : []).slice(0, 20)) {
      if (!isRecord(entry)) continue;
      const transport = textOf(entry.transport, 40);
      if (transport === null) continue;
      const endpoint = textOf(entry.endpoint, 2000);
      transports.push({ service: service.slice(0, 120), transport, endpoint });
      // An embedded transport has no endpoint. The others are called at theirs.
      if (endpoint !== null && !usable(endpoint, local)) {
        problems.push(`The endpoint of the ${transport} transport is not an https address.`);
      } else if (endpoint === null && transport !== 'embedded') {
        problems.push(`The ${transport} transport names no endpoint.`);
      }
    }
  }

  const cache = cacheProblem(answer.headers.get('cache-control'));
  if (cache) problems.push(cache);
  if (!answer.headers.get('etag') && !answer.headers.get('last-modified')) {
    notes.push(
      'It has no ETag or Last-Modified, so a platform cannot ask whether its copy is still current.',
    );
  }

  return {
    state: 'served',
    profile: {
      version,
      transports,
      capabilities: Object.keys(isRecord(ucp.capabilities) ? ucp.capabilities : {})
        .slice(0, 100)
        .map((name) => name.slice(0, 120)),
      paymentHandlers: Object.keys(isRecord(ucp.payment_handlers) ? ucp.payment_handlers : {}).length,
      olderVersions: Object.keys(isRecord(ucp.supported_versions) ? ucp.supported_versions : {})
        .slice(0, 20)
        .map((name) => name.slice(0, 20)),
    },
    problems,
    notes,
  };
}

/** A capability as it is said in a sentence: `catalogue search` for `dev.ucp.shopping.catalog.search`. */
export function capabilityWords(name: string): string {
  const short = name.startsWith(`${SHOPPING}.`) ? name.slice(SHOPPING.length + 1) : name;
  return short
    .replace(/^catalog\b/, 'catalogue')
    .replaceAll('.', ' ')
    .replaceAll('_', ' ');
}

export const offersCatalogue = (profile: UcpProfile): boolean =>
  profile.capabilities.some((name) => name.startsWith(`${SHOPPING}.catalog.`));

const shoppingTransports = (profile: UcpProfile): UcpTransport[] =>
  profile.transports.filter((entry) => entry.service === SHOPPING);

/**
 * The one address a catalogue call is sent to: the endpoint of the shopping service's MCP transport.
 * Whoever decides whether that address may be called asks here, so the address that is judged is
 * the address that is called.
 */
export function catalogueEndpoint(profile: UcpProfile): string | null {
  return (
    shoppingTransports(profile).find((entry) => entry.transport === 'mcp' && entry.endpoint !== null)
      ?.endpoint ?? null
  );
}

export type CatalogueRead =
  | { state: 'found'; facts: ProductFacts; products: number }
  /** The catalogue answered, and the product of the page is not among what it gave. */
  | { state: 'not_listed'; products: number }
  | { state: 'unknown'; why: string };

/** The message a call was answered with, whether the answer is JSON or a stream of events. */
function rpcMessage(answer: Answer): Record<string, unknown> | null {
  const candidates = (answer.headers.get('content-type') ?? '').includes('text/event-stream')
    ? answer.body
        .split(/\r\n|\r|\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .reverse()
    : [answer.body];
  for (const candidate of candidates.slice(0, 50)) {
    try {
      const value: unknown = JSON.parse(candidate);
      if (isRecord(value) && ('result' in value || 'error' in value)) return value;
    } catch {
      // Not this one.
    }
  }
  return null;
}

const sameAddress = (a: string, b: URL): boolean => {
  try {
    const url = new URL(a);
    return url.origin === b.origin && url.pathname.replace(/\/+$/, '') === b.pathname.replace(/\/+$/, '');
  } catch {
    return false;
  }
};

/**
 * Ask the store's catalogue for the product of a page, over its MCP transport: one `search_catalog`
 * call for the product's name. `agentProfile` is the address of the caller's own UCP profile, which
 * the protocol asks for in every call and which the store may fetch.
 */
export async function readUcpCatalogue(
  ask: Ask,
  profile: UcpProfile,
  options: { agentProfile: string; productPage: URL; query: string },
): Promise<CatalogueRead> {
  const endpoint = catalogueEndpoint(profile);
  if (endpoint === null) {
    const others = [...new Set(shoppingTransports(profile).map((entry) => entry.transport))]
      .slice(0, 6)
      .join(', ');
    return {
      state: 'unknown',
      why: `The catalogue is offered over ${others || 'no transport'}. This check calls one over mcp only.`,
    };
  }
  const message = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'search_catalog',
      arguments: {
        meta: { 'ucp-agent': { profile: options.agentProfile } },
        catalog: { query: options.query.slice(0, 200) },
      },
    },
  };
  let answer: Answer;
  try {
    answer = await ask(endpoint, {
      method: 'POST',
      accept: 'application/json, text/event-stream',
      body: JSON.stringify(message),
    });
  } catch (error) {
    return { state: 'unknown', why: `The catalogue could not be called: ${askFailure(error)}.` };
  }
  const reply = rpcMessage(answer);
  if (!reply)
    return {
      state: 'unknown',
      why: `The catalogue answered ${answer.status} with nothing that could be read.`,
    };
  if (isRecord(reply.error)) {
    const said = textOf(reply.error.message, 160) ?? 'no reason given';
    return { state: 'unknown', why: `The catalogue refused the call (${answer.status}): ${said}` };
  }
  const result = isRecord(reply.result) ? reply.result : {};
  const content = isRecord(result.structuredContent) ? result.structuredContent : {};
  const products = (Array.isArray(content.products) ? content.products : [])
    .slice(0, MOST_PRODUCTS)
    .filter(isRecord);
  const handle = options.productPage.pathname.replace(/\/+$/, '').split('/').at(-1);
  const product = products.find(
    (entry) =>
      (typeof entry.url === 'string' && sameAddress(entry.url, options.productPage)) ||
      (typeof entry.handle === 'string' && entry.handle === handle),
  );
  if (!product) return { state: 'not_listed', products: products.length };

  const offers: Offer[] = (Array.isArray(product.variants) ? product.variants : [])
    .slice(0, MOST_VARIANTS)
    .filter(isRecord)
    .map((variant) => {
      const price = isRecord(variant.price) ? variant.price : {};
      const stock = isRecord(variant.availability) ? variant.availability : {};
      return {
        label: textOf(variant.title),
        sku: textOf(variant.sku),
        amount: typeof price.amount === 'number' && Number.isSafeInteger(price.amount) ? price.amount : null,
        currency: textOf(price.currency, 8)?.toUpperCase() ?? null,
        available: typeof stock.available === 'boolean' ? stock.available : null,
      };
    });
  return {
    state: 'found',
    facts: { source: 'ucp', name: textOf(product.title), offers },
    products: products.length,
  };
}
