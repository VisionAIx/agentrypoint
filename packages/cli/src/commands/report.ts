import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { type ReportOptions, renderReport } from '@agentrypoint/report';
import type { CheckSummary } from '@agentrypoint/spec';
import { brief, type CliIo, EXIT } from '../io.ts';

export interface ReportFlags {
  out?: string;
  embedVideo?: boolean;
  brandName?: string;
  brandLogo?: string;
  brandAccent?: string;
}

function isSummary(value: unknown): value is CheckSummary {
  if (typeof value !== 'object' || value === null) return false;
  const summary = value as Partial<CheckSummary>;
  return (
    typeof summary.journey === 'string' && Array.isArray(summary.per_agent) && Array.isArray(summary.runs)
  );
}

/** `agentrypoint report <dir>`: write the HTML report again from a folder that `run` wrote. */
export async function reportCommand(io: CliIo, dir: string, flags: ReportFlags): Promise<number> {
  const folder = resolve(io.cwd, dir);
  let summary: unknown;
  try {
    summary = JSON.parse(await readFile(join(folder, 'summary.json'), 'utf8'));
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
    io.err(
      missing
        ? `There is no summary.json in ${dir}. Give the folder that "agentrypoint run" wrote its report to.`
        : `The summary.json in ${dir} could not be read: ${brief(error)}`,
    );
    return EXIT.FAILED;
  }
  if (!isSummary(summary)) {
    io.err(`The summary.json in ${dir} is not a check summary.`);
    return EXIT.FAILED;
  }

  const options: ReportOptions = { evidenceDir: folder, embedVideo: flags.embedVideo === true };
  if (flags.brandName || flags.brandLogo || flags.brandAccent) {
    const brand: NonNullable<ReportOptions['brand']> = { name: flags.brandName?.trim() || 'AgentryPoint' };
    if (flags.brandAccent) brand.accent = flags.brandAccent.trim();
    if (flags.brandLogo) {
      try {
        brand.logoSvg = await readFile(resolve(io.cwd, flags.brandLogo), 'utf8');
      } catch (error) {
        io.err(`The logo ${flags.brandLogo} could not be read: ${brief(error)}`);
        return EXIT.FAILED;
      }
    }
    options.brand = brand;
  }

  const target = flags.out ? resolve(io.cwd, flags.out) : join(folder, 'report.html');
  // The report links to each run's video and trace, from wherever it is written.
  options.reportDir = dirname(target);
  try {
    await writeFile(target, await renderReport(summary, options), 'utf8');
  } catch (error) {
    io.err(`The report could not be written: ${brief(error)}`);
    return EXIT.FAILED;
  }
  io.out(`Report: ${target}`);
  return EXIT.OK;
}
