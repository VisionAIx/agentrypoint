import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { type Journey, JourneyValidationError, parseJourney } from '@agentrypoint/spec';
import { brief, type CliIo } from './io.ts';

/**
 * Read and check a journey file. On any problem the reasons are printed, one per line with the
 * path of the offending value first, and null is returned.
 */
export const loadJourney = (io: CliIo, file: string): Promise<Journey | null> =>
  loadFile(io, file, parseJourney, 'journey');

/** The same for a file of another kind, read by its own parser. */
export async function loadFile<T>(
  io: CliIo,
  file: string,
  parse: (text: string) => T,
  kind: string,
): Promise<T | null> {
  let text: string;
  try {
    text = await readFile(resolve(io.cwd, file), 'utf8');
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
    io.err(missing ? `${file}: there is no such file.` : `${file}: could not be read (${brief(error)}).`);
    return null;
  }
  try {
    return parse(text);
  } catch (error) {
    if (!(error instanceof JourneyValidationError)) throw error;
    io.err(`${file} is not a valid ${kind} file:`);
    for (const issue of error.issues) io.err(`  ${issue.path || '(document)'}: ${issue.message}`);
    return null;
  }
}
