/**
 * The browser for a run: a new Chromium process, a clean context behind the egress proxy, and
 * video recording. Nothing is shared between runs.
 */
import { createRequire } from 'node:module';
import { bindEgress, type EgressProxy, egressLaunchOptions } from '@agentrypoint/harness';
import { DEFAULT_SCREEN, SCREENS, type Screen } from '@agentrypoint/spec';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { applyIdentity, browserIdentity } from './identity.ts';

/** The window of a run whose journey names no screen. */
export const VIEWPORT = SCREENS[DEFAULT_SCREEN];
export const VIDEO_SIZE = { width: 960, height: 600 } as const;

/**
 * The window and the recording for a screen. A desktop run is recorded smaller than it is shown, as
 * it always was. A phone run is recorded at the size it is shown: scaled into the desktop frame it
 * would be a narrow strip with empty space either side.
 */
export function screenSizes(screen: Screen): {
  viewport: { width: number; height: number };
  video: { width: number; height: number };
} {
  const viewport = { ...SCREENS[screen] };
  return { viewport, video: screen === 'desktop' ? { ...VIDEO_SIZE } : { ...viewport } };
}

/**
 * A new Chromium process whose every connection goes through the egress proxy. A start that takes
 * longer than `timeoutMs` fails, and Playwright ends the process it had started.
 */
export function launchRunBrowser(proxy: EgressProxy, headed: boolean, timeoutMs: number): Promise<Browser> {
  return chromium.launch({
    headless: !headed,
    ...egressLaunchOptions(proxy),
    // Zero would mean no limit at all.
    timeout: Math.max(1, Math.round(timeoutMs)),
    // Left on, Playwright answers a signal by closing every browser and ending the process itself,
    // before the run has written anything. The caller decides what a signal means: it aborts the
    // run, which closes its own browser and still writes its result.
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
}

/**
 * A clean context and one page in it, recording video into `runDir`. `screen` sets the size of the
 * window and nothing else: the user agent, the client hints and the input are the same on every screen.
 */
export async function openRunPage(
  browser: Browser,
  proxy: EgressProxy,
  runDir: string,
  screen: Screen = DEFAULT_SCREEN,
): Promise<{ context: BrowserContext; page: Page }> {
  const identity = await browserIdentity(browser);
  const sizes = screenSizes(screen);
  const context = await browser.newContext({
    viewport: sizes.viewport,
    userAgent: identity.userAgent,
    recordVideo: { dir: runDir, size: sizes.video },
    // A service worker's requests are invisible to request interception, and nothing is ever downloaded.
    serviceWorkers: 'block',
    acceptDownloads: false,
  });
  bindEgress(context, proxy);
  const page = await context.newPage();
  await applyIdentity(context, page, identity);
  return { context, page };
}

export interface BrowserStatus {
  ok: boolean;
  /** Chromium's version, when it started. */
  version: string | null;
  detail: string;
}

/**
 * The command that downloads the Chromium build this engine's Playwright drives. It names
 * Playwright's exact version: without one, `npx` would fetch the newest Playwright, whose browser
 * build may not be the one this engine starts.
 */
export function chromiumInstallCommand(): string {
  let version: string | undefined;
  try {
    const manifest = createRequire(import.meta.url)('playwright/package.json') as { version?: string };
    version = manifest.version;
  } catch {
    // Not found: the command without a version is still the right one to try.
  }
  return `npx playwright${version ? `@${version}` : ''} install chromium`;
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
        ? `Chromium is not installed. Install it with: ${chromiumInstallCommand()}`
        : `Chromium did not start: ${(message.split('\n')[0] ?? '').slice(0, 200)}`,
    };
  } finally {
    await browser?.close().catch(() => undefined);
  }
}
