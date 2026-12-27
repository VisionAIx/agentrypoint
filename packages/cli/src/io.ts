/**
 * What a command may touch. The real command line passes the process's own; tests pass their own,
 * so every command can be run in-process and its output read.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserStatus } from '@agentrypoint/runner';

export interface CliIo {
  /** The folder the command was run in. Relative paths are read against it. */
  cwd: string;
  /** The environment. Holds keys: a value from it is never printed. */
  env: Record<string, string | undefined>;
  /** Print one line of output. */
  out: (line: string) => void;
  /** Print one line to the error stream. */
  err: (line: string) => void;
  /** Read an environment file into `env`. Values already set are kept. */
  loadEnvFile: (path: string) => void;
  /** Ends a run in progress, for example on Ctrl+C. */
  signal?: AbortSignal;
  /** Standard output is a terminal that a person is reading. Colour is used only then. */
  isTerminal?: boolean;
  /** How many characters fit on one line of that terminal, when it says. */
  columns?: number;
  /**
   * The words that run this command here, when it is not installed under its own name: in a copy of
   * the repository, `node packages/cli/src/bin.ts`. A line that suggests the next command uses them.
   */
  command?: string;
  /** Standard input, for the one command that reads it: `mcp`. */
  input?: NodeJS.ReadableStream;
}

/** The parts of the engine a command starts, replaceable in tests. */
export interface CliDeps {
  browserStatus: () => Promise<BrowserStatus>;
  /**
   * Opens a file with the program this machine uses for it: a report, in the default browser. Only
   * ever called for `--open`. Where it is left out, as in a test, nothing can be opened.
   */
  openFile?: (path: string) => Promise<void>;
  /**
   * How the hosted tools of `mcp` reach AgentryPoint's own service. Left out, it is the platform's
   * `fetch`. The address asked is fixed in the code and is never taken from here.
   */
  fetch?: typeof fetch;
}

/** Exit codes. `FAILED` covers a bad journey file and a check in which not every run passed. */
export const EXIT = { OK: 0, FAILED: 1, USAGE: 2 } as const;

/** Load `.env` from the current folder, if there is one. Nothing in it is ever printed. */
export function loadEnvironment(io: CliIo): Record<string, string | undefined> {
  const file = join(io.cwd, '.env');
  if (existsSync(file)) {
    try {
      io.loadEnvFile(file);
    } catch {
      io.err('The .env file in this folder could not be read. Carrying on without it.');
    }
  }
  return io.env;
}

/** `20261206-142530`, in local time: sorts by time and is safe in a folder name. */
export function stamp(now: Date): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  return (
    `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-` +
    `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  );
}

/** The first line of an error, short enough to print. */
export function brief(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return (message.split('\n')[0] ?? '').trim().slice(0, 300) || 'Unknown error.';
}
