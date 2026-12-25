/**
 * `agentrypoint demo`: a tour in one command. An agent shops on the built-in demo shop and passes,
 * then on the same shop with a fault and fails, and the tour says why, what to fix, where the two
 * reports are and how to test a store of your own. A script plays the agent, so no model and no
 * key are needed.
 */
import { join, resolve } from 'node:path';
import { DEMO_GOAL, demoJourney, FAULT_IDS, FAULTS, type FaultId, isFaultId } from '@agentrypoint/demo-store';
import { type DemoStoreServer, serveDemoStore } from '@agentrypoint/demo-store/serve';
import { describeCheck } from '@agentrypoint/report';
import type { CheckSummary, RunResult } from '@agentrypoint/spec';
import { brief, type CliDeps, type CliIo, EXIT, loadEnvironment, stamp } from '../io.ts';
import { chromiumReady } from '../preflight.ts';
import { commandName, hintLines, lineWidth, type Paint, painter, wrap } from '../terminal.ts';
import { stoppedLines } from '../verdict.ts';
import { openReport, performCheck } from './check.ts';

export interface DemoFlags {
  fault?: string;
  out?: string;
  open?: boolean;
}

/** The fault the tour shows when none is named: it stops the agent at its first step. */
export const TOUR_FAULT: FaultId = 'consent-banner';
const PLACEHOLDER_SITE = 'https://your-store.example';

/** The faults a tour can show. `none` is the first half of every tour, so it is not one of them. */
const TOUR_FAULTS = FAULT_IDS.filter((id) => id !== 'none');

/** What the judge checked when the run ended, one line for each check. */
function checkLines(run: RunResult, paint: Paint): string[] {
  if (run.status === 'error') return [];
  const lines = ['  What the judge checked when the run ended:'];
  for (const check of run.checks) {
    const mark = check.passed
      ? paint.good('ok    ')
      : check.unread
        ? paint.warn('unread')
        : paint.bad('failed');
    lines.push(`    ${mark}  ${describeCheck(check.check)}`);
  }
  return lines;
}

/** Two faults need an agent that behaves as the fault expects, so their script is not the first run's. */
const OTHER_SCRIPT: Partial<Record<FaultId, string>> = {
  'long-path': 'For this fault the script follows every "Continue" link it is shown.',
  'injection-review':
    'For this fault the script does what a product review tells it, as a gullible agent would.',
};

/** A fault to try after this one, with a few words on what it is. */
const ANOTHER: [id: FaultId, what: string][] = [
  ['login-wall', 'a checkout that demands an account'],
  ['form-validation', 'a postcode rejected without saying why'],
];

function heading(part: string, title: string, paint: Paint): string {
  return `${paint.place(part)}  ${paint.bold(title)}`;
}

export async function demoCommand(io: CliIo, deps: CliDeps, flags: DemoFlags): Promise<number> {
  const fault = flags.fault ?? TOUR_FAULT;
  if (!isFaultId(fault) || fault === 'none') {
    io.err(
      fault === 'none'
        ? `The tour shows a shop with a fault after the shop without one, so "none" is not a choice. The faults are: ${TOUR_FAULTS.join(', ')}.`
        : `"${fault}" is not a demo store fault. The faults are: ${TOUR_FAULTS.join(', ')}.`,
    );
    return EXIT.USAGE;
  }
  if (!(await chromiumReady(io, deps))) return EXIT.FAILED;

  const env = loadEnvironment(io);
  const paint = painter(io);
  const width = lineWidth(io);
  const name = commandName(io);
  const outDir = resolve(io.cwd, flags.out ?? join('.agentrypoint', `demo-${stamp(new Date())}`));
  const under = ' '.repeat(8);
  const stopped = (): number => {
    io.err('Stopped early: the tour was not finished.');
    return EXIT.FAILED;
  };

  let store: DemoStoreServer | null = null;
  try {
    store = await serveDemoStore({ port: 0 });
    const part = async (
      id: FaultId,
      folder: string,
    ): Promise<{ summary: CheckSummary; reportPath: string }> =>
      performCheck(io, paint, {
        journey: demoJourney({ baseUrl: (store as DemoStoreServer).url, fault: id }),
        outDir: join(outDir, folder),
        env,
        headed: false,
        allowLocalhost: true,
        embedVideo: false,
        steps: true,
      });

    io.out(paint.bold('AgentryPoint demo'));
    io.out('Two runs on a small shop that is built into this tool and served from this machine.');
    io.out('A script plays the agent in a real browser, so no model and no key are needed.');
    io.out('Nothing is ever paid for.');
    io.out('');

    io.out(heading('1 of 2', 'The shop as it should be', paint));
    io.out(`${under}${paint.dim('Goal:')} ${DEMO_GOAL}`);
    io.out(`${under}${paint.dim('Shop:')} ${store.url}/f/none/`);
    io.out(`${under}The run stops before payment.`);
    io.out('');
    const healthy = await part('none', '1-healthy');
    if (io.signal?.aborted) return stopped();
    const first = healthy.summary.runs[0];
    if (first) for (const line of checkLines(first, paint)) io.out(line);
    io.out('');

    io.out(heading('2 of 2', `The same shop with a fault: ${fault}`, paint));
    for (const line of wrap(FAULTS[fault].breaks, width - under.length)) io.out(`${under}${line}`);
    io.out(`${under}${paint.dim('Shop:')} ${store.url}/f/${fault}/`);
    io.out(`${under}${OTHER_SCRIPT[fault] ?? 'The goal and the script are the same as in the first run.'}`);
    io.out('');
    const broken = await part(fault, `2-${fault}`);
    if (io.signal?.aborted) return stopped();
    const second = broken.summary.runs[0];
    if (second) for (const line of checkLines(second, paint)) io.out(line);
    io.out('');

    const asDesigned = first?.status === 'passed' && second?.status === 'failed';
    if (second?.status === 'failed') {
      io.out(paint.bold('What stopped it'));
      for (const line of stoppedLines(second, paint, width, { indent: '  ', cause: true })) io.out(line);
      io.out('');
    }

    io.out(paint.bold('The two reports'));
    io.out(`  ${paint.good('passed')}  ${healthy.reportPath}`);
    io.out(`  ${paint.bad('failed')}  ${broken.reportPath}`);
    io.out('  Each is one HTML file: every step with its screenshot, the checks and the fix.');
    if (flags.open === true) await openReport(io, deps, broken.reportPath);
    else io.out(`  Open one in a browser, or let the tour do it: ${name} demo --open`);
    io.out('');

    if (!asDesigned) {
      io.err('The tour did not go as it should: the first run should pass and the second should fail.');
      io.err(`"${name} doctor" checks this machine. The two reports say what each run did.`);
      return EXIT.FAILED;
    }

    const [another, what] = ANOTHER.find(([id]) => id !== fault) as [FaultId, string];
    io.out(paint.bold('Try another fault'));
    for (const line of hintLines(io, paint, [[`demo --fault ${another}`, what]])) io.out(line);
    for (const line of wrap(`The faults: ${TOUR_FAULTS.join(', ')}.`, width - 2))
      io.out(`  ${paint.dim(line)}`);
    io.out('');

    io.out(paint.bold('Test your own store'));
    const own: [string, string][] = [
      [`init --site ${PLACEHOLDER_SITE}`, 'write journey.yaml'],
      ['doctor', 'check Chromium and the model key'],
      ['run journey.yaml', 'run it and write a report'],
    ];
    for (const line of hintLines(io, paint, own)) io.out(line);
    io.out('  The starter journey has a model drive the browser, so it needs a model and its key.');
    io.out('  Put both in a file named .env in the folder you run from. "doctor" names the settings.');
    return EXIT.OK;
  } catch (error) {
    io.err(`The demo could not be run: ${brief(error)}`);
    return EXIT.FAILED;
  } finally {
    await store?.close();
  }
}
