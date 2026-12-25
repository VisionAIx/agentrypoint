/**
 * Opening a report in the default browser, for `--open`. Nothing else in the command starts a
 * program a person can see, and this is never done unless it was asked for.
 */
import { spawn } from 'node:child_process';
import { resolve, win32 } from 'node:path';

type Env = Record<string, string | undefined>;

/** Where Windows keeps its own programs, from the environment Windows itself sets. */
function windowsRoot(env: Env): string {
  return env.SystemRoot || env.windir || 'C:\\Windows';
}

/**
 * The program that opens a file with whatever this machine uses for it, and its arguments. The
 * path is always one argument of its own and no shell is involved, so nothing in a folder's name
 * can be read as a command.
 *
 * On Windows and macOS the program is named by its full path. Windows looks for a bare name in the
 * folder the command was started from before it looks anywhere else, so a file named
 * `explorer.exe` in a project folder would be run in its place. Linux has no one place for
 * `xdg-open`, and looks for it only along PATH.
 */
export function openerFor(
  platform: NodeJS.Platform,
  path: string,
  env: Env = process.env,
): { command: string; args: string[] } {
  if (platform === 'win32') return { command: win32.join(windowsRoot(env), 'explorer.exe'), args: [path] };
  return { command: platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', args: [path] };
}

/** Settings that are named like a secret, and the command's own. The opened program gets neither. */
const NOT_PASSED_ON = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)$|^AGENTRYPOINT_/i;

/**
 * The environment the opened program starts with: this one's without model keys, other secrets and
 * the command's own settings. A browser has no use for them, and what a program is not given it
 * cannot leak.
 */
export function openerEnv(env: Env): Env {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !NOT_PASSED_ON.test(name)));
}

/** The folder the opened program starts in: the system's own, never the folder a check was run in. */
export function openerFolder(platform: NodeJS.Platform, env: Env = process.env): string {
  return platform === 'win32' ? windowsRoot(env) : '/';
}

/** Ask this machine to open a file. Settles once the program that opens it has started. */
export function openFile(path: string): Promise<void> {
  // In full, because the program does not start in this folder.
  const { command, args } = openerFor(process.platform, resolve(path));
  return new Promise((opened, failed) => {
    const child = spawn(command, args, {
      stdio: 'ignore',
      detached: true,
      cwd: openerFolder(process.platform),
      env: openerEnv(process.env),
    });
    child.once('error', failed);
    child.once('spawn', () => {
      // The browser outlives the command, and the command does not wait for it.
      child.unref();
      opened();
    });
  });
}
