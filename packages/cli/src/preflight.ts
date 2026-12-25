import type { CliDeps, CliIo } from './io.ts';
import { commandName } from './terminal.ts';

const INSTALL = ' Install it with: ';

/**
 * Whether Chromium starts on this machine, asked before any run is. When it does not, one message
 * says so, with the command that installs it, and the caller exits with 1. Without this check the
 * first sign of a missing browser was an error on every run and a report with nothing in it.
 */
export async function chromiumReady(io: CliIo, deps: CliDeps): Promise<boolean> {
  const status = await deps.browserStatus();
  if (status.ok) return true;
  const at = status.detail.indexOf(INSTALL);
  if (at < 0) {
    io.err(status.detail);
    io.err(`No run can start until Chromium does. "${commandName(io)} doctor" checks this machine.`);
    return false;
  }
  io.err(`${status.detail.slice(0, at)} No run can start without it. Install it with:`);
  io.err('');
  io.err(`  ${status.detail.slice(at + INSTALL.length)}`);
  io.err('');
  io.err('It is a separate download, made once. Then run this command again.');
  return false;
}
