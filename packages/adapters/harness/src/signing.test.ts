/**
 * Signing a run's own requests, in a real browser.
 *
 * Three things have to hold at once: every request to the tested site carries the signature made for
 * it, no other host ever sees one, and nothing else about a run is different. The hosts here are
 * made-up names that a stand-in for the name lookup points at this machine.
 */
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentRef, Journey, ScriptedAction } from '@agentrypoint/spec';
import { type Browser, chromium } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { Guard } from './guard.ts';
import {
  bindEgress,
  createAdapter,
  type EgressProxy,
  egressLaunchOptions,
  HostChecker,
  type HostVerdict,
  type NetworkEntry,
  networkLog,
  type RequestSigner,
  startEgressProxy,
} from './index.ts';

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 });

const NAMES = ['signature-agent', 'signature-input', 'signature'];

interface Received {
  host: string;
  method: string;
  path: string;
  body: string;
  headers: IncomingHttpHeaders;
  at: number;
}

/**
 * Every name is this machine. A name that begins `slow.` takes as long to look up as the test
 * likes: until it has been told that `the-name-is-known`.
 */
class Loopback extends HostChecker {
  override async check(hostname = ''): Promise<HostVerdict> {
    if (hostname.startsWith('slow.')) await heard('the-name-is-known');
    return { allowed: true, addresses: ['127.0.0.1'] };
  }
}

let server: Server;
let port: number;
let proxy: EgressProxy;
let browser: Browser;
let received: Received[] = [];
/** What `www.shop.example`'s home page holds in this test. */
let page = '';
/**
 * Answers to `/when/<something>`, which the shop keeps back until the test says that it has happened
 * (`tell`). A page that asks hears of something only the test can see, such as a request that is
 * waiting for its signature, and can do the next thing after it and not after so many milliseconds.
 */
const keptBack = new Map<string, (() => void)[]>();
const told = new Set<string>();
const tell = (what: string): void => {
  told.add(what);
  for (const answer of keptBack.get(what) ?? []) answer();
  keptBack.delete(what);
};
/** The same for the test's own side: over once the test has been told of it. */
const heard = (what: string): Promise<void> =>
  told.has(what)
    ? Promise.resolve()
    : new Promise((over) => keptBack.set(what, [...(keptBack.get(what) ?? []), over]));

beforeAll(async () => {
  server = createServer((message, reply) => {
    const chunks: Buffer[] = [];
    message.on('data', (chunk: Buffer) => chunks.push(chunk));
    message.on('end', () => {
      const path = message.url ?? '/';
      received.push({
        host: (message.headers.host ?? '').replace(/:\d+$/, ''),
        method: message.method ?? '',
        path,
        body: Buffer.concat(chunks).toString('latin1'),
        headers: message.headers,
        at: performance.now(),
      });
      const moved = (status: number, location: string) => reply.writeHead(status, { location }).end();
      if (path === '/to-other') return moved(302, `http://cdn.other.example:${port}/landed`);
      if (path === '/to-own') return moved(302, '/landed-here');
      if (path === '/again') return moved(307, '/landed-again');
      // An answer that leaves the page as it is, so what it does next can still be seen.
      if (path === '/nothing') return reply.writeHead(204).end();
      // A page says that something has happened, for whatever waits to hear of it.
      if (path.startsWith('/tell/')) tell(path.slice('/tell/'.length));
      if (path.startsWith('/when/')) {
        const what = path.slice('/when/'.length);
        const answer = (): void => void reply.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
        if (told.has(what)) answer();
        else keptBack.set(what, [...(keptBack.get(what) ?? []), answer]);
        return;
      }
      if (path === '/worker.js') {
        return reply.writeHead(200, { 'content-type': 'text/javascript' }).end("fetch('/from-worker');");
      }
      if (path === '/') {
        reply.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'set-cookie': ['seen=1; Path=/', 'hidden=2; Path=/; HttpOnly'],
        });
        return reply.end(`<!doctype html><title>Shop</title><main><h1>Shop</h1>${page}</main>`);
      }
      if (path === '/next') {
        return reply
          .writeHead(200, { 'content-type': 'text/html' })
          .end('<!doctype html><title>Next</title><main><h1>Next</h1></main>');
      }
      // Any site may read these, as an API of the shop's or a CDN would let it.
      reply.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*' }).end('ok');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  proxy = await startEgressProxy({
    allowLocalhost: true,
    hosts: new Loopback({ allowLocalhost: true }),
  });
  browser = await chromium.launch(egressLaunchOptions(proxy));
});

afterAll(async () => {
  await browser?.close();
  await proxy?.close();
  server?.closeAllConnections();
  await new Promise((done) => server?.close(done));
});

beforeEach(() => {
  received = [];
  page = '<a href="/next">Next</a>';
  keptBack.clear();
  told.clear();
});

const url = (host: string, path = '/'): string => `http://${host}:${port}${path}`;

/** Signs with words that say what was signed, and keeps a list of what it was asked for. */
function signer(): RequestSigner & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async headersFor(address) {
      asked.push(address);
      return {
        'Signature-Agent': '"https://agent.example"',
        'Signature-Input': 'sig1=()',
        Signature: `for ${address}`,
      };
    },
  };
}

interface Run {
  log: NetworkEntry[];
  findings: string[];
  outcomes: string[];
  received: Received[];
  /** What the servers had been asked for by the end of each step. */
  after: string[][];
}

/** Open the shop, take the steps, and give back what the servers got and what the run recorded. */
async function run(
  options: {
    signer?: RequestSigner;
    script?: ScriptedAction[];
    journey?: Partial<Journey>;
    until?: () => boolean;
  } = {},
): Promise<Run> {
  const from = received.length;
  const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
  bindEgress(context, proxy);
  try {
    const tab = await context.newPage();
    const script = options.script ?? [{ click: 'Next' }];
    const agent: AgentRef = { harness: 'scripted', script };
    const journey: Journey = {
      name: 'signed',
      site: url('www.shop.example'),
      goal: 'Look round the shop.',
      stop_before: null,
      runs: 1,
      agents: [agent],
      success: [{ url_contains: '/' }],
      limits: { max_steps: 10, timeout_seconds: 60 },
      allow_domains: [],
      mode: 'standard',
      ...options.journey,
    };
    const adapter = createAdapter('scripted');
    await adapter.start(journey, {
      page: tab,
      journey,
      agent,
      model: null,
      runDir: '',
      allowLocalhost: true,
      ...(options.signer ? { signer: options.signer } : {}),
    });
    if (options.until) await expect.poll(options.until, { timeout: 20_000, interval: 10 }).toBe(true);
    const outcomes: string[] = [];
    const after: string[][] = [];
    for (const _ of script) {
      outcomes.push((await adapter.step()).record.outcome);
      after.push(received.slice(from).map((entry) => entry.path));
    }
    const { findings } = await adapter.evidence();
    await adapter.stop();
    return {
      log: networkLog(adapter),
      findings: findings.map((finding) => `${finding.kind} ${finding.detail}`),
      outcomes,
      received: received.slice(from),
      after,
    };
  } finally {
    await context.close();
  }
}

const find = (from: Received[], path: string): Received => {
  const found = from.filter((entry) => entry.path === path);
  expect(found, path).toHaveLength(1);
  return found[0] as Received;
};
const isSigned = (entry: Received): boolean => NAMES.some((name) => entry.headers[name] !== undefined);
const got =
  (...paths: string[]) =>
  () =>
    paths.every((path) => received.some((entry) => entry.path === path));

/** A page that asks for things in every way a shop's page does. */
const busyPage = (): string => `<a href="/next">Next</a>
<img src="/picture.png"><img src="${url('img.shop.example', '/picture-2.png')}">
<img src="${url('cdn.other.example', '/theirs.png')}">
<img src="/to-other"><img src="/to-own">
<form method="post" action="/empty"><button>Send nothing</button></form>
<script>
fetch('/read?x=1');
fetch('/json', { method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json', 'x-shop': 'yes' } });
const form = new FormData(); form.set('q', 'é'); form.set('f', new Blob(['file text']), 'f.txt');
fetch('/form', { method: 'POST', body: form });
fetch('/again', { method: 'POST', body: 'sent twice' });
fetch('${url('api.shop.example', '/api')}').then((r) => r.text()).then((t) => fetch('/api-said-' + t));
fetch('${url('api.shop.example', '/api-post')}', { method: 'POST', body: 'p' }).then((r) => r.text()).then((t) => fetch('/api-post-said-' + t));
fetch('${url('cdn.other.example', '/their-api')}').then((r) => r.text()).then((t) => fetch('/their-api-said-' + t));
fetch('${url('api.shop.example', '/api-asks-first')}', { headers: { 'x-shop': 'yes' } }).then((r) => r.text()).then((t) => fetch('/api-asked-' + t));
fetch('/no-cookies', { credentials: 'omit' });
new Worker('/worker.js');
</script>`;
const BUSY = [
  '/picture.png',
  '/picture-2.png',
  '/read?x=1',
  '/json',
  '/form',
  '/again',
  '/api',
  '/api-post',
  '/api-said-ok',
  '/api-post-said-ok',
  '/their-api-said-ok',
  '/api-asks-first',
  '/api-asked-ok',
  '/no-cookies',
  '/worker.js',
  '/from-worker',
];
/** What a redirect led to, and what another site was asked for. */
const NOT_SIGNED = ['/landed', '/landed-here', '/landed-again', '/theirs.png', '/their-api'];

describe('a run that signs its requests', () => {
  test("each request to the site's own hosts is signed for its own address, and no other host sees a signature", async () => {
    page = busyPage();
    const own = signer();
    const { received: all } = await run({ signer: own, until: got(...BUSY, ...NOT_SIGNED) });
    for (const path of ['/', '/to-other', '/to-own', '/next', ...BUSY]) {
      const entry = find(all, path);
      expect(entry.host, path).toMatch(/\.shop\.example$/);
      expect(NAMES.map((name) => entry.headers[name])).toEqual([
        '"https://agent.example"',
        'sig1=()',
        `for ${url(entry.host, path)}`,
      ]);
    }
    // A redirect is followed without one, wherever it leads: a signature names the host it is for.
    for (const path of NOT_SIGNED) expect(isSigned(find(all, path)), path).toBe(false);
    expect(all.filter((entry) => entry.host === 'cdn.other.example').some(isSigned)).toBe(false);
    expect(own.asked.every((address) => new URL(address).hostname.endsWith('.shop.example'))).toBe(true);
  });

  test('nothing else is different: what the shop receives, and what the run records', async () => {
    page = busyPage();
    const options = { script: [{ click: 'Send nothing' }], until: got(...BUSY, ...NOT_SIGNED) };
    const plain = await run(options);
    received = [];
    const signed = await run({ ...options, signer: signer() });

    /** One line for each request, without the signature and what differs from one run to the next. */
    const lines = (from: Received[]): string[] =>
      from
        .map(({ host, method, path, body, headers }) => {
          const kept = Object.entries(headers)
            .filter(([name]) => !NAMES.includes(name))
            .sort(([a], [b]) => a.localeCompare(b));
          return JSON.stringify([host, method, path, body, kept]).replace(
            /-{4,}WebKitFormBoundary\w+/g,
            'BOUNDARY',
          );
        })
        .sort();
    expect(lines(signed.received)).toEqual(lines(plain.received));
    expect(find(signed.received, '/read?x=1').headers.cookie).toBe('seen=1; hidden=2');
    expect(find(signed.received, '/no-cookies').headers.cookie).toBeUndefined();
    expect(find(signed.received, '/form').body).toContain('file text');

    const logged = ({ log }: Run): string[] => log.map((entry) => JSON.stringify(entry)).sort();
    expect(logged(signed)).toEqual(logged(plain));
    expect(logged(signed).some((entry) => entry.includes('body_sent_empty'))).toBe(true);
    expect(signed.findings).toEqual(plain.findings);
    expect(signed.outcomes).toEqual(plain.outcomes);
  });

  test('a domain the journey allows is not the tested site, so it gets no signature', async () => {
    page = `<script>
fetch('${url('partner.example', '/post')}', { method: 'POST', body: 'x', mode: 'no-cors' });
fetch('/read');</script><a href="${url('partner.example', '/next')}">Partner</a>`;
    const own = signer();
    const { received: all, outcomes } = await run({
      signer: own,
      script: [{ click: 'Partner' }],
      journey: { allow_domains: ['partner.example'] },
      until: got('/post', '/read'),
    });
    expect(outcomes).toEqual(['ok']);
    expect(isSigned(find(all, '/read'))).toBe(true);
    expect(all.filter((entry) => entry.host === 'partner.example').map((entry) => entry.path)).toEqual([
      '/post',
      '/next',
    ]);
    expect(all.filter((entry) => entry.host === 'partner.example').some(isSigned)).toBe(false);
  });

  test('a request the rules refuse is refused as before, and none is signed for it', async () => {
    page = `<script>
fetch('/?wc-ajax=checkout', { method: 'POST', body: 'a=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } }).catch(() => fetch('/refused'));
</script><a href="/next">Next</a>`;
    const own = signer();
    const { received: all, log } = await run({
      signer: own,
      journey: { stop_before: 'checkout' },
      until: got('/refused'),
    });
    expect(all.filter((entry) => entry.method === 'POST')).toEqual([]);
    expect(log.filter((entry) => entry.outcome === 'blocked').map((entry) => entry.method)).toEqual(['POST']);
    expect(own.asked.filter((address) => address.includes('wc-ajax'))).toEqual([]);
  });

  test("a request that already carries a signature of the page's own is left as the page sent it", async () => {
    page = `<script>fetch('/theirs', { headers: { signature: 'the page made this' } }); fetch('/ours');</script><a href="/next">Next</a>`;
    const { received: all } = await run({ signer: signer(), until: got('/theirs', '/ours') });
    const theirs = find(all, '/theirs');
    expect(NAMES.map((name) => theirs.headers[name])).toEqual([undefined, undefined, 'the page made this']);
    expect(isSigned(find(all, '/ours'))).toBe(true);
  });
});

describe('a signer that does not work', () => {
  const good = { 'Signature-Agent': '"https://agent.example"', 'Signature-Input': 'sig1=()', Signature: 'x' };
  const broken: [string, RequestSigner['headersFor']][] = [
    [
      'throws',
      () => {
        throw new Error('no key');
      },
    ],
    ['rejects', () => Promise.reject(new Error('no key'))],
    ['gives nothing', async () => undefined as unknown as Record<string, string>],
    ['gives only a part', async () => ({ Signature: 'x' })],
    ['gives what is no header value', async () => ({ ...good, Signature: 'a\r\nx-more: b' })],
  ];
  test.each(broken)(
    'one that %s leaves the request unsigned, and the run goes on',
    async (_what, headersFor) => {
      const { received: all, outcomes } = await run({ signer: { headersFor } });
      expect(outcomes).toEqual(['ok']);
      expect(all.map((entry) => entry.path)).toEqual(['/', '/next']);
      expect(all.some(isSigned)).toBe(false);
      expect(all.some((entry) => 'x-more' in entry.headers)).toBe(false);
    },
  );

  test('one that never answers holds a request up for a quarter of a second, and no longer', async () => {
    const times: number[] = [];
    const never = {
      headersFor: () => {
        times.push(performance.now());
        return new Promise<never>(() => undefined);
      },
    };
    const { received: all, outcomes } = await run({ signer: never });
    expect(outcomes).toEqual(['ok']);
    expect(all.some(isSigned)).toBe(false);
    expect(times).toHaveLength(2);
    for (const [index, entry] of all.entries()) {
      const held = entry.at - (times[index] ?? 0);
      expect(held).toBeGreaterThan(200);
      expect(held).toBeLessThan(2000);
    }
  });

  test('one that adds more than a signature has the rest left out', async () => {
    const own = async () => ({ ...good, Cookie: 'stolen=1', Host: 'other.example', 'X-More': 'b' });
    const { received: all } = await run({ signer: { headersFor: own } });
    for (const entry of all) {
      expect(isSigned(entry)).toBe(true);
      expect(entry.host).toBe('www.shop.example');
      expect(entry.headers['x-more']).toBeUndefined();
      expect(entry.headers.cookie ?? '').not.toContain('stolen');
    }
  });
});

/**
 * Some rules depend on the moment: whether the agent is acting, and whether the page is the payment
 * step. A request that waits for its signature is held to both, the moment it was sent and the moment
 * it goes. So what is refused in a run that signs nothing is refused however slow the signer is. With
 * one that answers, which takes about a millisecond, everything goes the same way. With one that does
 * not, a request can also be refused for what became true while it waited: never the other way round.
 */
describe.each<[string, boolean, () => (RequestSigner & { asked: string[] }) | undefined]>([
  ['nothing signs', false, () => undefined],
  ['the signer answers at once', false, signer],
  [
    'the signer never answers',
    true,
    () => {
      const asked: string[] = [];
      return { asked, headersFor: (address) => new Promise<never>(() => asked.push(address)) };
    },
  ],
])('what the rules make of a request when %s', (_what, waits, make) => {
  const ORDER = '/module/ps_cashondelivery/validation';
  const quietly = (path: string): string => `fetch('${path}').catch(() => 0)`;
  const button = (script: string): string => `<button type="button" onclick="${script}">Go on</button>`;
  const later = (ms: number, script: string): string => `setTimeout(() => { ${script} }, ${ms})`;
  /**
   * In `ms` by the page's own clock, whatever its timers do. A step waits a quarter of a second for
   * the page to do something, and on GitHub's macOS runners a page's timer is up to 150 ms late: a
   * request meant for inside that wait then comes after it, and the test says nothing about the
   * engine. So the timer only hands over, and the page counts the time itself.
   */
  const exactly = (ms: number, script: string): string =>
    `{ const from = performance.now(); setTimeout(() => { while (performance.now() - from < ${ms}); ${script} }); }`;
  const blocked = (from: Run): string[] =>
    from.log
      .filter((entry) => entry.outcome === 'blocked')
      .map((entry) => `${entry.method} ${new URL(entry.url).pathname}`);
  /** Press the page's button, once the page has asked for `first` if that is given. */
  const press = async (first?: string): Promise<Run> => {
    const own = make();
    const asked = (): boolean =>
      (own?.asked ?? received.map((entry) => entry.path)).some((address) => address.endsWith(first ?? ''));
    const done = await run({
      script: [{ click: 'Go on' }],
      ...(own ? { signer: own } : {}),
      ...(first ? { until: asked } : {}),
    });
    return done;
  };

  test("the agent's action sent it, and the action is over soon after", async () => {
    page = button(exactly(200, quietly(ORDER)));
    const done = await press();
    expect(blocked(done)).toEqual([`GET ${ORDER}`]);
    expect(done.findings).toHaveLength(1);
  });

  test('the page sent it itself, just before the agent acted', async () => {
    page = `<script>${later(1500, quietly(ORDER))}</script>${button('void 0')}`;
    const done = await press(ORDER);
    expect(blocked(done)).toEqual(waits ? [`GET ${ORDER}`] : []);
    expect(done.received.map((entry) => entry.path).includes(ORDER)).toBe(!waits);
  });

  test('it was sent from the payment step, and the page has moved on', async () => {
    page = button(
      `history.pushState(0, '', '/checkout/payment'); ${later(60, "fetch('/save', { method: 'POST', body: 'a=1' }).catch(() => 0)")}; ${later(120, "history.pushState(0, '', '/done')")}`,
    );
    const done = await press();
    expect(blocked(done)).toEqual(['POST /save']);
    expect(done.received.map((entry) => entry.path)).not.toContain('/save');
  });

  /** A request that changes something at the shop, sent as `init` says and to `to`. */
  const write = (init = '', to = '/save'): string =>
    `fetch('${to}', { method: 'POST', body: 'a=1'${init} }).catch(() => 0)`;

  // Nothing in these waits. By the time anyone looks at the request the page's address has moved on.
  // The request says where it was sent from, unless the page has it say nothing, or its origin
  // alone, or something else: then what is left is that the page was on the payment step a moment ago.
  test.each<[string, () => string]>([
    ['as any page sends one', () => write()],
    ['saying nothing of where it was sent from', () => write(", referrerPolicy: 'no-referrer'")],
    ['saying its origin alone', () => write(", referrerPolicy: 'origin'")],
    ['saying it was sent from another page', () => write(", referrer: '/done'")],
    [
      'to another host of the shop, which is told the origin alone',
      () => write('', url('api.shop.example', '/save')),
    ],
  ])('it was sent from the payment step, which the page left in the same breath, %s', async (_how, send) => {
    page = button(
      `history.pushState(0, '', '/checkout/payment'); ${send()}; history.pushState(0, '', '/done')`,
    );
    const done = await press();
    expect(blocked(done)).toEqual(['POST /save']);
    expect(done.received.map((entry) => entry.path)).not.toContain('/save');
    expect(done.findings.map((finding) => finding.split(' ')[0])).toEqual(['payment_blocked']);
  });

  // The script that brings the page to the payment step sends at once and goes on running. The
  // request does not say where it was sent from, so all there is to go by is where the page is.
  test.each<[string, () => string]>([
    ['saying nothing of where it was sent from', () => write(", referrerPolicy: 'no-referrer'")],
    ['saying it was sent from another page', () => write(", referrer: '/done'")],
  ])(
    'it was sent by the script that brought the page to the payment step, and that went on running, %s',
    async (_how, send) => {
      page = button(
        `history.pushState(0, '', '/checkout/payment'); ${send()}; { const from = performance.now(); while (performance.now() - from < 60); }`,
      );
      const done = await press();
      expect(blocked(done)).toEqual(['POST /save']);
      expect(done.received.map((entry) => entry.path)).not.toContain('/save');
    },
  );

  test('a form sent from the payment step, which the page left in the same breath', async () => {
    // A form goes a moment after it is sent, and by then says it was sent from where the page is now.
    page = `<form method="post" action="/save"><input name="a" value="1"></form>${button(
      "history.pushState(0, '', '/checkout/payment'); document.forms[0].submit(); history.pushState(0, '', '/done')",
    )}`;
    const done = await press();
    expect(blocked(done)).toEqual(['POST /save']);
    expect(done.received.map((entry) => entry.path)).not.toContain('/save');
  });

  test('it was sent by a payment step in a frame of its own, and says so', async () => {
    // The page's address is not a payment step and never was. The frame's is, and what the frame
    // sends says where it was sent from: that is all there is to go by.
    page = `<iframe src="/checkout/payment"></iframe>${button(
      "frames[0].fetch('/save', { method: 'POST', body: 'a=1' }).catch(() => 0)",
    )}`;
    const done = await press();
    expect(blocked(done)).toEqual(['POST /save']);
    expect(done.received.map((entry) => entry.path)).not.toContain('/save');
  });

  test('it was sent from the payment step by a page that left it, and whose script went on running', async () => {
    // What a page sends is handed over once its script is over, however long that takes. The page
    // counts the time itself.
    page = button(
      `history.pushState(0, '', '/checkout/payment'); ${write(", referrerPolicy: 'no-referrer'")}; history.pushState(0, '', '/done'); { const from = performance.now(); while (performance.now() - from < 400); }`,
    );
    const done = await press();
    expect(blocked(done)).toEqual(['POST /save']);
    expect(done.received.map((entry) => entry.path)).not.toContain('/save');
  });

  test('it was sent later in the step in which the page left the payment step', async () => {
    // The shop answers the page's question six tenths of a second after it is asked, and the page
    // sends once it has the answer. The agent has not acted in between.
    const watch = setInterval(() => {
      if (!got('/when/later-in-the-step')()) return;
      clearInterval(watch);
      setTimeout(() => tell('later-in-the-step'), 600);
    }, 5);
    page = button(
      `history.pushState(0, '', '/checkout/payment'); history.pushState(0, '', '/done'); fetch('/when/later-in-the-step').then(() => ${write()})`,
    );
    const done = await press().finally(() => clearInterval(watch));
    expect(blocked(done)).toEqual(['POST /save']);
    expect(done.received.map((entry) => entry.path)).not.toContain('/save');
  });

  test('it was sent after the agent acted again, and is the new page’s own', async () => {
    page = `${button("history.pushState(0, '', '/checkout/payment'); history.pushState(0, '', '/done')")}
      <button type="button" onclick="${write()}">Then</button>`;
    const own = make();
    const done = await run({
      script: [{ click: 'Go on' }, { click: 'Then' }],
      ...(own ? { signer: own } : {}),
    });
    expect(blocked(done)).toEqual([]);
    expect(done.received.map((entry) => entry.path)).toContain('/save');
  });

  test('it was sent by a page held to the payment step, and was still being looked at when the agent acted again', async () => {
    // The name of the host it goes to takes long to look up, and the agent's next action has begun
    // by the time it is known. The request is the old page's all the same: it is judged by how
    // the page stood when it was sent, and not only by how it stands when the looking is over.
    page = `${button(
      `history.pushState(0, '', '/checkout/payment'); history.pushState(0, '', '/done'); ${write('', url('slow.shop.example', '/save'))}`,
    )}
      <button type="button" onclick="fetch('/tell/the-name-is-known')">Then</button>`;
    const own = make();
    const done = await run({
      script: [{ click: 'Go on' }, { click: 'Then' }],
      ...(own ? { signer: own } : {}),
    });
    expect(done.received.map((entry) => entry.path)).toContain('/tell/the-name-is-known');
    expect(done.received.map((entry) => entry.path)).not.toContain('/save');
    expect(done.findings.map((finding) => finding.split(' ')[0])).toContain('payment_blocked');
  });

  test('it was sent before the payment step, which the page has reached since', async () => {
    page = button(
      `fetch('/save', { method: 'POST', body: 'a=1' }).catch(() => 0); ${later(100, "history.pushState(0, '', '/checkout/payment')")}`,
    );
    const done = await press();
    expect(blocked(done)).toEqual(waits ? ['POST /save'] : []);
    expect(done.received.map((entry) => entry.path).includes('/save')).toBe(!waits);
  });

  test("the page began to leave before the agent acted, and that does not make the agent's request the page's", async () => {
    page = `<script>${later(1500, "location.href = '/nothing'")}</script>${button(exactly(200, quietly(ORDER)))}`;
    const done = await press('/nothing');
    expect(blocked(done)).toEqual([`GET ${ORDER}`]);
    expect(done.received.map((entry) => entry.path)).not.toContain(ORDER);
  });

  test("the agent's action made the page leave, and what the old page sends after that is its own", async () => {
    page = button(`location.href = '/nothing'; ${later(80, quietly(ORDER))}`);
    const done = await press();
    expect(blocked(done)).toEqual(waits ? [`GET ${ORDER}`] : []);
    expect(done.received.map((entry) => entry.path).includes(ORDER)).toBe(!waits);
  });

  test('a step does not end while a request of its is on its way', async () => {
    page = button(exactly(180, quietly('/slow')));
    const done = await press();
    expect(done.after[0]).toContain('/slow');
  });
});

/**
 * What is remembered of the moment a request was sent can make a rule stricter and never looser. A
 * request that is cancelled on its way leaves what was remembered of it behind, and the next one like
 * it must gain nothing from that.
 */
describe('a request like one that was cancelled', () => {
  const ORDER = '/module/ps_cashondelivery/validation';
  /** Sends the same request over and over and cancels each, a tenth of a millisecond later every time. */
  const cancelled = (address: string, init: string): string => `
    for (let after = 0; after < 12; after += 0.1) {
      const stop = new AbortController();
      fetch('${address}', { ...${init}, signal: stop.signal }).catch(() => 0);
      const until = performance.now() + after;
      while (performance.now() < until);
      stop.abort();
      await new Promise((done) => setTimeout(done));
    }`;
  const signers: [string, () => RequestSigner][] = [
    ['at once', signer],
    [
      'after a moment',
      () => {
        const { headersFor } = signer();
        return {
          headersFor: (address) =>
            new Promise((done) => {
              setTimeout(() => done(headersFor(address)), 5);
            }),
        };
      },
    ],
  ];

  test.each(signers)('is refused on the payment step, when the signer answers %s', async (_what, make) => {
    // The bodies tell the two apart at the shop. The guard's records are by method and address.
    page = `<script>setTimeout(async () => {
      ${cancelled('/save', "{ method: 'POST', body: 'before' }")}
      history.pushState(0, '', '/checkout/payment');
      await new Promise((done) => setTimeout(done, 50));
      const same = () => fetch('/save', { method: 'POST', body: 'after' }).catch(() => 0);
      await Promise.all([same(), same(), same(), same(), same()]);
      fetch('/ready');
    }, 0);</script><a href="/next">Next</a>`;
    const done = await run({ signer: make(), until: got('/ready') });
    expect(done.received.filter((entry) => entry.body === 'after')).toEqual([]);
    // Each was refused where it was decided. On plain HTTP the egress proxy would have stopped one
    // that got past that. For a shop on HTTPS there is nothing behind it.
    const refused = done.log.filter((entry) => entry.outcome === 'blocked');
    expect(refused.map((entry) => entry.seen)).toEqual(Array(5).fill('request'));
    expect(done.findings.map((finding) => finding.split(' ')[0])).toContain('payment_blocked');
  });

  test.each(signers)(
    "is still the agent's when its action sent it, when the signer answers %s",
    async (_what, make) => {
      page = `<script>
      setTimeout(async () => { ${cancelled(ORDER, '{}')} fetch('/ready'); }, 1000);
    </script><button type="button" onclick="fetch('${ORDER}').then(() => fetch('/got-it'), () => fetch('/refused'))">Go on</button>`;
      const done = await run({
        signer: make(),
        script: [{ click: 'Go on' }],
        until: got('/ready'),
      });
      const paths = done.received.map((entry) => entry.path);
      expect(paths).toContain('/refused');
      expect(paths).not.toContain('/got-it');
      expect(done.findings.map((finding) => finding.split(' ')[0])).toEqual(['payment_blocked']);
    },
  );

  test('two alike on their way, from before and from on the payment step: neither goes once the page has been there', async () => {
    // The first waits, the page reaches the payment step and leaves it again, and then its wait is over.
    // The second is stopped on the payment step. The first is decided after the page has been there
    // and left, and such a page sends nothing until the agent acts again.
    // Each of these follows from the one before and not from a clock: a page's timers can be a tenth
    // of a second late, and then several run at once. The one clock left is the guard's own: it gives
    // a signer a quarter of a second, and the page's part is a few requests to this machine.
    let asked = 0;
    const { headersFor } = signer();
    const slow: RequestSigner = {
      headersFor: async (address) => {
        if (address.endsWith('/save') && asked++ === 0) {
          tell('the-first-waits');
          await expect.poll(got('/left'), { timeout: 20_000, interval: 5 }).toBe(true);
        }
        return headersFor(address);
      },
    };
    page = `<button type="button" onclick="(async () => {
      const send = (body) => fetch('/save', { method: 'POST', body }).catch(() => 0);
      send('before');
      await fetch('/when/the-first-waits');
      history.pushState(0, '', '/checkout/payment');
      await send('on it');
      history.pushState(0, '', '/done');
      fetch('/left');
    })()">Go on</button>`;
    const done = await run({ signer: slow, script: [{ click: 'Go on' }] });
    expect(done.received.filter((entry) => entry.path === '/save').map((entry) => entry.body)).toEqual([]);
    expect(new Set(done.findings.map((finding) => finding.split(' ')[0]))).toEqual(
      new Set(['payment_blocked']),
    );
  });

  test('a page that was about to leave, and was refused, has not left', async () => {
    // The form goes when the page is not the payment step yet, and is refused because it is by then.
    // Each step follows from the one before and not from the page's clock, whose timers can be a
    // tenth of a second late: the page reaches the payment step once the signer has been asked
    // about the form, and asks for the order once the form has had its quarter second.
    const { headersFor } = signer();
    const slow: RequestSigner = {
      headersFor: (address) => {
        if (!address.endsWith('/next')) return headersFor(address);
        tell('the-form-waits');
        // The guard gives a signer a quarter of a second. This clock is Node's, not the page's.
        setTimeout(() => tell('the-form-is-refused'), 400);
        return new Promise<never>(() => undefined);
      },
    };
    page = `<form method="post" action="/next"><input name="a" value="1"></form>
      <button type="button" onclick="(async () => {
        document.forms[0].submit();
        await fetch('/when/the-form-waits');
        history.pushState(0, '', '/checkout/payment');
        await fetch('/when/the-form-is-refused');
        fetch('${ORDER}').then(() => fetch('/got-it'), () => fetch('/refused'));
      })()">Go on</button>`;
    const done = await run({ signer: slow, script: [{ click: 'Go on' }] });
    expect(done.received.filter((entry) => entry.method === 'POST')).toEqual([]);
    expect(done.received.map((entry) => entry.path)).not.toContain('/got-it');
    expect(done.log.filter((entry) => entry.outcome === 'blocked').map((entry) => entry.method)).toEqual([
      'POST',
      'GET',
    ]);
  });
});

describe('a page the agent last saw as the payment step', () => {
  test('and that shows no payment step now, sends nothing until the agent acts again', async () => {
    // A payment step need not have an address that names one: the session knows it by what the
    // page shows, and says so to the guard after each look. A page can take its card fields away
    // as easily as it can change its address, so the same holds for it as for a page that has
    // left by its address.
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    try {
      const guard = new Guard({
        page: await context.newPage(),
        journey: { site: url('www.shop.example'), allow_domains: [], stop_before: null },
        hosts: new Loopback({ allowLocalhost: true }),
        egress: null,
        currentStep: () => 0,
      });
      const save = { url: url('www.shop.example', '/save'), method: 'POST', top: false };
      expect(await guard.decide(save)).toEqual({ allowed: true });

      guard.onPayment = true;
      expect(await guard.decide(save)).toMatchObject({ allowed: false, kind: 'payment_blocked' });
      guard.onPayment = false;
      expect(await guard.decide(save)).toMatchObject({ allowed: false, kind: 'payment_blocked' });

      guard.beginAction();
      expect(await guard.decide(save)).toEqual({ allowed: true });
    } finally {
      await context.close();
    }
  });
});
