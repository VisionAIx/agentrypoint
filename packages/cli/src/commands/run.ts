import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { demoJourney, FAULT_IDS, isFaultId } from '@agentrypoint/demo-store';
import { type DemoStoreServer, serveDemoStore } from '@agentrypoint/demo-store/serve';
import { renderReport } from '@agentrypoint/report';
import { runCheck } from '@agentrypoint/runner';
import {
  type AgentIdentity,
  type CheckSummary,
  FAILURE_CAUSES,
  FIDELITY_LABELS,
  JOURNEY_DEFAULTS,
  type Journey,
  passRateText,
  type RunEvent,
  type RunResult,
} from '@agentrypoint/spec';
import { brief, type CliIo, EXIT, loadEnvironment } from '../io.ts';
import { loadJourney } from '../journey-file.ts';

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
}

/** Where a run on this machine comes from. A report always says so. */
const ORIGIN = 'local';
const DEMO_MODEL_TIMEOUT_SECONDS = 300;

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

/** `20261206-142530`, in local time: sorts by time and is safe in a folder name. */
function stamp(now: Date): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  return (
    `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-` +
    `${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  );
}

/** Who ran: the agent, its model and whether it is the real product. Printed beside every pass rate. */
function describeAgent(agent: AgentIdentity): string {
  return `agent ${agent.profile}, model ${agent.model ?? 'none'}, fidelity "${FIDELITY_LABELS[agent.fidelity]}", origin ${ORIGIN}`;
}

function runLine(result: RunResult, done: number, total: number): string {
  // The profile and, when there is one, the model: two models on one profile are two agents.
  const who = `${result.agent.profile}${result.agent.model ? ` (${result.agent.model})` : ''}`;
  const head = `  run ${done} of ${total}  ${result.status.padEnd(6)}  ${who}`;
  const effort = `${result.effort.steps} ${result.effort.steps === 1 ? 'step' : 'steps'}, ${result.effort.seconds} s`;
  if (result.status === 'error') return `${head}  ${result.error ?? 'engine fault'}`;
  if (result.status === 'passed') return `${head}  ${effort}`;
  const cause = result.cause ? FAILURE_CAUSES[result.cause].label : 'no cause recorded';
  return `${head}  ${effort}  ${cause}${result.false_success ? ' (the agent claimed success)' : ''}`;
}

/**
 * A pass rate is over the runs that finished with a verdict, passed or failed. A run the engine
 * could not finish is in neither number: it is counted beside the rate as not completed, and with
 * no completed run there is no rate to print. The numbers are the summary's own, which is one entry
 * for each profile and model.
 */
function printSummary(io: CliIo, summary: CheckSummary): void {
  io.out('');
  io.out('Results');
  for (const entry of summary.per_agent) {
    const notCompleted = entry.not_completed ?? 0;
    const beside = notCompleted > 0 ? ` (${notCompleted} not completed)` : '';
    io.out(`  ${passRateText(entry.passed, entry.total)}${beside}: ${describeAgent(entry.agent)}`);
    if (notCompleted > 0) {
      io.out(
        notCompleted === 1
          ? '      1 run was not completed: the engine could not finish it. That is not a result about the site.'
          : `      ${notCompleted} runs were not completed: the engine could not finish them. That is not a result about the site.`,
      );
    }
    if (entry.top_cause) {
      const cause = FAILURE_CAUSES[entry.top_cause];
      io.out(`      Most common cause: ${cause.label}.`);
      io.out(`      Typical fix: ${cause.typical_fix}.`);
    }
    if (entry.false_successes > 0) {
      io.out(
        `      ${entry.false_successes} ${entry.false_successes === 1 ? 'run' : 'runs'} claimed success that the checks did not confirm.`,
      );
    }
  }
}

/** `agentrypoint run [file]`: run a check, print a pass rate for each agent and write `report.html`. */
export async function runCommand(io: CliIo, file: string | undefined, flags: RunFlags): Promise<number> {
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
  let store: DemoStoreServer | null = null;
  try {
    let journey: Journey;
    if (flags.demo) {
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
      journey = typeof runs === 'number' ? { ...loaded, runs } : loaded;
    }

    const outDir = resolve(
      io.cwd,
      flags.out ?? join('.agentrypoint', `${journey.name}-${stamp(new Date())}`),
    );
    await mkdir(outDir, { recursive: true });

    const total = journey.runs * journey.agents.length;
    io.out(`Journey: ${journey.name} on ${journey.site}`);
    io.out(`Goal: ${journey.goal}`);
    io.out(
      `${total} ${total === 1 ? 'run' : 'runs'}: ${journey.agents.length} ${journey.agents.length === 1 ? 'agent' : 'agents'}, ${journey.runs} each. ` +
        `${journey.stop_before ? `Stops before ${journey.stop_before}.` : 'No stop point.'} Nothing is ever paid for.`,
    );
    io.out('');

    let done = 0;
    const onEvent = (event: RunEvent): void => {
      if (event.type === 'run_finished') io.out(runLine(event.result, ++done, total));
    };
    const summary = await runCheck(journey, {
      outDir,
      env,
      origin: ORIGIN,
      headed: flags.headed === true,
      allowLocalhost: flags.demo === true || flags.allowLocalhost === true,
      ...(typeof concurrency === 'number' ? { concurrency } : {}),
      ...(io.signal ? { signal: io.signal } : {}),
      onEvent,
    });

    await writeFile(join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    const html = await renderReport(summary, { evidenceDir: outDir, embedVideo: flags.embedVideo === true });
    const reportPath = join(outDir, 'report.html');
    await writeFile(reportPath, html, 'utf8');

    printSummary(io, summary);
    io.out('');
    io.out(`Report: ${reportPath}`);
    if (io.signal?.aborted) {
      io.err(`Stopped early: ${summary.runs.length} of ${total} runs were started.`);
      return EXIT.FAILED;
    }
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
