/**
 * Ending a run's browser, with a limit on every wait and a guarantee at the end.
 *
 * Each part is asked to close and given a moment. Whatever happens, when this returns the browser
 * process is gone: if it is still there after being asked, it is killed.
 *
 * The order matters. A page's scripts keep running until the page is gone, and the harness is what
 * stops a request one of them makes: a shop's script that asks again every time its order request
 * fails would get one through in the moment between the harness coming off and the browser closing.
 * So the harness comes off last, after the browser has gone and the proxy, its only way out, is
 * closed.
 */
import { within } from './limits.ts';

export interface Closing {
  /** Close the context. This is what finishes the video file. */
  closeContext?: () => Promise<void>;
  /** Called once the context has closed or its time is up: the video can be collected. */
  afterContext?: () => Promise<void>;
  closeBrowser?: () => Promise<void>;
  /** Whether the browser process still exists. */
  alive: () => boolean;
  /** End the browser process and everything it started, without asking. Takes no longer than `killMs`. */
  kill: () => void;
  /**
   * Whether any other process the browser started is still there, where the system can say so at once
   * (a POSIX process group). Asked once the browser itself has gone when it was asked to. Not given
   * where there is no such group: on Windows only the browser itself is waited for.
   */
  othersAlive?: () => boolean;
  closeProxy?: () => Promise<void>;
  /** Remove the harness. Called last, when nothing is left for it to hold back. */
  stop?: () => Promise<void>;
}

export interface CloseLimits {
  contextMs: number;
  /** How long collecting the video may take. */
  videoMs: number;
  browserMs: number;
  /** How long a browser that has been closed may take to exit before it is killed. */
  exitMs: number;
  /** How long the kill itself may take. `kill` must keep to it: nothing here can cut it short. */
  killMs: number;
  /** How long to wait for a killed browser to be gone. */
  killedMs: number;
  proxyMs: number;
  stopMs: number;
}

export const CLOSE_LIMITS: CloseLimits = {
  contextMs: 4000,
  videoMs: 1500,
  browserMs: 3000,
  exitMs: 1000,
  killMs: 1500,
  killedMs: 1000,
  proxyMs: 1000,
  stopMs: 1500,
};

/** The most time closing can take: every wait, one after the other. */
export function closeLimitMs(limits: CloseLimits = CLOSE_LIMITS): number {
  return (
    limits.contextMs +
    limits.videoMs +
    limits.browserMs +
    limits.exitMs +
    limits.killMs +
    limits.killedMs +
    limits.proxyMs +
    limits.stopMs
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

export interface Closed {
  /** The browser did not go when it was asked, and was killed. */
  killed: boolean;
  /** The browser process no longer exists. False only if it survived being killed. */
  gone: boolean;
}

/** Close everything a run opened. Never throws. */
export async function closeRun(closing: Closing, limits: CloseLimits = CLOSE_LIMITS): Promise<Closed> {
  const attempt = (work: (() => Promise<void>) | undefined, ms: number): Promise<void> =>
    work ? within(Promise.resolve().then(work), ms, undefined) : Promise.resolve();

  await attempt(closing.closeContext, limits.contextMs);
  await attempt(closing.afterContext, limits.videoMs);
  await attempt(closing.closeBrowser, limits.browserMs);

  let killed = false;
  let isGone = await gone(closing.alive, limits.exitMs);
  const othersAlive = closing.othersAlive;
  if (!isGone) {
    killed = true;
    try {
      closing.kill();
    } catch {
      // Nothing more can be done from here.
    }
    isGone = await gone(closing.alive, limits.killedMs);
  } else if (othersAlive?.()) {
    // The browser went when it was asked, but left processes of its own behind. They are ended too,
    // and waited for within the kill's allowance, which a browser that went has not used.
    try {
      closing.kill();
    } catch {
      // Nothing more can be done from here.
    }
    await gone(othersAlive, limits.killedMs);
  }
  // With the proxy closed, a browser that outlived all of that can reach nothing.
  await attempt(closing.closeProxy, limits.proxyMs);
  await attempt(closing.stop, limits.stopMs);
  return { killed, gone: isGone };
}
