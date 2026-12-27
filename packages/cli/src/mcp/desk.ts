/**
 * The check a server is running, and the last one it ran. One at a time: each run has a browser of
 * its own, and a model asking for three checks at once should be told to wait and not be given
 * three browsers.
 *
 * A run on a real store takes minutes and a client may give a tool one. So a check is started
 * here and waited for in pieces: a tool waits as long as it was asked to and then says what has
 * been printed so far, and another call waits for the rest.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CliIo } from '../io.ts';
import type { ToolResult } from './protocol.ts';

export interface Check {
  /** What is being checked, as a tool's words name it: a journey file, or the demo store. */
  what: string;
  /** The folder its evidence and report are written to. */
  folder: string;
  /** Every line the check has printed so far. */
  lines: string[];
  /** The command's exit code, once it has ended. */
  code: number | null;
  /** Settles when the check has ended, however it ended. */
  ended: Promise<void>;
  /** End it, as Ctrl+C does: the run in progress is closed and what has finished is reported. */
  stop: () => void;
  startedAt: number;
}

export interface Desk {
  /** The check that is running, if one is. */
  running: () => Check | null;
  /** The check started last, running or ended. */
  last: () => Check | null;
  /** Start a check. The caller has made sure none is running. */
  start: (what: string, folder: string, run: (io: CliIo) => Promise<number>) => Check;
  /** End the running check, if any, and wait until it has gone. */
  close: () => Promise<void>;
}

/** How many of a running check's lines are given back: the end of what it has printed. */
const TAIL_LINES = 24;

export function createDesk(io: CliIo): Desk {
  let last: Check | null = null;
  const running = (): Check | null => (last && last.code === null ? last : null);
  return {
    running,
    last: () => last,
    start: (what, folder, run) => {
      const controller = new AbortController();
      const lines: string[] = [];
      const check: Check = {
        what,
        folder,
        lines,
        code: null,
        ended: Promise.resolve(),
        stop: () => controller.abort(),
        startedAt: Date.now(),
      };
      // The check prints through this, into the lines above: never to the server's own output,
      // which carries the protocol. No terminal is said to be there, so nothing is coloured.
      const own: CliIo = {
        cwd: io.cwd,
        env: io.env,
        out: (line) => lines.push(line),
        err: (line) => lines.push(line),
        loadEnvFile: io.loadEnvFile,
        signal: controller.signal,
      };
      check.ended = run(own).then(
        (code) => {
          check.code = code;
        },
        (error) => {
          lines.push(`The check could not be run: ${error instanceof Error ? error.message : String(error)}`);
          check.code = 1;
        },
      );
      last = check;
      return check;
    },
    close: async () => {
      const check = running();
      if (!check) return;
      check.stop();
      await check.ended;
    },
  };
}

/** Wait for a check to end, for at most `seconds`, or until the caller stops waiting. */
export async function waitFor(check: Check, seconds: number, signal: AbortSignal): Promise<void> {
  if (check.code !== null || seconds <= 0 || signal.aborted) return;
  let timer: NodeJS.Timeout | undefined;
  let stopWaiting = (): void => undefined;
  const gaveUp = new Promise<void>((done) => {
    timer = setTimeout(done, seconds * 1000);
    stopWaiting = done;
    signal.addEventListener('abort', stopWaiting, { once: true });
  });
  try {
    await Promise.race([check.ended, gaveUp]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stopWaiting);
  }
}

/**
 * What a tool says of a check. Once it has ended, that is everything it printed. A check in which
 * runs failed is a result and not an error: only a check that wrote no summary, because it could
 * not be run at all, is marked as one.
 */
export function describeCheck(check: Check): ToolResult {
  if (check.code !== null) {
    const ran = existsSync(join(check.folder, 'summary.json'));
    return { text: check.lines.join('\n'), isError: check.code !== 0 && !ran };
  }
  const seconds = Math.round((Date.now() - check.startedAt) / 1000);
  const tail = check.lines.slice(-TAIL_LINES);
  return {
    text: [
      `Still running after ${seconds} seconds: the check of ${check.what}.`,
      'Nothing has gone wrong: a run on a real store takes minutes. Call check_status to wait for',
      'the result, or stop_check to end it.',
      `Evidence folder: ${check.folder}`,
      '',
      tail.length < check.lines.length
        ? `The last ${tail.length} of the ${check.lines.length} lines printed so far:`
        : 'Printed so far:',
      ...tail,
    ].join('\n'),
    isError: false,
  };
}
