/**
 * Ending a run's browser, with a limit on every wait and a guarantee at the end.
 *
 * Each part is asked to close and given a moment. Whatever happens, when this returns the browser
 * process is gone: if it is still there after being asked, it is killed.
 */
import { within } from './limits.ts';

export interface Closing {
  /** Remove the harness from the page. */
  stop?: () => Promise<void>;
  /** Close the context. This is what finishes the video file. */
  closeContext?: () => Promise<void>;
  /** Called once the context has closed or its time is up: the video can be collected. */
  afterContext?: () => Promise<void>;
  closeBrowser?: () => Promise<void>;
  closeProxy?: () => Promise<void>;
  /** Whether the browser process still exists. */
  alive: () => boolean;
  /** End the browser process and everything it started, without asking. */
  kill: () => void;
}

export interface CloseLimits {
  stopMs: number;
  contextMs: number;
  browserMs: number;
  /** How long a browser that has been closed may take to exit before it is killed. */
  exitMs: number;
  /** How long to wait for a killed browser to be gone. */
  killedMs: number;
  proxyMs: number;
}

export const CLOSE_LIMITS: CloseLimits = {
  stopMs: 2000,
  contextMs: 4000,
  browserMs: 3000,
  exitMs: 1000,
  killedMs: 2000,
  proxyMs: 1500,
};

/** The most time closing can take, with a second for the kill itself. */
export function closeLimitMs(limits: CloseLimits = CLOSE_LIMITS): number {
  return (
    limits.stopMs +
    limits.contextMs +
    limits.browserMs +
    limits.exitMs +
    limits.killedMs +
    limits.proxyMs +
    1000
  );
}

const POLL_MS = 50;

async function gone(alive: () => boolean, ms: number): Promise<boolean> {
  const ends = performance.now() + ms;
  while (alive()) {
    if (performance.now() >= ends) return false;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return true;
}

/** Close everything a run opened. Never throws. Says whether the browser had to be killed. */
export async function closeRun(
  closing: Closing,
  limits: CloseLimits = CLOSE_LIMITS,
): Promise<{ killed: boolean }> {
  const attempt = (work: (() => Promise<void>) | undefined, ms: number): Promise<void> =>
    work ? within(Promise.resolve().then(work), ms, undefined) : Promise.resolve();

  await attempt(closing.stop, limits.stopMs);
  await attempt(closing.closeContext, limits.contextMs);
  await attempt(closing.afterContext, limits.stopMs);
  await attempt(closing.closeBrowser, limits.browserMs);

  let killed = false;
  if (!(await gone(closing.alive, limits.exitMs))) {
    killed = true;
    try {
      closing.kill();
    } catch {
      // Nothing more can be done from here.
    }
    await gone(closing.alive, limits.killedMs);
  }
  await attempt(closing.closeProxy, limits.proxyMs);
  return { killed };
}
