/**
 * How the run's browser announces itself. This is the one place the user-agent is built.
 *
 * The browser says who it is in three places, and they must agree: the `User-Agent` header, the
 * `Sec-CH-UA` client hint headers, and `navigator.userAgentData` as a page's script sees it.
 *
 * The rule: everything is Chromium's own, with two changes. ` AgentryPointBot/0.1 (+address)` is
 * added to the user-agent, which is how a store recognises us. And the word "Headless" is taken
 * out, because it announces a test harness that no real agent uses: a store that blocks on that
 * word alone would be reported as blocking agents when it only blocks headless test browsers.
 */
import { USER_AGENT } from '@agentrypoint/spec';
import type { Browser, BrowserContext, Page } from 'playwright';

interface Brand {
  brand: string;
  version: string;
}

/** The values behind the `Sec-CH-UA` headers and `navigator.userAgentData`. */
export interface ClientHints {
  brands: Brand[];
  fullVersionList: Brand[];
  platform: string;
  platformVersion: string;
  architecture: string;
  model: string;
  mobile: boolean;
  bitness?: string;
  wow64?: boolean;
}

/** Chromium's own user-agent, with `HeadlessChrome` written as `Chrome` and the AgentryPoint marker appended. */
export function agentUserAgent(own: string): string {
  return `${own.replace(/HeadlessChrome\//g, 'Chrome/')} ${USER_AGENT}`;
}

const notHeadless = (entry: Brand): boolean => !/headless/i.test(entry.brand);

/** The browser's own client hints without its headless brand. Nothing else is changed. */
export function withoutHeadless(own: ClientHints): ClientHints {
  return {
    ...own,
    brands: own.brands.filter(notHeadless),
    fullVersionList: own.fullVersionList.filter(notHeadless),
  };
}

/** A made-up secure address. It is answered inside the browser and nothing is sent anywhere. */
const PROBE_URL = 'https://agentrypoint-probe.invalid/';

/**
 * Ask the browser for its own client hints. They are only shown to a page on a secure address, so
 * a throwaway page is opened on one that is answered locally, in a context of its own.
 */
async function readClientHints(browser: Browser): Promise<ClientHints> {
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    await page.route('**/*', (route) =>
      route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title></title>' }),
    );
    await page.goto(PROBE_URL, { waitUntil: 'commit', timeout: 10_000 });
    const hints = (await page.evaluate(
      `navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'model', 'platformVersion', 'fullVersionList', 'wow64'])`,
    )) as Partial<ClientHints>;
    if (!Array.isArray(hints.brands) || !Array.isArray(hints.fullVersionList) || !hints.platform) {
      throw new Error('the browser gave no client hints');
    }
    return {
      brands: hints.brands,
      fullVersionList: hints.fullVersionList,
      platform: hints.platform,
      platformVersion: hints.platformVersion ?? '',
      architecture: hints.architecture ?? '',
      model: hints.model ?? '',
      mobile: hints.mobile === true,
      ...(hints.bitness !== undefined ? { bitness: hints.bitness } : {}),
      ...(hints.wow64 !== undefined ? { wow64: hints.wow64 } : {}),
    };
  } finally {
    await context.close().catch(() => undefined);
  }
}

export interface Identity {
  userAgent: string;
  hints: ClientHints;
}

/** Every run starts the same Chromium, so its description is read once and kept. */
const KNOWN = new Map<string, Identity>();

/** Work out how this browser will announce itself. Throws if the browser's own description cannot be read. */
export async function browserIdentity(browser: Browser): Promise<Identity> {
  const session = await browser.newBrowserCDPSession();
  let own: string;
  try {
    own = ((await session.send('Browser.getVersion')) as { userAgent: string }).userAgent;
  } finally {
    await session.detach().catch(() => undefined);
  }
  const known = KNOWN.get(own);
  if (known) return known;
  let hints: ClientHints;
  try {
    hints = withoutHeadless(await readClientHints(browser));
  } catch (error) {
    // Running on with hints that still say "Headless" would quietly change what a store sees.
    throw new Error(
      `The browser's own description could not be read, so the run was not started: ${error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error)}`,
    );
  }
  const identity: Identity = { userAgent: agentUserAgent(own), hints };
  KNOWN.set(own, identity);
  return identity;
}

/**
 * Make the page announce the identity in its client hints as well as its user-agent. The session
 * is left attached on purpose: the override lasts only as long as the session that set it.
 */
export async function applyIdentity(context: BrowserContext, page: Page, identity: Identity): Promise<void> {
  const session = await context.newCDPSession(page);
  await session.send('Emulation.setUserAgentOverride', {
    userAgent: identity.userAgent,
    userAgentMetadata: identity.hints,
  });
}
