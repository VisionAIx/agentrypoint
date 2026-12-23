/**
 * The sandbox's own hold on the page, for the time after the harness has come off. It is on the page
 * before the harness lets go and stays until the browser has gone, so the page is never free.
 *
 * It is shut, and lets nothing through at all, except while the order is being placed. Then it lets
 * the page send to the store's own origin, which is the one that declared itself a test store, and
 * nowhere else: no other site, no other port, no new window, no socket to another host. What could
 * place an order is let through once: a page that sends its order again places no second one.
 *
 * What a page asks for is seen in four places, as it is by the harness, because no one of them sees
 * everything: request interception sees the first address of each request, a DevTools session sees
 * the redirects, sockets have a route of their own, and the egress proxy sees every connection. The
 * proxy is asked only when a connection opens, so each time the gate shuts, all that is open is ended.
 */
import {
  type ConnectionVerdict,
  type EgressProxy,
  egressFor,
  orderCreatingEndpoint,
  orderEndpoint,
  shortAddress,
} from '@agentrypoint/harness';
import type { BrowserContext, CDPSession, Page, Request, Route, WebSocketRoute } from 'playwright';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
const MAX_NOTES = 20;
/** Files that a page is made of. One in a folder called "checkout" is still no order. */
const PAGE_FILE = /\.(?:m?js|css|map|woff2?|ttf|png|jpe?g|gif|svg|webp|avif|ico)$/i;
/** What a script puts in an address to make it look new each time: the time, or a random number. */
const MADE_NEW = /^(?:0?\.\d+|\d{10,})$/;
/** A random id, for the same purpose. */
const RANDOM_ID = /[\da-f]{8}-?(?:[\da-f]{4}-?){3}[\da-f]{12}/gi;

/**
 * Rules for pages the browser should load ahead of a visit. The browser fetches those by itself, out
 * of sight of request interception, so the rules are taken out of each page as they come. In a world
 * of its own, where the page's scripts cannot reach it.
 */
const NO_LOADING_AHEAD = `(() => {
  const remove = () => {
    for (const rules of document.querySelectorAll('script[type="speculationrules" i]')) rules.remove();
  };
  new MutationObserver(remove).observe(document, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['type'],
  });
  remove();
})()`;
/** The header that names a file of the same rules. */
const LOADING_AHEAD = 'speculation-rules';

/** Something the page tried to send while the order was being placed, and was not let. */
export interface HeldBack {
  why: 'another_origin' | 'sent_already' | 'another_window';
  method: string;
  /** Without its query string. Of another site only the origin: a page can put the card in a path. */
  address: string;
  /** The page itself was going there, not something in it. */
  navigation: boolean;
}

interface Paused {
  requestId: string;
  request: { url: string; method: string };
  resourceType: string;
  frameId: string;
  responseStatusCode?: number;
  responseHeaders?: { name: string; value: string }[];
}

/**
 * An address without its fragment, and without what only makes it look like a new one. A random id does
 * that to a write. A read keeps it: a page may read about two things, each under an id of its own.
 */
function plainAddress(method: string, address: string): string {
  const url = new URL(address);
  url.hash = '';
  for (const [name, value] of [...url.searchParams]) if (MADE_NEW.test(value)) url.searchParams.delete(name);
  return READS.has(method) ? url.href : url.href.replace(RANDOM_ID, '');
}

/** What a write holds, without the line between a form's parts: the browser makes that up anew each time. */
function plainBody(request: Request, body: Buffer | null): string {
  const text = body?.toString('latin1') ?? '';
  const between = /^multipart\/[^;]*;.*?boundary="?([^";]+)/i.exec(
    request.headers()['content-type'] ?? '',
  )?.[1];
  return between ? text.replaceAll(between, '') : text;
}

/** An address as the report gives it. */
function reported(address: string, own: boolean): string {
  if (own) return shortAddress(address);
  try {
    const { protocol, host } = new URL(address);
    return host ? `${protocol}//${host}` : protocol;
  } catch {
    return 'an address that cannot be read';
  }
}

/** One request, as it is known again. */
const whatGoes = (method: string, address: string, body = ''): string =>
  `${method} ${plainAddress(method, address)}\n${body}`;

/** The method a redirect is followed with. A 307 or a 308 sends the same thing again. */
function methodAfter(status: number, method: string): string {
  if (status === 303) return method === 'HEAD' ? method : 'GET';
  return status <= 302 && method === 'POST' ? 'GET' : method;
}

export class PageGate {
  readonly #page: Page;
  readonly #context: BrowserContext;
  readonly #origin: string;
  #egress: EgressProxy | null = null;
  #open = false;
  #mainFrameId = '';
  /** The paths the page's own order form is sent to. */
  #formPaths = new Set<string>();
  /** What may go once and has gone: each write, each address gone to and each read of an order address. */
  readonly #gone = new Set<string>();
  /** Every address that was sent a write. */
  readonly #writtenTo = new Set<string>();
  /** A redirect has made the browser send a write on. That may happen once. */
  #sentOn = false;
  /** What was let through and has not ended. True for what the store must answer before anything is believed. */
  readonly #under = new Map<Request, boolean>();
  #answeredAt = 0;
  /** What was held back while the gate was open, in order. */
  readonly heldBack: HeldBack[] = [];
  /** Something, by whatever method, was let through to the store. */
  sent = false;

  constructor(page: Page, origin: string) {
    this.#page = page;
    this.#context = page.context();
    this.#origin = origin;
  }

  /** Put the gate on the page, shut. Rejects if any part of it cannot be put on. */
  async install(): Promise<void> {
    const egress = egressFor(this.#context);
    if (!egress) throw new Error('the browser has no egress proxy');
    this.#egress = egress;
    const own = new URL(this.#origin);
    const host = own.hostname.replace(/^\[|\]$/g, '');
    const port = Number(own.port || (own.protocol === 'https:' ? 443 : 80));
    const verdict = (allowed: boolean): ConnectionVerdict => {
      if (!allowed || !this.#open) {
        return {
          allowed: false,
          detail: 'Refused: only the test store is spoken to while an order is placed.',
        };
      }
      // What goes over a connection cannot always be read, so an open one counts as something sent.
      this.sent = true;
      return { allowed: true };
    };
    egress.rules = {
      name: (toHost, toPort) => this.#open && toHost === host && toPort === port,
      tunnel: async (toHost, toPort) => verdict(toHost === host && toPort === port),
      request: async (url) => verdict(this.#isOwn(url)),
      socket: async (url) => verdict(this.#isOwn(url)),
      refusedMessage: () => undefined,
    };
    egress.endConnections();
    // The handler put on last is asked first, and these never pass a request on to the ones before.
    await this.#context.route('**/*', this.#onRoute);
    await this.#context.routeWebSocket(/.*/, this.#onSocket);
    this.#context.on('page', (opened) => {
      if (opened !== this.#page) opened.close().catch(() => undefined);
    });
    this.#context.on('request', this.#onRequest);
    this.#context.on('response', (response) => this.#onEnded(response.request(), true));
    this.#context.on('requestfinished', (request) => this.#onEnded(request, false));
    this.#context.on('requestfailed', (request) => this.#onEnded(request, false));
    const cdp = await this.#context.newCDPSession(this.#page);
    const tree = (await cdp.send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } };
    this.#mainFrameId = tree.frameTree.frame.id;
    await cdp.send('Page.enable');
    await cdp.send('Page.setPrerenderingAllowed', { isAllowed: false });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: NO_LOADING_AHEAD,
      worldName: 'agentrypoint-gate',
      runImmediately: true,
    });
    cdp.on('Fetch.requestPaused', (event) => void this.#onAnswer(cdp, event as Paused));
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Response' }] });
  }

  /** Let the page send to the store. `formAddresses` is where its order form goes. */
  open(formAddresses: readonly string[]): void {
    this.#formPaths = new Set(formAddresses.map((address) => new URL(address).pathname));
    this.#open = true;
  }

  shut(): void {
    this.#open = false;
    this.#egress?.endConnections();
  }

  /** The page tried to go to another origin while the order was being placed. */
  get turnedAway(): boolean {
    return this.heldBack.some((held) => held.why === 'another_origin' && held.navigation);
  }

  /** The store has not answered everything that could have placed an order. */
  get unanswered(): boolean {
    return [...this.#under.values()].includes(true);
  }

  /** How long ago the store gave the last of those answers, in milliseconds. Zero while one is due. */
  get answeredFor(): number {
    return this.unanswered ? 0 : performance.now() - this.#answeredAt;
  }

  #isOwn(address: string): boolean {
    try {
      // A socket's origin is written with its own scheme.
      return new URL(address.replace(/^ws(s?):/i, 'http$1:')).origin === this.#origin;
    } catch {
      return false;
    }
  }

  /** An address where a read could place an order too: where the form goes, or one that names an order or a payment. */
  #isOrderAddress(address: string): boolean {
    const { pathname } = new URL(address);
    if (this.#formPaths.has(pathname)) return true;
    if (PAGE_FILE.test(pathname)) return false;
    return orderCreatingEndpoint(address) !== null || orderEndpoint('POST', address) !== null;
  }

  /** Whether this may go: true the first time, and never again. */
  #goesOnce(method: string, address: string, body?: string): boolean {
    const what = whatGoes(method, address, body);
    if (this.#gone.has(what)) return false;
    this.#gone.add(what);
    return true;
  }

  #note(why: HeldBack['why'], method: string, url: string, navigation: boolean): void {
    if (!this.#open || this.heldBack.length >= MAX_NOTES) return;
    this.heldBack.push({ why, method, address: reported(url, this.#isOwn(url)), navigation });
  }

  /** Whether a request comes from the page, or a frame of the store's in it. `top` is the page going somewhere. */
  #from(request: Request): { ours: boolean; top: boolean } {
    try {
      const frame = request.frame();
      if (frame.page() !== this.#page) return { ours: false, top: false };
      if (frame === this.#page.mainFrame()) return { ours: true, top: request.isNavigationRequest() };
      return { ours: request.isNavigationRequest() || this.#isOwn(frame.url()), top: false };
    } catch {
      // No frame: a window that is still being made, or something that is not the page's.
      return { ours: false, top: false };
    }
  }

  readonly #onRoute = async (route: Route): Promise<void> => {
    const refuse = (): Promise<void> => route.abort('aborted').catch(() => undefined);
    const request = route.request();
    if (!this.#open) return refuse();
    const method = request.method().toUpperCase();
    const url = request.url();
    const { ours, top } = this.#from(request);
    if (!ours) {
      this.#note('another_window', method, url, false);
      return refuse();
    }
    if (!this.#isOwn(url)) {
      this.#note('another_origin', method, url, top);
      return refuse();
    }

    const writes = !READS.has(method);
    const once = writes || request.isNavigationRequest() || this.#isOrderAddress(url);
    const body = writes ? request.postDataBuffer() : null;
    if (once) {
      if (!this.#goesOnce(method, url, plainBody(request, body))) {
        this.#note('sent_already', method, url, top);
        return refuse();
      }
      // A browser sends a request again by itself when a connection that was used before closes with no
      // answer. On a new connection it does not, so this one gets a new one, if nothing is lost by it.
      if (this.#under.size === 0) this.#egress?.endConnections();
    }
    if (writes) this.#writtenTo.add(plainAddress(method, url));
    this.sent = true;
    this.#under.set(request, once);
    // A body the browser does not show is not sent: the store gets what was looked at.
    return route.continue(writes && body === null ? { postData: '' } : {}).catch(() => {
      this.#onEnded(request, false);
      return refuse();
    });
  };

  /** A redirect that was let through makes a new request, which is not routed. */
  readonly #onRequest = (request: Request): void => {
    if (this.#open && request.redirectedFrom()) this.#under.set(request, true);
  };

  /** A read is answered when its answer begins: one that goes on for ever, as a feed does, is no order. */
  #onEnded(request: Request, begun: boolean): void {
    if (begun && !READS.has(request.method().toUpperCase())) return;
    if (this.#under.get(request)) this.#answeredAt = performance.now();
    if (begun && this.#under.has(request)) this.#under.set(request, false);
    else this.#under.delete(request);
  }

  /** Why a redirect may not be followed, or null when it may. */
  #redirectProblem(status: number, event: Paused, target: string): HeldBack['why'] | null {
    if (!this.#open || !this.#isOwn(target)) return 'another_origin';
    const method = methodAfter(status, event.request.method.toUpperCase());
    if (READS.has(method)) {
      const goes = event.resourceType === 'Document';
      if (!goes && !this.#isOrderAddress(target)) return null;
      if (!this.#goesOnce(method, target)) return 'sent_already';
      // A script that sent the order is often answered with the address of the page about it, and goes
      // there next. What it was sent on to does not count as having gone there.
      if (!goes && !READS.has(event.request.method.toUpperCase()))
        this.#gone.delete(whatGoes(method, target));
      return null;
    }
    const address = plainAddress(method, target);
    if (this.#sentOn || this.#writtenTo.has(address)) return 'sent_already';
    this.#sentOn = true;
    this.#writtenTo.add(address);
    return null;
  }

  /** An answer on its way in. If it sends the browser on to where it may not go, the browser does not go. */
  async #onAnswer(cdp: CDPSession, event: Paused): Promise<void> {
    const { requestId, responseHeaders = [] } = event;
    const status = event.responseStatusCode ?? 0;
    const location = responseHeaders.find((header) => header.name.toLowerCase() === 'location')?.value;
    if (status >= 300 && status < 400 && location !== undefined) {
      let target = location;
      try {
        target = new URL(location, event.request.url).href;
      } catch {
        // Not an address: it is not the store's either.
      }
      const why = this.#redirectProblem(status, event, target);
      if (why) {
        const top = event.resourceType === 'Document' && event.frameId === this.#mainFrameId;
        this.#note(why, event.request.method, target, top);
        await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => undefined);
        return;
      }
    }
    const kept = responseHeaders.filter((header) => header.name.toLowerCase() !== LOADING_AHEAD);
    if (kept.length < responseHeaders.length) {
      const answer = { requestId, responseCode: status, responseHeaders: kept };
      await cdp.send('Fetch.continueResponse', answer).catch(() => undefined);
      return;
    }
    await cdp.send('Fetch.continueRequest', { requestId }).catch(() => undefined);
  }

  readonly #onSocket = (socket: WebSocketRoute): void => {
    if (!this.#open || !this.#isOwn(socket.url())) {
      this.#note('another_origin', 'GET', socket.url(), false);
      socket.close({ code: 1008, reason: 'Closed by AgentryPoint' }).catch(() => undefined);
      return;
    }
    this.sent = true;
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      if (this.#open) server.send(message);
    });
  };
}
