import { join, resolve } from 'node:path';
import { demoJourney, FAULT_IDS, isFaultId } from '@agentrypoint/demo-store';
import { type DemoStoreServer, serveDemoStore } from '@agentrypoint/demo-store/serve';
import { type CheckSummary, JOURNEY_DEFAULTS, type Journey } from '@agentrypoint/spec';
import { brief, type CliDeps, type CliIo, EXIT, loadEnvironment, stamp } from '../io.ts';
import { loadJourney } from '../journey-file.ts';
import { chromiumReady } from '../preflight.ts';
import { hintLines, lineWidth, painter } from '../terminal.ts';
import { resultsLines } from '../verdict.ts';
import { openReport, performCheck, typed } from './check.ts';

export interface RunFlags {
  demo?: boolean;
  fault?: string;
  model?: string;
  runs?: string;
  out?: string;
  headed?: boolean;
  allowLocalhost?: boolean;
  concurrency?: string;
  embedVideo?: boolean;
  /** Commander's name for `--no-steps`: true unless the option was given. */
  steps?: boolean;
  open?: boolean;
}

const DEMO_MODEL_TIMEOUT_SECONDS = 300;
const PLACEHOLDER_SITE = 'https://your-store.example';

function wholeNumber(
  text: string | undefined,
  name: string,
  min: number,
  max: number,
): number | string | null {
  if (text === undefined) return null;
  if (!/^\d+$/.test(text.trim())) return `--${name} must be a whole number from ${min} to ${max}.`;
  const value = Number(text);
  if (value < min || value > max) return `--${name} must be a whole number from ${min} to ${max}.`;
  return value;
}

/** The one or two commands worth running after this check, each with what it is for. */
function nextCommands(
  io: CliIo,
  summary: CheckSummary,
  from: { demo: boolean; fault: string; file: string | undefined; outDir: string },
): [command: string, why: string][] {
  const own: [string, string] = [`init --site ${PLACEHOLDER_SITE}`, 'start a journey for your own store'];
  if (from.demo) {
    if (from.fault === 'none') {
      return [['run --demo --fault consent-banner', 'a run that fails, and what stopped it'], own];
    }
    const other = from.fault === 'login-wall' ? 'form-validation' : 'login-wall';
    return [[`run --demo --fault ${other}`, 'the same shop with another fault'], own];
  }
  const file = from.file ? typed(io, resolve(io.cwd, from.file)) : 'journey.yaml';
  const again: [string, string] = [
    `report ${typed(io, from.outDir)} --embed-video`,
    'the report again, with each video inside it',
  ];
  if (summary.runs.some((run) => run.status === 'failed')) {
    return [[`run ${file} --headed --runs 1`, 'watch one run in a browser window'], again];
  }
  if (summary.runs.some((run) => run.status === 'error')) {
    return [['doctor', 'check Chromium and the model key on this machine'], again];
  }
  return [again];
}

/** `agentrypoint run [file]`: run a check, print a pass rate for each agent and write `report.html`. */
export async function runCommand(
  io: CliIo,
  deps: CliDeps,
  file: string | undefined,
  flags: RunFlags,
): Promise<number> {
  if (flags.demo && file) {
    io.err('Give a journey file or --demo, not both.');
    return EXIT.USAGE;
  }
  if (!flags.demo && !file) {
    io.err('Give a journey file, or use --demo to test the built-in demo store.');
    return EXIT.USAGE;
  }
  if (!flags.demo && (flags.fault !== undefined || flags.model !== undefined)) {
    io.err('--fault and --model only apply to --demo. A journey file names its own site and agents.');
    return EXIT.USAGE;
  }
  const runs = wholeNumber(flags.runs, 'runs', 1, 20);
  const concurrency = wholeNumber(flags.concurrency, 'concurrency', 1, 8);
  for (const problem of [runs, concurrency]) {
    if (typeof problem === 'string') {
      io.err(problem);
      return EXIT.USAGE;
    }
  }
  const fault = flags.fault ?? 'none';
  if (!isFaultId(fault)) {
    io.err(`"${fault}" is not a demo store fault. The faults are: ${FAULT_IDS.join(', ')}.`);
    return EXIT.USAGE;
  }

  const env = loadEnvironment(io);
  const paint = painter(io);
  let store: DemoStoreServer | null = null;
  try {
    let journey: Journey;
    if (flags.demo) {
      if (!(await chromiumReady(io, deps))) return EXIT.FAILED;
      store = await serveDemoStore({ port: 0 });
      const model = flags.model?.trim();
      journey = demoJourney({
        baseUrl: store.url,
        fault,
        // The script always does the same thing, so one run says it all. A model does not.
        runs: typeof runs === 'number' ? runs : model ? JOURNEY_DEFAULTS.runs : 1,
        ...(model ? { agents: [{ harness: 'playwright' as const, model }] } : {}),
      });
      if (model) journey.limits = { ...journey.limits, timeout_seconds: DEMO_MODEL_TIMEOUT_SECONDS };
      io.out(`Demo store started on ${store.url} with fault "${fault}". It stops when this command ends.`);
    } else {
      const loaded = await loadJourney(io, file as string);
      if (!loaded) return EXIT.FAILED;
      // A file with a mistake in it is reported first: that is true on any machine.
      if (!(await chromiumReady(io, deps))) return EXIT.FAILED;
      journey = typeof runs === 'number' ? { ...loaded, runs } : loaded;
    }

    const outDir = resolve(
      io.cwd,
      flags.out ?? join('.agentrypoint', `${journey.name}-${stamp(new Date())}`),
    );

    const total = journey.runs * journey.agents.length;
    io.out(`${paint.bold('Journey:')} ${journey.name} on ${journey.site}`);
    io.out(`${paint.bold('Goal:')} ${journey.goal}`);
    io.out(
      `${total} ${total === 1 ? 'run' : 'runs'}: ${journey.agents.length} ${journey.agents.length === 1 ? 'agent' : 'agents'}, ${journey.runs} each. ` +
        `${journey.stop_before ? `Stops before ${journey.stop_before}.` : 'No stop point.'} Nothing is ever paid for.`,
    );
    io.out('');

    const { summary, reportPath } = await performCheck(io, paint, {
      journey,
      outDir,
      env,
      headed: flags.headed === true,
      allowLocalhost: flags.demo === true || flags.allowLocalhost === true,
      ...(typeof concurrency === 'number' ? { concurrency } : {}),
      embedVideo: flags.embedVideo === true,
      steps: flags.steps !== false,
    });

    for (const line of resultsLines(summary, paint, lineWidth(io))) io.out(line);
    io.out('');
    io.out(`${paint.bold('Report:')} ${reportPath}`);
    if (io.signal?.aborted) {
      io.err(`Stopped early: ${summary.runs.length} of ${total} runs were started.`);
      return EXIT.FAILED;
    }
    if (flags.open === true) await openReport(io, deps, reportPath);
    io.out('');
    io.out(paint.bold('Next:'));
    const from = { demo: flags.demo === true, fault, file, outDir };
    for (const line of hintLines(io, paint, nextCommands(io, summary, from))) io.out(line);
    return summary.runs.length === total && summary.runs.every((run) => run.status === 'passed')
      ? EXIT.OK
      : EXIT.FAILED;
  } catch (error) {
    io.err(`The check could not be run: ${brief(error)}`);
    return EXIT.FAILED;
  } finally {
    await store?.close();
  }
}
