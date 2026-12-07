/**
 * The `agentrypoint` command as a function, for anything that wants to run it in-process.
 * The command-line entry is `bin.ts`.
 */
export { starterJourney } from './commands/init.ts';
export { type CliDeps, type CliIo, EXIT } from './io.ts';
export { main } from './main.ts';
