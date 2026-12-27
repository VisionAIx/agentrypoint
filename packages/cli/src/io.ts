/**
 * What a command may touch. The real command line passes the process's own; tests pass their own,
 * so every command can be run in-process and its output read.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PROVIDERS } from '@agentrypoint/models';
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

/** The settings a provider reads: its key and, where it has one, its address or its account. */
const PROVIDER_SETTINGS = new Set(
  Object.values(PROVIDERS).flatMap((preset) => [
    ...(preset.keyEnv ? [preset.keyEnv] : []),
    ...(preset.extraEnv ?? []),
  ]),
);

/** Each address a provider's key is sent to that a setting can give, with the name of that key. */
const ADDRESS_AND_KEY: (readonly [address: string, key: string])[] = Object.values(PROVIDERS).flatMap(
  (preset) =>
    preset.keyEnv === null
      ? []
      : (preset.extraEnv ?? [])
          .filter((name) => name.endsWith('_BASE_URL'))
          .map((name) => [name, preset.keyEnv as string] as const),
);

/**
 * What a `.env` file may set: this command's own settings and each provider's. Nothing of Node's,
 * of the browser library's or of another program's: a file in a folder is not asked how this
 * process should run.
 */
const fileMaySet = (name: string): boolean =>
  name.startsWith('AGENTRYPOINT_') ||
  PROVIDER_SETTINGS.has(name) ||
  name === 'NO_COLOR' ||
  name === 'FORCE_COLOR';

/**
 * Names are compared as the platform reads them. On Windows the environment finds a name in any
 * case, so `model_base_url` is `MODEL_BASE_URL` there. Everywhere else they are two names, and only
 * the one in capitals is a setting.
 */
const ANY_CASE = process.platform === 'win32';
const asRead = (name: string): string => (ANY_CASE ? name.toUpperCase() : name);
const sameName = (one: string, other: string): boolean => asRead(one) === asRead(other);

/** For each environment a file was read into: the names that came from the file, as it wrote them. */
const fromFile = new WeakMap<object, Set<string>>();

/**
 * Load `.env` from the current folder, if there is one. Nothing in it is ever printed.
 *
 * The folder may be anybody's: a repository somebody else wrote, opened by a person whose own keys
 * are in their shell. So the file is held to two rules. It gives this command's settings and no
 * others. And an address it gives is used only with a key it also gives: a key from the
 * environment is the person's, and a file in a folder does not say where that is sent. Whose a key
 * is goes by the name it is read under: a second name beside it that differs only in case changes
 * nothing about a key the person set.
 */
export function loadEnvironment(io: CliIo): Record<string, string | undefined> {
  const file = join(io.cwd, '.env');
  if (!existsSync(file)) return io.env;
  const set = (): string[] => Object.keys(io.env).filter((name) => io.env[name] !== undefined);
  const before = new Set(set());
  try {
    io.loadEnvFile(file);
  } catch {
    io.err('The .env file in this folder could not be read. Carrying on without it.');
  }
  const known = fromFile.get(io.env) ?? new Set<string>();
  fromFile.set(io.env, known);
  for (const name of set()) {
    if (before.has(name)) continue;
    if (fileMaySet(asRead(name))) known.add(name);
    else delete io.env[name];
  }
  // The person's own: there before this file was read, and not put there by an earlier reading of it.
  const theirs = [...before].filter((name) => !known.has(name));
  for (const [address, key] of ADDRESS_AND_KEY) {
    const given = set().filter((name) => known.has(name) && sameName(name, address));
    if (given.length === 0 || !theirs.some((name) => sameName(name, key))) continue;
    for (const name of given) {
      delete io.env[name];
      known.delete(name);
    }
    io.err(
      `The .env file in this folder sets ${address}, but the key it would be used with, ${key}, comes from the environment and not from that file. ${address} is left out, so that the key is not sent to an address a file in a folder chose. To use that address, put the key in the same file, or set ${address} in the environment.`,
    );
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
