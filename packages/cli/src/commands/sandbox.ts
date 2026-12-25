import { join, resolve } from 'node:path';
import {
  describeReport,
  parseSandboxFile,
  runSandbox,
  SANDBOX_REPORT_FILE,
  type SandboxReport,
} from '@agentrypoint/sandbox';
import { brief, type CliDeps, type CliIo, EXIT, loadEnvironment, stamp } from '../io.ts';
import { loadFile } from '../journey-file.ts';
import { chromiumReady } from '../preflight.ts';

export interface SandboxFlags {
  agent?: string;
  allowLocalhost?: boolean;
  out?: string;
  json?: boolean;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** `agentrypoint sandbox <file>`: place one test order on a store that declares itself a test store. */
export async function sandboxCommand(
  io: CliIo,
  deps: CliDeps,
  file: string,
  flags: SandboxFlags,
): Promise<number> {
  const loaded = await loadFile(io, file, parseSandboxFile, 'sandbox');
  if (!loaded) return EXIT.FAILED;
  const { journey } = loaded;
  const agent = journey.agents[/^\d+$/.test(flags.agent ?? '1') ? Number(flags.agent ?? '1') - 1 : -1];
  if (!agent) {
    const numbers = journey.agents.map((_, index) => index + 1).join(', ');
    io.err(`--agent must be the number of an agent in the file: ${numbers}.`);
    return EXIT.USAGE;
  }
  if (!(await chromiumReady(io, deps))) return EXIT.FAILED;

  const env = loadEnvironment(io);
  const outDir = resolve(io.cwd, flags.out ?? join('.agentrypoint', `${journey.name}-${stamp(new Date())}`));
  // With --json the report is all that is printed, so that a program can read it.
  const say = flags.json === true ? () => {} : io.out;
  say(`Journey: ${journey.name} on ${journey.site}`);
  say(`Goal: ${journey.goal}`);
  say('The agent stops at the payment page. After that a fixed script may place one test order.');
  say('');

  let report: SandboxReport;
  try {
    report = await runSandbox(loaded, {
      outDir,
      env,
      agent,
      allowLocalhost: flags.allowLocalhost === true,
      ...(io.signal ? { signal: io.signal } : {}),
    });
  } catch (error) {
    io.err(`The sandbox purchase could not be made: ${brief(error)}`);
    return EXIT.FAILED;
  }

  if (flags.json === true) io.out(JSON.stringify(report, null, 2));
  say(describeReport(report));
  if (
    report.status === 'refused' &&
    flags.allowLocalhost !== true &&
    LOCAL_HOSTS.has(new URL(journey.site).hostname)
  ) {
    say('The site is on this machine, which is only opened with --allow-localhost.');
  }
  say('');
  say(`Report: ${join(outDir, SANDBOX_REPORT_FILE)}`);
  return report.passed ? EXIT.OK : EXIT.FAILED;
}
