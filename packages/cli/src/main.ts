/**
 * The `agentrypoint` command: demo, init, validate, run, report, protocols, traffic, sandbox, doctor, mcp.
 *
 * `main` takes its arguments and everything it may touch as parameters and returns an exit code,
 * so the whole command can be run inside a test. `bin.ts` is the thin entry that passes the
 * process's own.
 */
import { browserStatus, ENGINE_VERSION } from '@agentrypoint/runner';
import { Command, CommanderError } from 'commander';
import { type DemoFlags, demoCommand } from './commands/demo.ts';
import { doctorCommand } from './commands/doctor.ts';
import { type InitFlags, initCommand } from './commands/init.ts';
import { mcpCommand } from './commands/mcp.ts';
import { type ProtocolsFlags, protocolsCommand } from './commands/protocols.ts';
import { type ReportFlags, reportCommand } from './commands/report.ts';
import { type RunFlags, runCommand } from './commands/run.ts';
import { type SandboxFlags, sandboxCommand } from './commands/sandbox.ts';
import { type TrafficFlags, trafficCommand } from './commands/traffic.ts';
import { validateCommand } from './commands/validate.ts';
import { brief, type CliDeps, type CliIo, EXIT } from './io.ts';
import { openFile } from './open.ts';
import { commandName, hintLines, painter } from './terminal.ts';

const DEFAULT_DEPS: CliDeps = { browserStatus, openFile };

const AFTER_HELP = `
Start here:
  agentrypoint demo               a tour: an agent shops on the built-in demo store, then on a broken one
  agentrypoint doctor             check this machine can run a test
  agentrypoint run --demo         test the built-in demo store: no site and no model needed
  agentrypoint init               write a starter journey file for your own store
  agentrypoint protocols <site>   read what a store offers AI assistants, without a browser
  agentrypoint traffic <log>      count the AI agents in your web server's access log

Exit codes: 0 done (for "run": every run passed), 1 a problem with the file or the result, 2 wrong usage.
Whatever a journey file says, the harness refuses every action it recognises that would pay or
place an order. Where that recognition can miss: docs/security.md, "Limits you should know about".
"sandbox" is a separate command. It places one test order, and only on a store that says it is a test
store: docs/sandbox.md.`;

const SANDBOX_HELP = `
The agent makes the journey as in "run" and stops at the payment page. Only then does a fixed script,
with no model, type a published test card and place one test order. It is refused unless the store
serves /.well-known/agentrypoint-sandbox.json, and refused when a key for live payments is found.
Run it only on a test copy of your own store. See docs/sandbox.md.

Exit codes: 0 the order was placed and is what the file expects, 1 anything else, 2 wrong usage.`;

const PROTOCOLS_HELP = `
Plain web requests, each sent under this tool's own name. No browser is started and no model is asked.
Each row is one thing the store serves, and says "ok", "problem", "not offered", "not known" or
"not checked". There is no score. See docs/cli.md.

Exit codes: 0 no row is a problem, 1 a row is a problem or the site could not be read, 2 wrong usage.`;

const DEMO_HELP = `
The tour makes two runs on the demo store, which is served from this machine: one on the shop as it
should be, and one on the same shop with a fault. It prints each step, then what stopped the second
run, why, and what to fix, and it writes a report for each run.

Exit codes: 0 the tour went as it should, 1 it did not or Chromium is missing, 2 wrong usage.`;

const MCP_HELP = `
An AI coding agent starts this command and speaks the Model Context Protocol to it on standard input
and output. It offers the demo, init, validate, run, doctor and traffic as tools the agent can call.
"sandbox" is not among them: a test order is placed by a person. See docs/mcp.md.

Exit codes: 0 the agent's program closed the connection, 1 there was no standard input, 2 wrong usage.`;

/**
 * What the command says when it is given nothing: what it is for, and the three commands to start
 * with. It is the first thing many people see, and it is not a mistake to have typed it.
 */
function start(io: CliIo): void {
  const paint = painter(io);
  io.out(paint.bold('AgentryPoint'));
  io.out('Tests whether an AI agent can complete a purchase journey on a store, and if not, where it stops');
  io.out('and what to fix.');
  io.out('');
  io.out('Three commands to start with:');
  const first: [string, string][] = [
    ['demo', 'a tour: an agent shops on the built-in demo store, then on a broken one'],
    ['doctor', 'check this machine can run a test'],
    ['init', 'write a starter journey file for your own store'],
  ];
  for (const line of hintLines(io, paint, first)) io.out(line);
  io.out('');
  io.out(`Every command and option: ${commandName(io)} --help`);
}

export async function main(argv: string[], io: CliIo, deps: CliDeps = DEFAULT_DEPS): Promise<number> {
  if (argv.length === 0) {
    start(io);
    return EXIT.OK;
  }
  let code: number = EXIT.OK;
  const strip = (text: string): string => text.replace(/\r?\n$/, '');

  const program = new Command();
  program
    .name('agentrypoint')
    .description(
      'Test whether an AI agent can complete a purchase journey on a store, and if not, where it stops.',
    )
    .version(ENGINE_VERSION, '-v, --version', 'print the engine version')
    .exitOverride()
    .configureOutput({
      writeOut: (text) => io.out(strip(text)),
      writeErr: (text) => io.err(strip(text)),
    })
    .showHelpAfterError('Run "agentrypoint --help" to see the commands.')
    .addHelpText('after', AFTER_HELP);

  program
    .command('demo')
    .description('a tour: an agent shops on the built-in demo store, then on the same store with a fault')
    .option('--fault <id>', 'the fault the second run should meet (default: consent-banner)')
    .option('--out <dir>', 'the folder for the two reports (default: .agentrypoint/demo-<time>)')
    .option('--open', "open the failing run's report in your default browser when the tour ends")
    .addHelpText('after', DEMO_HELP)
    .action(async (flags: DemoFlags) => {
      code = await demoCommand(io, deps, flags);
    });

  program
    .command('init')
    .description('write a starter journey file')
    .argument('[file]', 'the file to write', 'journey.yaml')
    .option('--site <address>', 'the https address of the store to test')
    .option('--force', 'replace the file if it exists')
    .action(async (file: string, flags: InitFlags) => {
      code = await initCommand(io, file, flags);
    });

  program
    .command('validate')
    .description('check a journey file, and list every problem with the path of the value at fault')
    .argument('<file>', 'the journey file')
    .action(async (file: string) => {
      code = await validateCommand(io, file);
    });

  program
    .command('run')
    .description('run a journey, print a pass rate for each agent and write report.html')
    .argument('[file]', 'the journey file (not needed with --demo)')
    .option('--demo', 'test the built-in demo store with a scripted agent: no site and no model needed')
    .option('--fault <id>', 'with --demo: the fault the demo store should have (default: none)')
    .option('--model <provider/model>', 'with --demo: let this model drive the browser instead of the script')
    .option('--runs <n>', 'how many times each agent runs, from 1 to 20 (default: what the file says)')
    .option('--out <dir>', 'the folder for evidence and the report (default: .agentrypoint/<journey>-<time>)')
    .option('--concurrency <n>', 'how many runs at once, from 1 to 8 (default: 1)')
    .option('--headed', 'show the browser window')
    .option('--allow-localhost', 'allow a site on this machine (localhost and 127.0.0.1)')
    .option('--embed-video', "put each run's video inside report.html, which makes the file large")
    .option('--no-steps', 'do not print each step as it happens: print one line for each run')
    .option('--open', 'open report.html in your default browser when the check ends')
    .action(async (file: string | undefined, flags: RunFlags) => {
      code = await runCommand(io, deps, file, flags);
    });

  program
    .command('report')
    .description('write report.html again from a folder that "run" wrote')
    .argument('<dir>', 'the folder holding summary.json and the run folders')
    .option('--out <file>', 'where to write the report (default: <dir>/report.html)')
    .option('--embed-video', "put each run's video inside the report, which makes the file large")
    .option('--brand-name <name>', 'a name to show in place of AgentryPoint')
    .option('--brand-logo <file>', 'an SVG logo to show in place of the AgentryPoint logo')
    .option('--brand-accent <colour>', 'an accent colour, as a hex value such as #F47870')
    .action(async (dir: string, flags: ReportFlags) => {
      code = await reportCommand(io, dir, flags);
    });

  program
    .command('protocols')
    .description(
      'read, without a browser, what a store offers an AI assistant: robots.txt, product data, protocols',
    )
    .argument('[site]', "the store's address (not needed with --demo)")
    .option(
      '--product <address>',
      "a product page, to read the product's data and compare what each interface says",
    )
    .option(
      '--agent-profile <address>',
      "your own UCP profile's address, which a call to a UCP catalogue must give",
    )
    .option('--allow-localhost', 'allow a site on this machine (localhost and 127.0.0.1)')
    .option('--demo', 'check the built-in demo store')
    .option(
      '--fault <id>',
      'with --demo: interface-mismatch, a shop whose interfaces disagree (default: none)',
    )
    .option('--json', 'print the result as JSON')
    .option('--out <dir>', 'also write the result to this folder, as protocols.json and protocols.md')
    .addHelpText('after', PROTOCOLS_HELP)
    .action(async (site: string | undefined, flags: ProtocolsFlags) => {
      code = await protocolsCommand(io, site, flags);
    });

  program
    .command('traffic')
    .description("count the requests in a web server's access log that name an AI agent")
    .argument('<file>', 'the access log')
    .option('--json', 'print the counts as JSON')
    .action(async (file: string, flags: TrafficFlags) => {
      code = await trafficCommand(io, file, flags);
    });

  program
    .command('sandbox')
    .description('place one test order on a store that declares itself a test store, and check the order')
    .argument('<file>', 'the sandbox file: a journey that stops before payment, and what the order should be')
    .option('--agent <n>', "which of the file's agents makes the journey, counted from 1 (default: 1)")
    .option('--allow-localhost', 'allow a test store on this machine (localhost and 127.0.0.1)')
    .option(
      '--out <dir>',
      'the folder for evidence and sandbox.json (default: .agentrypoint/<journey>-<time>)',
    )
    .option('--json', 'print the report as JSON, and nothing else')
    .addHelpText('after', SANDBOX_HELP)
    .action(async (file: string, flags: SandboxFlags) => {
      code = await sandboxCommand(io, deps, file, flags);
    });

  program
    .command('doctor')
    .description('check Node, Chromium and each model provider, without ever printing a key')
    .action(async () => {
      code = await doctorCommand(io, deps, process.version);
    });

  program
    .command('mcp')
    .description('serve these commands to an AI coding agent, as a Model Context Protocol server')
    .addHelpText('after', MCP_HELP)
    .action(async () => {
      code = await mcpCommand(io, deps, process.version);
    });

  try {
    await program.parseAsync(argv, { from: 'user' });
  } catch (error) {
    // Help and the version exit with 0; anything else commander raises is wrong usage.
    if (error instanceof CommanderError) return error.exitCode === 0 ? EXIT.OK : EXIT.USAGE;
    io.err(`agentrypoint: ${brief(error)}`);
    return EXIT.FAILED;
  }
  return code;
}
