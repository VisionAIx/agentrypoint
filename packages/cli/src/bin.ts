#!/usr/bin/env node
import { main } from './main.ts';

// The first Ctrl+C ends the run in progress cleanly: the browser is closed and what has finished is
// still reported. A second one stops the process at once.
const controller = new AbortController();
process.on('SIGINT', () => {
  if (controller.signal.aborted) process.exit(130);
  controller.abort();
  process.stderr.write('\nStopping. Press Ctrl+C again to stop at once.\n');
});

process.exitCode = await main(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
  loadEnvFile: (path) => process.loadEnvFile(path),
  signal: controller.signal,
});
