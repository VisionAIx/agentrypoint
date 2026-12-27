import { lstat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { JourneyValidationError, parseJourney } from '@agentrypoint/spec';
import { brief, type CliIo, EXIT } from '../io.ts';
import { commandName } from '../terminal.ts';

export interface InitFlags {
  site?: string;
  force?: boolean;
}

const PLACEHOLDER_SITE = 'https://your-store.example';

/** A starter journey: short enough to read in one go, with every field a first run needs. */
export function starterJourney(site: string): string {
  return `# An AgentryPoint journey: one task an AI agent should be able to finish on your store.
# Check it with:  agentrypoint validate journey.yaml
# Run it with:    agentrypoint run journey.yaml

name: add-to-basket
site: ${JSON.stringify(site)}
goal: Find a t-shirt, choose size M, add it to the basket and open the basket.

# The run ends as soon as this step is reached: basket, checkout or payment.
# Whatever is set here, the harness refuses every action it recognises that would pay or place
# an order. Before the checkout it also types no customer details. Where recognising a payment
# step can miss: docs/security.md, "Limits you should know about".
stop_before: checkout

# A result is a pass rate, so each agent runs several times.
runs: 5

agents:
  # A model drives a browser. "default" uses the model named in AGENTRYPOINT_MODEL.
  - harness: playwright
    model: default

# Every check must hold on the final page for a run to pass.
success:
  - basket_has: { text: "t-shirt", size: "M" }

limits:
  max_steps: 30
  timeout_seconds: 240

# Other domains the agent may navigate to, for example a checkout on another domain.
allow_domains: []
`;
}

/** `agentrypoint init [file]`: write a starter journey file. */
export async function initCommand(io: CliIo, file: string | undefined, flags: InitFlags): Promise<number> {
  const name = file ?? 'journey.yaml';
  const path = resolve(io.cwd, name);
  const site = flags.site?.trim() || PLACEHOLDER_SITE;
  const text = starterJourney(site);

  try {
    parseJourney(text);
  } catch (error) {
    // Everything but the site is fixed text, so only the site can be wrong.
    const reason =
      error instanceof JourneyValidationError
        ? (error.issues.find((issue) => issue.path === 'site')?.message ?? brief(error))
        : brief(error);
    io.err(`"${site}" cannot be used as the site: it ${reason}.`);
    return EXIT.FAILED;
  }
  // Whether anything has the name, the name itself looked at and not followed: a link whose other
  // end is not there yet has it too, and a write would go through it and make the file elsewhere.
  const taken = await lstat(path).then(
    () => true,
    () => false,
  );
  if (taken && !flags.force) {
    io.err(`${name} already exists. Use --force to replace it, or give another file name.`);
    return EXIT.FAILED;
  }
  try {
    // Unless told to replace it, the file is made only if nothing has its name, so a file that
    // appeared since the look above is kept too.
    await writeFile(path, text, { encoding: 'utf8', flag: flags.force ? 'w' : 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST') {
      io.err(`${name} already exists. Use --force to replace it, or give another file name.`);
      return EXIT.FAILED;
    }
    io.err(`${name} could not be written: ${brief(error)}`);
    return EXIT.FAILED;
  }

  const command = commandName(io);
  const steps = [
    ...(site === PLACEHOLDER_SITE
      ? [['Set "site" in the file to your store, and "goal" to the task to test.']]
      : [['Read the file, and set "goal" to the task to test.']]),
    [
      'Give it a model. A run on your own store needs a model to drive the browser, and its key.',
      'Put both in a file named .env in this folder, for example:',
      '  AGENTRYPOINT_MODEL=openai/<model name>',
      '  OPENAI_API_KEY=<your key>',
    ],
    [`Check this machine and the key:  ${command} doctor`],
    [`Check the file:                  ${command} validate ${name}`],
    [`Run it:                          ${command} run ${name}`],
  ];
  io.out(`Wrote ${name}.`);
  io.out('');
  io.out('Next:');
  for (const [index, lines] of steps.entries()) {
    for (const [at, line] of lines.entries()) io.out(`  ${at === 0 ? `${index + 1}.` : '  '} ${line}`);
  }
  io.out('');
  io.out(`To see a run without a store or a model: ${command} demo`);
  return EXIT.OK;
}
