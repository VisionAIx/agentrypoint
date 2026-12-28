/**
 * Running a check and showing it: what `run` and `demo` share. Each step is printed as it happens,
 * each run as it ends, and the evidence and the report are written where the caller says.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { renderJUnit, renderMarkdownSummary, renderReport } from '@agentrypoint/report';
import { runCheck } from '@agentrypoint/runner';
import type { CheckSummary, Journey, RunEvent } from '@agentrypoint/spec';
import { brief, type CliDeps, type CliIo } from '../io.ts';
import { placeLine, placeOf, runLine, stepLines } from '../live.ts';
import { lineWidth, type Paint } from '../terminal.ts';
import { ORIGIN } from '../verdict.ts';

export interface CheckRequest {
  journey: Journey;
  /** The folder for the evidence and the report. It is made if it is not there. */
  outDir: string;
  env: Record<string, string | undefined>;
  headed: boolean;
  allowLocalhost: boolean;
  /** How many runs at once. One when left out. */
  concurrency?: number;
  embedVideo: boolean;
  /** Print each step as it happens. Only done when the runs are made one at a time. */
  steps: boolean;
}

export interface CheckDone {
  summary: CheckSummary;
  reportPath: string;
  /** How many runs the journey asks for. Fewer are in the summary when the check was stopped. */
  total: number;
}

/**
 * Run the journey, print it as it goes, and write the result: `summary.json` and `report.html`, and
 * the same result as `summary.md` and `junit.xml` for a build system to show.
 */
export async function performCheck(io: CliIo, paint: Paint, request: CheckRequest): Promise<CheckDone> {
  const { journey, outDir } = request;
  await mkdir(outDir, { recursive: true });
  const total = journey.runs * journey.agents.length;
  const width = lineWidth(io);
  // Steps of runs made side by side would arrive mixed together, so only the runs are printed then.
  const live = request.steps && (request.concurrency ?? 1) === 1;

  let done = 0;
  let place: string | null = null;
  let stepsShown = false;
  let afterRun = false;
  const onEvent = (event: RunEvent): void => {
    if (event.type === 'run_started') {
      place = null;
      stepsShown = false;
      return;
    }
    if (event.type === 'step') {
      if (!live) return;
      if (afterRun) io.out('');
      afterRun = false;
      const at = placeOf(event.step.url, journey.site);
      if (at !== place) io.out(placeLine(at, paint, width));
      place = at;
      for (const line of stepLines(event.step, paint, width)) io.out(line);
      stepsShown = true;
      return;
    }
    if (stepsShown) io.out('');
    io.out(runLine(event.result, ++done, total, paint));
    afterRun = live;
    stepsShown = false;
  };

  const summary = await runCheck(journey, {
    outDir,
    env: request.env,
    origin: ORIGIN,
    headed: request.headed,
    allowLocalhost: request.allowLocalhost,
    ...(request.concurrency !== undefined ? { concurrency: request.concurrency } : {}),
    ...(io.signal ? { signal: io.signal } : {}),
    onEvent,
  });

  await writeFile(join(outDir, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  const html = await renderReport(summary, { evidenceDir: outDir, embedVideo: request.embedVideo });
  const reportPath = join(outDir, 'report.html');
  await writeFile(reportPath, html, 'utf8');
  await writeFile(join(outDir, 'summary.md'), renderMarkdownSummary(summary), 'utf8');
  await writeFile(join(outDir, 'junit.xml'), renderJUnit(summary), 'utf8');
  return { summary, reportPath, total };
}

/** A path as it is typed after a command: from the current folder where it is inside it, and quoted when it has a space. */
export function typed(io: CliIo, path: string): string {
  const rel = relative(io.cwd, path);
  const short = rel !== '' && !rel.startsWith('..') && !isAbsolute(rel) ? rel : path;
  return /\s/.test(short) ? `"${short}"` : short;
}

/**
 * Open a report in the default browser, because `--open` asked for it. A report that cannot be
 * opened is not a failed check: the reason is printed and the path is still there to open by hand.
 */
export async function openReport(io: CliIo, deps: CliDeps, reportPath: string): Promise<void> {
  if (!deps.openFile) {
    io.err('The report cannot be opened from here. Open the file above in a browser.');
    return;
  }
  try {
    await deps.openFile(reportPath);
    io.out('Opening the report in your default browser.');
  } catch (error) {
    io.err(`The report could not be opened: ${brief(error)} Open the file above in a browser.`);
  }
}
