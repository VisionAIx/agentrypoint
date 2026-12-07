/**
 * The browser for a run: a new Chromium process, a clean context behind the egress proxy, and
 * video recording. Nothing is shared between runs.
 */
import { bindEgress, type EgressProxy, egressLaunchOptions } from '@agentrypoint/harness';
import { USER_AGENT } from '@agentrypoint/spec';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';

export const VIEWPORT = { width: 1280, height: 800 } as const;
export const VIDEO_SIZE = { width: 960, height: 600 } as const;

/** Chromium's own user-agent with the AgentryPoint marker appended, so a store can see who is visiting. */
export async function browserUserAgent(browser: Browser): Promise<string> {
  const session = await browser.newBrowserCDPSession();
  try {
    const version = (await session.send('Browser.getVersion')) as { userAgent: string };
    return `${version.userAgent} ${USER_AGENT}`;
  } finally {
    await session.detach().catch(() => undefined);
  }
}

/** A new Chromium process whose every connection goes through the egress proxy. */
export function launchRunBrowser(proxy: EgressProxy, headed: boolean): Promise<Browser> {
  return chromium.launch({ headless: !headed, ...egressLaunchOptions(proxy) });
}

/** A clean context and one page in it, recording video into `runDir`. */
export async function openRunPage(
  browser: Browser,
  proxy: EgressProxy,
  runDir: string,
): Promise<{ context: BrowserContext; page: Page }> {
  const userAgent = await browserUserAgent(browser);
  const context = await browser.newContext({
    viewport: { ...VIEWPORT },
    userAgent,
    recordVideo: { dir: runDir, size: { ...VIDEO_SIZE } },
    // A service worker's requests are invisible to request interception, and nothing is ever downloaded.
    serviceWorkers: 'block',
    acceptDownloads: false,
  });
  bindEgress(context, proxy);
  const page = await context.newPage();
  return { context, page };
}

export interface BrowserStatus {
  ok: boolean;
  /** Chromium's version, when it started. */
  version: string | null;
  detail: string;
}

/** Start Chromium once and close it, to say whether runs can work on this machine. */
export async function browserStatus(): Promise<BrowserStatus> {
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({ headless: true });
    const version = browser.version();
    return { ok: true, version, detail: `Chromium ${version} starts.` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const missing = /Executable doesn't exist|playwright install/i.test(message);
    return {
      ok: false,
      version: null,
      detail: missing
        ? 'Chromium is not installed. Install it with: pnpm exec playwright install chromium'
        : `Chromium did not start: ${(message.split('\n')[0] ?? '').slice(0, 200)}`,
    };
  } finally {
    await browser?.close().catch(() => undefined);
  }
}
