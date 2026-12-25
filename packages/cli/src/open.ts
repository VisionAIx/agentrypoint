/**
 * Opening a report in the default browser, for `--open`. Nothing else in the command starts a
 * program a person can see, and this is never done unless it was asked for.
 */
import { spawn } from 'node:child_process';

/**
 * The program that opens a file with whatever this machine uses for it, and its arguments. The
 * path is always one argument of its own and no shell is involved, so nothing in a folder's name
 * can be read as a command.
 */
export function openerFor(platform: NodeJS.Platform, path: string): { command: string; args: string[] } {
  if (platform === 'win32') return { command: 'explorer.exe', args: [path] };
  return { command: platform === 'darwin' ? 'open' : 'xdg-open', args: [path] };
}

/** Ask this machine to open a file. Settles once the program that opens it has started. */
export function openFile(path: string): Promise<void> {
  const { command, args } = openerFor(process.platform, path);
  return new Promise((opened, failed) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    child.once('error', failed);
    child.once('spawn', () => {
      // The browser outlives the command, and the command does not wait for it.
      child.unref();
      opened();
    });
  });
}
