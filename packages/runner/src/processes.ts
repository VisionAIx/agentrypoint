/**
 * The browser processes that runs have started, and how to be sure one is gone.
 *
 * Closing a browser asks it to go. A browser that is stuck may not, and a run that gives up
 * waiting would leave it behind: in a worker that runs for days, one left-over browser for each
 * stuck run is an outage. So the runner keeps the process id of every browser it starts, and a
 * browser that has not gone when it was asked to is ended by its process id, with everything it
 * started.
 */
import { spawnSync } from 'node:child_process';
import type { Browser } from 'playwright';
import { within } from './limits.ts';

const LIVE = new Set<number>();

/** The process ids of the browsers that runs in this process have started and not yet seen end. */
export function liveBrowserPids(): number[] {
  return [...LIVE].filter(isAlive);
}

/** How long a browser that has just started may take to say what its process id is. */
const PID_MS = 3000;

/**
 * The process id of a browser, asked of the browser itself: Playwright does not hand over the
 * process it starts. Null if the browser would not say, or did not say in time.
 */
export async function browserPid(browser: Browser, timeoutMs: number = PID_MS): Promise<number | null> {
  const ask = async (): Promise<number | null> => {
    const session = await browser.newBrowserCDPSession();
    try {
      const info = (await session.send('SystemInfo.getProcessInfo')) as {
        processInfo: { type: string; id: number }[];
      };
      const main = info.processInfo.find((entry) => entry.type === 'browser');
      return main && Number.isInteger(main.id) && main.id > 0 ? main.id : null;
    } finally {
      await session.detach().catch(() => undefined);
    }
  };
  return within(ask(), timeoutMs, null);
}

export function trackBrowser(pid: number): void {
  LIVE.add(pid);
}

export function forgetBrowser(pid: number): void {
  LIVE.delete(pid);
}

/** How processes are asked about and ended: the system's own way, or a stand-in in a test. */
export interface ProcessSystem {
  platform: NodeJS.Platform;
  kill: (pid: number, signal: NodeJS.Signals | number) => void;
}

const SYSTEM: ProcessSystem = {
  platform: process.platform,
  kill: (pid, signal) => void process.kill(pid, signal),
};

/**
 * Whether any process of the browser's own process group still exists. On POSIX, Playwright starts
 * the browser as the leader of a group of its own, whose id is the browser's, and the group is there
 * as long as any process in it is, the browser or not. On Windows there is no such group to ask: this
 * is false there, and only the browser itself is waited for (`isAlive`).
 */
export function groupAlive(pid: number, system: ProcessSystem = SYSTEM): boolean {
  if (system.platform === 'win32') return false;
  try {
    system.kill(-pid, 0);
    return true;
  } catch (error) {
    // EPERM means some of it exists and belongs to someone else: still there.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** True while a process with this id exists. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means it exists and belongs to someone else: still alive.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** How long the command that ends a browser may take, unless the caller says otherwise. */
const KILL_MS = 1500;

/**
 * End a browser and every process it started, now. It does not wait and does not ask: this is for
 * a browser that was asked to close and did not, or that left processes of its own behind. It
 * returns within `timeoutMs`.
 */
export function killBrowser(pid: number, timeoutMs: number = KILL_MS, system: ProcessSystem = SYSTEM): void {
  try {
    if (system.platform === 'win32') {
      // /T ends the whole tree, /F does not ask.
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        timeout: timeoutMs,
        windowsHide: true,
      });
    } else {
      // Playwright starts the browser as the leader of its own process group: the whole group goes,
      // whether or not the browser itself is still there. A group that has gone (ESRCH) is no error.
      try {
        system.kill(-pid, 'SIGKILL');
      } catch {
        system.kill(pid, 'SIGKILL');
      }
    }
  } catch {
    // Already gone.
  }
}

/**
 * End every browser that runs in this process have started. For a process that is about to exit
 * without waiting for its runs: call it first, so that no browser outlives it.
 */
export function killRunBrowsers(): void {
  for (const pid of LIVE) {
    if (isAlive(pid)) killBrowser(pid);
    LIVE.delete(pid);
  }
}
