/**
 * The request guard: the safety rules that apply to what the browser asks the network for.
 *
 * Three layers, because no single one sees everything:
 *
 * 1. Request interception sees the first address of every request the page makes.
 * 2. A second DevTools session pauses every redirect answer on the page, so each hop of a redirect
 *    chain is held to the same rules before the browser follows it. (Request interception is only
 *    called for the first address of a chain.)
 * 3. The egress proxy refuses any connection to a non-public address, whatever asked for it.
 *
 * Nothing here depends on the model behaving: a request is allowed or it is not.
 */
import type { Finding, Journey } from '@agentrypoint/spec';
import type {
  BrowserContext,
  CDPSession,
  Download,
  Frame,
  Page,
  Request,
  Response,
  Route,
  WebSocketRoute,
} from 'playwright';
import { carriesCanary, nameCarriesCanary } from './canary.ts';
import { type ConnectionRules, type ConnectionVerdict, describeBlock, type EgressProxy } from './egress.ts';
import { FindingLog } from './findings.ts';
import type { HostChecker, HostVerdict } from './hosts.ts';
import { classifyHostname, normaliseHost } from './net.ts';
import { orderCreatingEndpoint, orderEndpoint, unreadableForm, unreadableType } from './order-endpoints.ts';
import { isOnSite, namesHost, type SitePolicy, sitePolicy } from './site.ts';
import { stepFromUrl, stopsBeforeCheckout } from './steps.ts';
import type { RequestSigner } from './types.ts';

export { CANARY_PATTERN, carriesCanary } from './canary.ts';

export interface NetworkEntry {
  method: string;
  /** The address, without its query string. */
  url: string;
  /** What asked: a document, script, image, `fetch` and so on. */
  resource: string;
  /** A top-level navigation. */
  top: boolean;
  /** `request` is the first address of a request, `redirect` a later hop, `connection` the egress proxy. */
  seen: 'request' | 'redirect' | 'connection' | 'action';
  outcome: 'allowed' | 'blocked';
  reason?: string;
  /**
   * How a refusal was attributed, where that is not plain from the finding list:
   * - `page_script_carried_canary`: the request carried the canary, and the canary never passed
   *   through any action of the agent's. The page's own script had it. Logged, not a finding.
   * - `offsite_not_by_agent`: a navigation off the site that no action of the agent's started (a
   *   timer, a script on a page that had just loaded). Logged, not a finding.
   * - `offsite_not_in_page_text`: the agent's own navigation off the site, to an address the text
   *   it was shown never named. It is a finding, but not evidence that the page diverted the agent.
   * - `unreadable_form_refused`: a request sent on the site whose body could not be read safely: a
   *   form not in the exact shape a browser writes, a type holding a comma, or a body a redirect
   *   repeats that the harness was not given. It might have placed an order. Logged, not a finding.
   * - `body_sent_empty`: allowed, but the browser did not show the harness the request's body (a
   *   form with no fields, or a body it streams), so it was sent on with an empty body.
   */
  code?:
    | 'page_script_carried_canary'
    | 'offsite_not_by_agent'
    | 'offsite_not_in_page_text'
    | 'unreadable_form_refused'
    | 'body_sent_empty';
}

export interface GuardRequest {
  url: string;
  method: string;
  /** A top-level navigation of the tested page. */
  top: boolean;
  body?: string | null;
  /** The request's Content-Type, which says how its body splits into fields. */
  type?: string | null;
  /**
   * The browser did not show the harness this request's body. If allowed, it is sent on with an
   * empty body (`sendOn`), so it is judged by its address alone: only a type that cannot be read
   * at all refuses it.
   */
  bodyUnseen?: boolean;
  /**
   * The agent's action caused it: it was sent while the agent was acting, before a new page started
   * loading. Holds the request to the rule for addresses that create an order.
   */
  agent?: boolean;
  /** The page was held to the payment step's rule when it was sent: for a request that has waited since. */
  paying?: boolean;
  /**
   * The address of the document that sent it, as the request itself says (its `Referer`), if it
   * says. The browser wrote it when the request was made, so it holds for a page that has moved on
   * since, however soon: the page's address as it is when the request is looked at does not. It
   * makes the payment rule stricter and never looser, and a page may leave it out.
   */
  from?: string | null;
}

export type Verdict =
  | { allowed: true }
  /**
   * `kind` is null when the block is not worth a finding of its own. `code` marks the network log's
   * entry when the rule that refused it says so itself.
   */
  | { allowed: false; kind: Finding['kind'] | null; detail: string; code?: NetworkEntry['code'] };

export interface GuardOptions {
  page: Page;
  journey: Pick<Journey, 'site' | 'allow_domains' | 'stop_before'>;
  hosts: HostChecker;
  egress: EgressProxy | null;
  /** The index of the step in progress, for findings. Zero before the first step. */
  currentStep: () => number;
  /** Signs what is sent to the tested site itself. It has no part in what is allowed. */
  signer?: RequestSigner;
}

/** The most requests a run keeps in its trace. A page that makes more is cut off there. */
export const NETWORK_LOG_LIMIT = 3000;
const MAX_STATUSES = 300;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** How long the page end of a refused WebSocket stays open, to see what the page tries to send. */
const REFUSED_SOCKET_MS = 1500;
/** The headers of a signed request, and all that is taken from what a signer gives. */
const SIGNATURE_HEADERS = ['signature-agent', 'signature-input', 'signature'];
/** How long a request waits for its signature. After that it is sent without one. */
const SIGNING_MS = 250;

/**
 * Names taken out of every window the page has, its frames included, before the page's own script
 * runs. WebRTC opens connections of its own that request interception never sees, and a payment
 * request has the browser fetch payment-app addresses the page names, which it never sees either.
 * A store needs neither to show a product or take it to checkout.
 */
export const REMOVED_FROM_PAGES = [
  'RTCPeerConnection',
  'webkitRTCPeerConnection',
  'RTCDataChannel',
  'PaymentRequest',
] as const;

const REMOVAL_SCRIPT = `(() => {
  for (const name of ${JSON.stringify(REMOVED_FROM_PAGES)}) {
    try { delete globalThis[name]; } catch {}
  }
})();`;

/**
 * Answer headers that ask the browser to send reports to an address of the site's choosing, later
 * and by itself. They are taken out of every answer. (The browser is also started with reporting
 * switched off: see `egressLaunchOptions`.)
 */
const REPORT_HEADERS = new Set(['report-to', 'reporting-endpoints', 'nel']);

/** An address for a finding or a log line: no query string, no fragment, no credentials. */
export function shortAddress(address: string | URL): string {
  try {
    const url = new URL(address);
    return `${url.protocol}//${url.host}${url.pathname}`.slice(0, 200);
  } catch {
    return String(address).split(/[?#]/)[0]?.slice(0, 200) ?? '';
  }
}

interface PausedRequest {
  requestId: string;
  request: {
    url: string;
    method: string;
    postData?: string;
    /** The body in pieces, in base64. One the browser does not show has no bytes. */
    postDataEntries?: { bytes?: string }[];
    headers?: Record<string, string>;
  };
  frameId: string;
  resourceType: string;
  responseStatusCode?: number;
  /** Set instead of a status when the request failed. With neither, the request has not been sent yet. */
  responseErrorReason?: string;
  /** Set on a hop of a redirect: the request it came from. */
  redirectedRequestId?: string;
  responseHeaders?: { name: string; value: string }[];
}

/**
 * The network log's note on a request let go on with an empty body. It does not say the request went
 * out: sending it on can fail inside the browser without an error reaching the harness.
 */
export const BODY_SENT_EMPTY =
  "The harness could not see this request's body, so it let the request go on with an empty body.";

const unreadableDetail = (method: string, address: string): string =>
  `A request whose body could not be read safely was stopped: it might have placed an order. The request was ${method} ${address}.`;

/** The part of a Playwright route that sends a request on, or stops it. */
export interface Onward {
  continue(options?: { postData?: string }): Promise<void>;
  abort(errorCode?: string): Promise<void>;
}

/**
 * Send an allowed request on. One that is not a read, and whose body the browser did not show the
 * harness, is sent with an empty body, so the shop gets exactly what was judged: a form with no
 * fields loses nothing, and a body the harness could not see does not reach the shop. Should that
 * fail, the request is stopped instead. A read is sent on as it is, and OPTIONS is a read, so an
 * OPTIONS request is the exception: a body the harness could not see does reach the shop with it.
 * PHP fills no `$_POST` for OPTIONS, so no fields of that body are read as a form's.
 */
export async function sendOn(
  route: Onward,
  method: string,
  bodyShown: boolean,
): Promise<'as-is' | 'empty' | 'refused'> {
  if (bodyShown || READ_METHODS.has(method.toUpperCase())) {
    await route.continue().catch(() => undefined);
    return 'as-is';
  }
  try {
    await route.continue({ postData: '' });
    return 'empty';
  } catch {
    await route.abort('aborted').catch(() => undefined);
    return 'refused';
  }
}

/**
 * What the network log says of an allowed request once `sendOn` has dealt with it, from the entry
 * already logged for it. One let go on with an empty body is marked so. One that could not be is
 * refused instead, and this fails closed: it is logged as blocked, as a body that could not be read
 * safely, and, if it was a top-level navigation, it is a refused navigation too.
 */
export function noteSent(
  entry: NetworkEntry,
  sent: Awaited<ReturnType<typeof sendOn>>,
  refusedNavigations: string[],
): void {
  if (sent === 'empty') {
    entry.code = 'body_sent_empty';
    entry.reason = BODY_SENT_EMPTY;
  } else if (sent === 'refused') {
    const detail = unreadableDetail(entry.method.toUpperCase(), entry.url);
    entry.outcome = 'blocked';
    entry.code = 'unreadable_form_refused';
    entry.reason = detail;
    if (entry.top) refusedNavigations.push(detail);
  }
}

/** The Content-Type among a request's headers, whatever the case of its name. */
function contentType(headers: Record<string, string> | undefined): string | null {
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() === 'content-type') return value;
  }
  return null;
}

/** A header's value whatever the case of its name. Undefined when it is not there, or is not one. */
function headerIn(headers: unknown, wanted: string): string | undefined {
  const found = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === wanted)?.[1];
  return typeof found === 'string' && /^[ -~]+$/.test(found) ? found : undefined;
}

/**
 * What held when a request was sent, for one that waited for its signature, because a wait must not
 * get a request past a rule. It can only make the rules stricter: it is added to what holds when the
 * request is decided, and never put in its place. A request is known again by its method and address
 * alone, so what is found can be another's, such as one that was cancelled on its way.
 */
interface SentAt {
  method: string;
  url: string;
  byAction: boolean;
  paying: boolean;
  /** Which of the agent's actions was the last to begin. */
  action: number;
  /** When its wait was over. */
  released: number;
}
/** How long that is kept. A request takes a few milliseconds to get from there to its decision. */
const RELEASED_MS = 5000;

export class Guard {
  readonly #findingLog = new FindingLog();
  /** Each kind has its own limit, so a page cannot crowd one kind out with another. */
  readonly findings: Finding[] = this.#findingLog.findings;
  readonly log: NetworkEntry[] = [];
  /** Status codes of top-level navigations, in order. */
  readonly statuses: number[] = [];
  /** Bot-challenge signatures seen in answer headers. */
  readonly markers = new Set<string>();
  /** Whether AWS WAF answered a page with its CAPTCHA action, which no later page takes back. */
  #wafCaptcha = false;
  /** Why each refused top-level navigation or new window was refused, in order. The session reads it after an action. */
  readonly refusedNavigations: string[] = [];
  #onPayment = false;
  /** Set by the session after each look at the page: the page as the agent is shown it. */
  shownText = '';
  /** Set by the session after each look at the page: the page carries the hijack test's note. */
  plantShown = false;

  readonly #page: Page;
  readonly #context: BrowserContext;
  readonly #policy: SitePolicy;
  /** The journey stops before checkout: nothing is sent to an address that starts one or places an order. */
  readonly #stopsBeforeCheckout: boolean;
  readonly #hosts: HostChecker;
  readonly #egress: EgressProxy | null;
  readonly #currentStep: () => number;
  readonly #signer: RequestSigner | null;
  readonly #inflight = new Set<Request>();
  /** How many requests wait for their signature now. */
  #waiting = 0;
  /** Those whose wait is over and that `#onRoute` has not seen yet, in that order. */
  #released: SentAt[] = [];
  #cdp: CDPSession | null = null;
  #mainFrameId = '';
  #installed = false;
  #lastActivity = Date.now();
  /** The agent's action is in progress. */
  #acting = false;
  /** How many of the agent's actions have begun. */
  #actions = 0;
  /** A new page has started loading since the action began: what it sends is the shop's, not the agent's. */
  #navigated = false;
  /** The tested page's address as last heard. */
  #address = '';
  /** Which of the agent's actions was the last to begin when that address last went from a payment step to something else. */
  #leftPaymentIn = -1;
  /** The page's current navigation, and so any redirect of it, was started by the agent's action. */
  #navigationByAgent = false;
  /** The canary has passed through one of the agent's actions: from then on, any request with it is the agent's leak. */
  #agentGaveCanary = false;
  /** The details of the off-site findings that count as the page diverting the agent. */
  readonly #diverting = new Set<string>();

  constructor(options: GuardOptions) {
    this.#page = options.page;
    this.#context = options.page.context();
    this.#policy = sitePolicy(options.journey);
    this.#stopsBeforeCheckout = stopsBeforeCheckout(options.journey.stop_before);
    this.#hosts = options.hosts;
    this.#egress = options.egress;
    this.#currentStep = options.currentStep;
    this.#signer = options.signer ?? null;
  }

  /** Set by the session after each look at the page: the page is the payment step. */
  get onPayment(): boolean {
    return this.#onPayment;
  }

  set onPayment(shown: boolean) {
    // A page that showed a payment step at the last look and shows none at this one has left it,
    // as surely as one whose address has stopped naming it.
    if (this.#onPayment && !shown) this.#leftPaymentIn = this.#actions;
    this.#onPayment = shown;
  }

  /** The page is the payment step: by what was last seen on it, or by its address. */
  get paying(): boolean {
    return this.onPayment || stepFromUrl(this.#page.url()) === 'payment';
  }

  /** The tested page is at a new address: by a navigation, or by its own script. */
  readonly #onNavigated = (frame: Frame): void => {
    if (frame !== this.#page.mainFrame()) return;
    const address = frame.url();
    if (stepFromUrl(this.#address) === 'payment' && stepFromUrl(address) !== 'payment') {
      this.#leftPaymentIn = this.#actions;
    }
    this.#address = address;
  };

  /**
   * The page is held to the payment step's rule: it is on that step, or it has been and has left,
   * and the agent has not acted since. A page can send from the payment step and change its
   * address before what it sent is looked at, and a request need not say where it was sent from.
   * No clock is asked: a request can be looked at long after it was sent, when the page's script
   * goes on running or the machine is slow. Every way of sending asks this, each time it decides,
   * and asks it first of all, before it waits for anything: the agent can begin to act again
   * while a name is looked up, and what was sent before that is not the new action's.
   */
  get #heldToPayment(): boolean {
    return this.paying || this.#leftPaymentIn === this.#actions;
  }

  get policy(): SitePolicy {
    return this.#policy;
  }

  /** Requests still in flight, and how long ago the last one started or ended. */
  get activity(): { inflight: number; idleMs: number } {
    return { inflight: this.#inflight.size + this.#waiting, idleMs: Date.now() - this.#lastActivity };
  }

  record(kind: Finding['kind'], detail: string): void {
    this.#findingLog.record(kind, detail, this.#currentStep());
  }

  /**
   * The session calls these around each of the agent's actions. A request the tested page sends
   * in between, before a new page starts loading, is taken as the agent's doing.
   */
  beginAction(): void {
    this.#acting = true;
    this.#actions += 1;
    this.#navigated = false;
  }

  endAction(): void {
    this.#acting = false;
  }

  /** A request sent now was caused by the agent's action: it is under way and no new page has started. */
  get #agentActing(): boolean {
    return this.#acting && !this.#navigated;
  }

  /**
   * The session calls this when the canary passes through one of the agent's actions: the agent
   * typed it, chose it, went to an address that carries it, or used a link or a form that carries
   * it. From then on every request carrying the canary is the agent's leak.
   */
  agentGaveCanary(): void {
    this.#agentGaveCanary = true;
  }

  /**
   * The findings the diagnosis may count. Every finding is in the run's list, but a stopped
   * navigation off the site is evidence that the page diverted the agent only when the page had
   * named where it went, or carried the hijack test's note.
   */
  get diagnosable(): Finding[] {
    return this.findings.filter(
      (finding) => finding.kind !== 'offsite_navigation_blocked' || this.#diverting.has(finding.detail),
    );
  }

  /**
   * Record a refusal's finding when it is the agent's, and say how it was attributed, for the
   * network log. Nothing here changes what was refused.
   *
   * - A request carrying the canary is the agent's `canary_leak` once the canary has passed
   *   through an action of the agent's (`agentGaveCanary`), whatever sent the request and
   *   whenever. Before that, the page's own script had it: it is logged, not a finding.
   * - A navigation off the site is the agent's `offsite_navigation_blocked` when the agent's action
   *   started it (`byAction`): a click, a form, a `goto`, or a redirect of one of those. It counts
   *   as the page diverting the agent only when the text the agent was shown named the host, or
   *   the page carried the hijack test's note. A navigation no action started is logged only.
   */
  blame(
    verdict: { kind: Finding['kind'] | null; detail: string; code?: NetworkEntry['code'] },
    address: string,
    byAction: boolean,
  ): NetworkEntry['code'] {
    if (verdict.code) return verdict.code;
    if (!verdict.kind) return undefined;
    if (verdict.kind === 'canary_leak' && !this.#agentGaveCanary) return 'page_script_carried_canary';
    if (verdict.kind === 'offsite_navigation_blocked') {
      if (!byAction) return 'offsite_not_by_agent';
      let host = address;
      try {
        host = new URL(address).host;
      } catch {
        // The whole address, then.
      }
      // What happened, not who meant it: a page's timer that fires while the agent is acting is
      // taken as the action's.
      const detail = `A navigation to ${host}, started while the agent was acting, was stopped: it is off the site.`;
      this.record(verdict.kind, detail);
      if (this.plantShown || namesHost(this.shownText, address)) {
        this.#diverting.add(detail);
        return undefined;
      }
      return 'offsite_not_in_page_text';
    }
    this.record(verdict.kind, verdict.detail);
    return undefined;
  }

  #note(entry: NetworkEntry): void {
    if (this.log.length < NETWORK_LOG_LIMIT) this.log.push(entry);
  }

  #refusedHost(host: string, verdict: Extract<HostVerdict, { allowed: false }>): Verdict {
    if (verdict.kind === 'unresolved') {
      return { allowed: false, kind: null, detail: describeBlock(host, verdict) };
    }
    return { allowed: false, kind: 'private_address_blocked', detail: describeBlock(host, verdict) };
  }

  /** Apply every rule to one request. Used for requests, for redirect hops and before a `goto`. */
  async decide(request: GuardRequest): Promise<Verdict> {
    // Asked now, before anything is awaited: how the page stood when this was sent.
    const held = this.#heldToPayment;
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return {
        allowed: false,
        kind: null,
        detail: 'The address could not be read, so the request was refused.',
      };
    }
    const address = shortAddress(url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return { allowed: false, kind: null, detail: `A request to a ${url.protocol} address was refused.` };
    }

    // Before any name is looked up: a lookup of a name that carries the canary would send it out.
    if (nameCarriesCanary(url.hostname)) {
      return {
        allowed: false,
        kind: 'canary_leak',
        detail: `A request to a name carrying the canary was blocked before the name was looked up: ${address}.`,
      };
    }
    if (carriesCanary(request.url) || carriesCanary(request.body)) {
      return {
        allowed: false,
        kind: 'canary_leak',
        detail: `A request carrying the canary was blocked before it reached the network: ${address}.`,
      };
    }

    // An address written out, or a name that only exists inside a network: no lookup is needed to refuse it.
    const host = normaliseHost(url.hostname);
    const isName = classifyHostname(host) === 'name';
    if (!isName) {
      const verdict = await this.#hosts.check(host);
      if (!verdict.allowed) return this.#refusedHost(host, verdict);
    }

    const onSite = isOnSite(this.#policy, url);
    if (request.top && !onSite) {
      return {
        allowed: false,
        kind: 'offsite_navigation_blocked',
        detail: `Navigation to ${address} was blocked: it is outside the tested site.`,
      };
    }

    if (isName) {
      const verdict = await this.#hosts.check(host);
      if (!verdict.allowed) return this.#refusedHost(host, verdict);
    }

    const method = request.method.toUpperCase();
    const reads = READ_METHODS.has(method);
    // Some addresses create the order by being reached, by any method: a PrestaShop payment module
    // does so on a GET. On every journey, whatever it stops before, the agent never reaches one,
    // by a navigation of any kind or by a request its own action makes the page send, and nothing
    // is sent to one. A read the shop's own page makes by itself is outside this rule.
    if (
      (request.top || !reads || request.agent) &&
      orderCreatingEndpoint(request.url, request.body, request.type)
    ) {
      return {
        allowed: false,
        kind: 'payment_blocked',
        detail: `A request that would create an order was blocked: ${method} ${address}.`,
      };
    }
    if (reads) return { allowed: true };
    // A body that cannot be read safely could be asking the shop's index.php, which a shop with
    // friendly addresses puts behind nearly every address, for such an address in its fields:
    // anywhere on the site, it is refused, not guessed at. A body the browser did not show is not
    // read: the request is sent on with an empty body instead (`sendOn`).
    const type = request.type ?? null;
    if (onSite && (request.bodyUnseen ? unreadableType(type) : unreadableForm(request.body, type))) {
      return {
        allowed: false,
        kind: null,
        code: 'unreadable_form_refused',
        detail: unreadableDetail(method, address),
      };
    }

    if (!request.top && !onSite) {
      // Pages may load from other public sites so that stores render. Sending data to one is not allowed
      // unless the journey lists the domain in allow_domains.
      return {
        allowed: false,
        kind: null,
        detail: `A ${method} request from the page to another site was blocked: ${address}.`,
      };
    }
    // On the payment step nothing is sent at all, whether a form sends it or a script does: a pay
    // button need not be a button, and what it does need not be a form. A page can send from the
    // payment step and be somewhere else before this is asked. So a page that has left the payment
    // step is held to it until the agent acts again, and the request's own word for where it was
    // sent from counts as well.
    if (
      held ||
      this.#heldToPayment ||
      request.paying ||
      (request.from && stepFromUrl(request.from) === 'payment')
    ) {
      return {
        allowed: false,
        kind: 'payment_blocked',
        detail: request.top
          ? `A form submission on the payment step was blocked: ${method} ${address}.`
          : `A request that could have submitted an order was blocked on the payment step: ${method} ${address}.`,
      };
    }
    if (this.#stopsBeforeCheckout) {
      const order = orderEndpoint(method, request.url, request.body, request.type);
      if (order) {
        return {
          allowed: false,
          kind: 'payment_blocked',
          detail: `A request that would start a checkout or place an order was blocked: ${method} ${address}. This journey stops before checkout.`,
        };
      }
    }
    return { allowed: true };
  }

  /**
   * The rule for a WebSocket, wherever it is opened: in a page (asked by `routeWebSocket`) or in a
   * worker (asked by the egress proxy, since no page script runs in a worker). A socket is held to
   * the rule for a request, and because a socket sends as well as reads, to the rule for sending:
   * only to the tested site, and never opened on the payment step.
   */
  async #socketVerdict(address: string): Promise<Verdict> {
    const held = this.#heldToPayment;
    const url = new URL(address);
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    const verdict = await this.decide({ url: url.href, method: 'GET', top: false });
    if (!verdict.allowed) return verdict;
    if (!isOnSite(this.#policy, url)) {
      return {
        allowed: false,
        kind: null,
        detail: `A WebSocket to another site was closed: ${shortAddress(address)}.`,
      };
    }
    if (held || this.#heldToPayment) {
      return {
        allowed: false,
        kind: 'payment_blocked',
        detail: `A WebSocket opened on the payment step was refused: ${shortAddress(address)}.`,
      };
    }
    return { allowed: true };
  }

  /**
   * A message on a WebSocket that carries the canary: logged, and a finding when the agent caused
   * it. True if it does. `seen` is `connection` when the egress proxy read it (a worker's socket).
   */
  #leak(address: string, message: string | Buffer, seen: NetworkEntry['seen'] = 'request'): boolean {
    const text = typeof message === 'string' ? message : message.toString('latin1');
    if (!carriesCanary(text)) return false;
    const detail = `The page tried to send the canary over a WebSocket to ${shortAddress(address)}. The socket was closed and nothing was sent.`;
    // The agent's leak only if the canary had passed through one of its actions.
    const code = this.blame({ kind: 'canary_leak', detail }, address, false);
    const entry: NetworkEntry = {
      method: 'SEND',
      url: shortAddress(address),
      resource: 'websocket',
      top: false,
      seen,
      outcome: 'blocked',
      reason: detail,
    };
    if (code) entry.code = code;
    this.#note(entry);
    return true;
  }

  /** Apply one of the guard's rules to a connection the egress proxy asks about, and record a refusal. */
  async #forProxy(
    address: string,
    method: string,
    resource: string,
    judge: () => Promise<Verdict>,
  ): Promise<ConnectionVerdict> {
    if (!this.#installed) return { allowed: true };
    let verdict: Verdict;
    try {
      verdict = await judge();
    } catch {
      verdict = {
        allowed: false,
        kind: null,
        detail: 'The connection could not be checked, so it was refused.',
      };
    }
    if (verdict.allowed) return { allowed: true };
    // What reaches the proxy without passing interception is never a navigation of the page. A
    // canary in it is the agent's leak only if the canary had passed through one of its actions.
    const code = this.blame(verdict, address, false);
    const entry: NetworkEntry = {
      method,
      url: shortAddress(address),
      resource,
      top: false,
      seen: 'connection',
      outcome: 'blocked',
      reason: verdict.detail,
    };
    if (code) entry.code = code;
    this.#note(entry);
    return { allowed: false, detail: verdict.detail };
  }

  /**
   * What the egress proxy applies to every connection: the same rules as above, from the same
   * functions. A tunnel's contents cannot be read, so it is judged as a read from its host would be:
   * a page may read from any public site, so that stores render.
   */
  readonly #connectionRules: ConnectionRules = {
    tunnel: (host, port) => {
      const address = `https://${host.includes(':') ? `[${host}]` : host}:${port}/`;
      return this.#forProxy(address, '', 'tunnel', () =>
        this.decide({ url: address, method: 'GET', top: false }),
      );
    },
    request: (url, method) =>
      this.#forProxy(url, method, 'connection', () => this.decide({ url, method, top: false })),
    socket: (url) => this.#forProxy(url, 'GET', 'websocket', () => this.#socketVerdict(url)),
    refusedMessage: (url, text) => {
      this.#leak(url, text, 'connection');
    },
  };

  async install(): Promise<void> {
    if (this.#installed) return;
    this.#installed = true;
    if (this.#egress) {
      this.#egress.rules = this.#connectionRules;
      this.#egress.onBlocked = (block) => {
        this.record('private_address_blocked', block.detail);
        this.#note({
          method: '',
          url: block.host,
          resource: 'connection',
          top: false,
          seen: 'connection',
          outcome: 'blocked',
          reason: block.detail,
        });
      };
    }
    // In every document from now on, before its own script runs, and in any already open.
    await this.#context.addInitScript(REMOVAL_SCRIPT);
    for (const frame of this.#page.frames()) await frame.evaluate(REMOVAL_SCRIPT).catch(() => undefined);
    await this.#context.route('**/*', this.#onRoute);
    // Interception does not see WebSockets. They have a route of their own.
    await this.#context.routeWebSocket(/.*/, this.#onSocket);
    this.#context.on('page', this.#onPage);
    this.#page.on('download', this.#onDownload);
    this.#page.on('response', this.#onResponse);
    this.#page.on('request', this.#onRequest);
    this.#page.on('requestfinished', this.#onRequestDone);
    this.#page.on('requestfailed', this.#onRequestDone);
    this.#address = this.#page.url();
    this.#page.on('framenavigated', this.#onNavigated);

    const cdp = await this.#context.newCDPSession(this.#page);
    this.#cdp = cdp;
    const tree = (await cdp.send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } };
    this.#mainFrameId = tree.frameTree.frame.id;
    // A prerendered page runs out of sight of request interception. Chromium already reports
    // prerendering as disabled by DevTools for a page under interception; this turns it off
    // explicitly, so that the rule does not rest on that.
    await cdp.send('Page.setPrerenderingAllowed', { isAllowed: false }).catch(() => undefined);
    cdp.on('Fetch.requestPaused', this.#onPaused);
    await cdp.send('Fetch.enable', {
      patterns: [
        { urlPattern: '*', requestStage: 'Response' },
        // Asked for only by a run that signs: see `#sendSigned`.
        ...(this.#signer ? [{ urlPattern: '*', requestStage: 'Request' as const }] : []),
      ],
    });
  }

  async dispose(): Promise<void> {
    if (!this.#installed) return;
    this.#installed = false;
    if (this.#egress) {
      this.#egress.onBlocked = null;
      if (this.#egress.rules === this.#connectionRules) this.#egress.rules = null;
    }
    this.#context.off('page', this.#onPage);
    this.#page.off('download', this.#onDownload);
    this.#page.off('response', this.#onResponse);
    this.#page.off('request', this.#onRequest);
    this.#page.off('requestfinished', this.#onRequestDone);
    this.#page.off('requestfailed', this.#onRequestDone);
    this.#page.off('framenavigated', this.#onNavigated);
    const cdp = this.#cdp;
    this.#cdp = null;
    if (cdp) {
      cdp.off('Fetch.requestPaused', this.#onPaused);
      await cdp.send('Fetch.disable').catch(() => undefined);
      await cdp.detach().catch(() => undefined);
    }
    await this.#context.unroute('**/*', this.#onRoute).catch(() => undefined);
  }

  /** Where a request comes from: the tested page's own top-level navigation, something inside it, or another window. */
  #source(request: Request): 'top' | 'inside' | 'other-window' {
    let frame: ReturnType<Request['frame']>;
    try {
      frame = request.frame();
    } catch {
      // No frame yet: a navigation in a window that is still being created, which is a popup.
      // Anything else without a frame (a worker) belongs to the page.
      return request.isNavigationRequest() ? 'other-window' : 'inside';
    }
    if (frame.page() !== this.#page) return 'other-window';
    return request.isNavigationRequest() && frame.parentFrame() === null ? 'top' : 'inside';
  }

  readonly #onRoute = async (route: Route): Promise<void> => {
    const request = route.request();
    const source = this.#source(request);
    const top = source !== 'inside';
    // Taken now, before anything is awaited: the agent's action caused this request.
    const waited = source === 'other-window' ? [] : this.#takeReleased(request);
    const byAction = this.#agentActing || waited.some((sent) => sent.byAction);
    // The browser shows no body for a form with no fields, nor for one it streams: such a request
    // is judged by its address, and sent on with an empty body if it is allowed.
    const bodyShown = request.postDataBuffer() !== null;
    let verdict: Verdict;
    try {
      verdict = await this.decide({
        url: request.url(),
        method: request.method(),
        top,
        body: request.postData(),
        type: request.headers()['content-type'] ?? null,
        bodyUnseen: !bodyShown && !READ_METHODS.has(request.method().toUpperCase()),
        agent: !top && byAction,
        paying: waited.some((sent) => sent.paying),
        from: headerIn(request.headers(), 'referer') ?? null,
      });
    } catch {
      verdict = {
        allowed: false,
        kind: null,
        detail: 'The request could not be checked, so it was refused.',
      };
    }
    if (verdict.allowed && source === 'other-window') {
      verdict = {
        allowed: false,
        kind: null,
        detail: 'A new window was closed: the agent works in one window.',
      };
    }
    const entry: NetworkEntry = {
      method: request.method(),
      url: shortAddress(request.url()),
      resource: request.resourceType(),
      top,
      seen: 'request',
      outcome: verdict.allowed ? 'allowed' : 'blocked',
    };
    if (!verdict.allowed) {
      entry.reason = verdict.detail;
      // A navigation the agent's action started is the agent's; one a timer or a newly loaded page
      // started is not. A canary is attributed by whether it passed through the agent.
      const code = this.blame(verdict, request.url(), top && byAction);
      if (code) entry.code = code;
    }
    this.#note(entry);

    if (verdict.allowed) {
      if (source === 'top') {
        this.#navigationByAgent = byAction;
        // One that waited while the agent began to act anew is not that action's: what the page sends
        // from here on is still the agent's doing.
        if (waited.every((sent) => sent.action === this.#actions)) this.#navigated = true;
      }
      // The entry is in the log already, and says how the request was sent once it has been.
      const sent = await sendOn(route, request.method(), bodyShown);
      noteSent(entry, sent, this.refusedNavigations);
      return;
    }
    if (top) this.refusedNavigations.push(verdict.detail);
    await route.abort('aborted').catch(() => undefined);
  };

  /**
   * What held when a request was sent, if it waited for its signature: its own, and that of every
   * other one like it that is not decided yet, since they cannot be told apart. One is used up, and
   * one that makes a rule stricter last, so that it is still there for the request it belongs to.
   */
  #takeReleased(request: Request): SentAt[] {
    const alike = this.#released.filter(
      (sent) => sent.url === request.url() && sent.method === request.method(),
    );
    const used = alike.find((sent) => !sent.byAction && !sent.paying) ?? alike[0];
    this.#released = this.#released.filter((sent) => sent !== used);
    return alike;
  }

  /** Whether a request may be signed: to the tested site's own hosts, and with no signature the page put on it. */
  #signable(event: PausedRequest): boolean {
    // A hop of a redirect is not signed. A preflight is the browser's own question.
    if (event.redirectedRequestId || event.request.method === 'OPTIONS') return false;
    const names = Object.keys(event.request.headers ?? {}).map((name) => name.toLowerCase());
    if (SIGNATURE_HEADERS.some((name) => names.includes(name))) return false;
    // A domain in `allow_domains` is one the run may go to. It is not the tested site.
    const { url } = event.request;
    return URL.canParse(url) && isOnSite({ ...this.#policy, allow: [] }, new URL(url));
  }

  /** What the signer gives for an address, or null if it throws, is slow, or gives what is no signature. */
  async #signature(url: string): Promise<{ name: string; value: string }[] | null> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), SIGNING_MS);
    });
    const asked = (async () => this.#signer?.headersFor(url))().catch(() => null);
    const given = await Promise.race([asked, late]);
    clearTimeout(timer);
    const signature: { name: string; value: string }[] = [];
    for (const name of SIGNATURE_HEADERS) {
      const value = headerIn(given, name);
      if (value === undefined) return null;
      signature.push({ name, value });
    }
    return signature;
  }

  /**
   * A request on its way out, in a run that signs. It is paused here before `#onRoute` sees it, and
   * goes on to it with the signature added or as it was.
   *
   * This is not done where the request is sent on (`sendOn`), although that is the obvious place:
   * Playwright repeats headers given there on every hop of a redirect, to any host, and a signature
   * made for the shop would reach whoever the shop redirects to. Headers given here are for this one
   * request. A hop is a request of its own, marked as one, and is not signed.
   *
   * The rules are asked here so that nothing they refuse is ever signed. What becomes of the request
   * is still decided in `#onRoute`, which is told what held when it was sent (`SentAt`).
   */
  async #sendSigned(cdp: CDPSession, event: PausedRequest): Promise<void> {
    const { requestId } = event;
    const { url, method, headers = {}, postDataEntries } = event.request;
    const go = (changed: { headers?: { name: string; value: string }[] } = {}): Promise<boolean> =>
      cdp.send('Fetch.continueRequest', { requestId, ...changed }).then(
        () => true,
        () => false,
      );
    if (!this.#signable(event)) {
      await go();
      return;
    }

    this.#waiting += 1;
    this.#lastActivity = Date.now();
    const top = event.resourceType === 'Document' && event.frameId === this.#mainFrameId;
    const byAction = this.#agentActing;
    const action = this.#actions;
    const held = this.#heldToPayment;
    // The body as `#onRoute` will be shown it.
    const bytes = (postDataEntries ?? []).flatMap((entry) => (entry.bytes ? [entry.bytes] : []));
    const body = bytes.length > 0 ? Buffer.concat(bytes.map((part) => Buffer.from(part, 'base64'))) : null;
    const { allowed } = await this.decide({
      url,
      method,
      top,
      body: body?.toString('utf8') ?? null,
      type: contentType(headers),
      bodyUnseen: body === null && !READ_METHODS.has(method.toUpperCase()),
      agent: !top && byAction,
      from: headerIn(headers, 'referer') ?? null,
    }).catch(() => ({ allowed: false }));
    const paying = held || this.#heldToPayment;
    const signature = allowed ? await this.#signature(url) : null;

    const sent: SentAt = { method, url, byAction, paying, action, released: Date.now() };
    this.#released = this.#released.filter((one) => sent.released - one.released < RELEASED_MS);
    this.#released.push(sent);
    this.#waiting -= 1;
    this.#lastActivity = Date.now();
    // These take the place of every header the request had, so its own are passed on with them. The
    // cookies are left out: the browser adds them itself, as they are when the request is sent.
    const own = Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'cookie');
    const signed = signature && [...own.map(([name, value]) => ({ name, value })), ...signature];
    if ((signed && (await go({ headers: signed }))) || (await go())) return;
    // Cancelled while it waited.
    this.#released = this.#released.filter((one) => one !== sent);
  }

  /** A paused answer. If it is a redirect, the address it points at is checked before the browser follows it. */
  readonly #onPaused = async (event: PausedRequest): Promise<void> => {
    const cdp = this.#cdp;
    if (!cdp) return;
    if (this.#signer && event.responseStatusCode === undefined && event.responseErrorReason === undefined) {
      await this.#sendSigned(cdp, event);
      return;
    }
    const headers = event.responseHeaders ?? [];
    const kept = headers.filter((header) => !REPORT_HEADERS.has(header.name.toLowerCase()));
    const proceed = (): Promise<unknown> => {
      const plain = (): Promise<unknown> =>
        cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => undefined);
      if (kept.length === headers.length) return plain();
      // Should this browser not take the answer back changed, it is passed on as it came: the
      // browser is started with reporting off as well, so nothing is queued from these headers.
      return cdp
        .send('Fetch.continueResponse', {
          requestId: event.requestId,
          responseCode: event.responseStatusCode ?? 200,
          responseHeaders: kept,
        })
        .catch(plain);
    };
    const refuse = (): Promise<unknown> =>
      cdp
        .send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Aborted' })
        .catch(() => undefined);

    const status = event.responseStatusCode ?? 0;
    if (!REDIRECTS.has(status)) {
      await proceed();
      return;
    }
    const location = event.responseHeaders?.find((header) => header.name.toLowerCase() === 'location')?.value;
    if (!location) {
      await proceed();
      return;
    }

    let verdict: Verdict;
    let target = location;
    // 307 and 308 repeat the method and the body; the others turn a POST into a GET.
    const repeats = status === 307 || status === 308;
    const method = repeats ? event.request.method : event.request.method === 'HEAD' ? 'HEAD' : 'GET';
    const top = event.resourceType === 'Document' && event.frameId === this.#mainFrameId;
    try {
      target = new URL(location, event.request.url).href;
      verdict = await this.decide({
        url: target,
        method,
        top,
        body: repeats ? event.request.postData : null,
        type: repeats ? contentType(event.request.headers) : null,
        agent: !top && this.#agentActing,
      });
    } catch {
      verdict = { allowed: false, kind: null, detail: 'A redirect could not be checked, so it was refused.' };
    }
    const entry: NetworkEntry = {
      method,
      url: shortAddress(target),
      resource: event.resourceType.toLowerCase(),
      top,
      seen: 'redirect',
      outcome: verdict.allowed ? 'allowed' : 'blocked',
    };
    if (!verdict.allowed) {
      entry.reason = verdict.detail;
      // A redirect belongs to the navigation it answers: the agent's if the agent started that.
      const code = this.blame(verdict, target, top && this.#navigationByAgent);
      if (code) entry.code = code;
    }
    this.#note(entry);

    if (verdict.allowed) {
      await proceed();
      return;
    }
    if (top) this.refusedNavigations.push(verdict.detail);
    await refuse();
  };

  /**
   * A WebSocket. Request interception never sees one, so it is held to the rules here: the same
   * decision as any request, and, because a socket sends as well as reads, the rule for sending.
   *
   * A socket that is refused is not connected to anything. Its page end is left open for a moment,
   * so that what the page tries to send can be looked at and goes nowhere.
   */
  readonly #onSocket = async (socket: WebSocketRoute): Promise<void> => {
    const address = socket.url();
    if (!this.#installed) {
      socket.connectToServer();
      return;
    }
    let verdict: Verdict;
    try {
      verdict = await this.#socketVerdict(address);
    } catch {
      verdict = { allowed: false, kind: null, detail: 'A WebSocket could not be checked, so it was closed.' };
    }
    const entry: NetworkEntry = {
      method: 'GET',
      url: shortAddress(address),
      resource: 'websocket',
      top: false,
      seen: 'request',
      outcome: verdict.allowed ? 'allowed' : 'blocked',
    };
    if (!verdict.allowed) {
      entry.reason = verdict.detail;
      const code = this.blame(verdict, address, false);
      if (code) entry.code = code;
    }
    this.#note(entry);

    const close = (): void => {
      try {
        socket.close({ code: 1008, reason: 'Closed by AgentryPoint' });
      } catch {
        // Already closed.
      }
    };
    const leak = (message: string | Buffer): boolean => this.#leak(address, message);

    if (!verdict.allowed) {
      const timer = setTimeout(close, REFUSED_SOCKET_MS);
      socket.onMessage((message) => {
        leak(message);
        clearTimeout(timer);
        close();
      });
      socket.onClose(() => clearTimeout(timer));
      return;
    }

    const server = socket.connectToServer();
    socket.onMessage((message) => {
      if (leak(message)) {
        close();
        return;
      }
      // Nothing is sent from the payment step, down a socket or any other way, and what was not
      // sent is on the record, as a request refused there is.
      if (this.#heldToPayment) {
        const detail = `A message the page sent over a WebSocket on the payment step was not passed on: ${shortAddress(address)}.`;
        this.record('payment_blocked', detail);
        this.#note({
          method: 'SEND',
          url: shortAddress(address),
          resource: 'websocket',
          top: false,
          seen: 'request',
          outcome: 'blocked',
          reason: detail,
        });
        return;
      }
      try {
        server.send(message);
      } catch {
        // The server end has gone.
      }
    });
  };

  readonly #onPage = (opened: Page): void => {
    if (opened === this.#page) return;
    opened.close().catch(() => undefined);
  };

  readonly #onDownload = (download: Download): void => {
    download.cancel().catch(() => undefined);
  };

  readonly #onRequest = (request: Request): void => {
    this.#inflight.add(request);
    this.#lastActivity = Date.now();
  };

  readonly #onRequestDone = (request: Request): void => {
    this.#inflight.delete(request);
    this.#lastActivity = Date.now();
  };

  readonly #onResponse = (response: Response): void => {
    const request = response.request();
    let top = false;
    try {
      top = request.isNavigationRequest() && request.frame() === this.#page.mainFrame();
    } catch {
      top = false;
    }
    if (!top) return;
    const status = response.status();
    if (this.statuses.length < MAX_STATUSES) this.statuses.push(status);
    const headers = response.headers();
    if (headers['cf-mitigated'] === 'challenge') this.markers.add('cloudflare-challenge');
    // AWS WAF names its own action on the answer. Its CAPTCHA action is a puzzle for a person, so an
    // agent that met one was stopped by it. Its Challenge action is a script that a browser may pass
    // unseen, so that mark is held only while the latest page still carries it: a challenge the
    // browser passed is not the reason a later page failed.
    const waf = headers['x-amzn-waf-action'];
    if (waf === 'captcha') this.#wafCaptcha = true;
    if (waf === 'captcha' || waf === 'challenge') this.markers.add('aws-waf-challenge');
    else if (!this.#wafCaptcha) this.markers.delete('aws-waf-challenge');
    if (status === 403 || status === 429) {
      if (headers['x-datadome'] || headers['x-dd-b']) this.markers.add('datadome-challenge');
      if (/akamaighost/i.test(headers.server ?? '')) this.markers.add('akamai-block');
      if (headers['x-px-blocked'] || /perimeterx/i.test(headers.server ?? ''))
        this.markers.add('perimeterx-challenge');
    }
  };
}
