#!/usr/bin/env node
import { isAbsolute, relative } from 'node:path';
import { killRunBrowsers } from '@agentrypoint/runner';
import { main } from './main.ts';

/**
 * In a copy of the repository the command is this source file given to Node. A line that suggests
 * the next command then says so, with the path as it is typed from the folder the command was run in.
 */
function fromSource(): string | undefined {
  const entry = process.argv[1];
  if (!entry || !/[\\/]src[\\/]bin\.ts$/.test(entry)) return undefined;
  const path = relative(process.cwd(), entry).replaceAll('\\', '/');
  return path.startsWith('..') || isAbsolute(path) ? undefined : `node ${path}`;
}
const command = fromSource();

// The first Ctrl+C ends the run in progress cleanly: its browser is closed, its result is written,
// and what has finished is still reported. A second one stops the process at once, and takes every
// browser with it. The engine starts its browsers so that they leave these signals to this handler:
// left to itself, the browser library would end the process on the first one, before anything was
// written.
const controller = new AbortController();
const stopOn = (signal: NodeJS.Signals, code: number): void => {
  process.on(signal, () => {
    if (controller.signal.aborted) {
      killRunBrowsers();
      process.exit(code);
    }
    controller.abort();
    process.stderr.write('\nStopping. Press Ctrl+C again to stop at once.\n');
  });
};
// The exit code for a process ended by a signal is 128 plus the signal's number.
stopOn('SIGINT', 130);
stopOn('SIGTERM', 143);
stopOn('SIGHUP', 129);

process.exitCode = await main(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  loadEnvFile: (path) => process.loadEnvFile(path),
  signal: controller.signal,
  input: process.stdin,
  isTerminal: process.stdout.isTTY === true,
  ...(typeof process.stdout.columns === 'number' ? { columns: process.stdout.columns } : {}),
  ...(command ? { command } : {}),
});
