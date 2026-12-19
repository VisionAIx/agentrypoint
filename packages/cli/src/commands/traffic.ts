import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { createLineFeeder, createTrafficCounter, sniffLog, trafficLines } from '@agentrypoint/traffic';
import { brief, type CliIo, EXIT } from '../io.ts';

export interface TrafficFlags {
  json?: boolean;
}

/**
 * `agentrypoint traffic <file>`: count the requests in a web server's access log that name an AI
 * agent. The file is read a piece at a time on this machine and nothing is sent anywhere. A gzip
 * file is unpacked as it is read, whatever its name.
 */
export async function trafficCommand(io: CliIo, file: string, flags: TrafficFlags): Promise<number> {
  const path = resolve(io.cwd, file);
  const counter = createTrafficCounter();
  try {
    const head = new Uint8Array(4);
    const handle = await open(path, 'r');
    let kind: ReturnType<typeof sniffLog>;
    try {
      const { bytesRead } = await handle.read(head, 0, 4, 0);
      kind = sniffLog(head.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
    if (kind === 'zip') {
      io.err(`${file} is a zip archive. Unpack it and give the log inside.`);
      return EXIT.FAILED;
    }
    const feeder = createLineFeeder(counter, kind === 'utf-16le' || kind === 'utf-16be' ? kind : 'utf-8');
    const sink = async (source: AsyncIterable<Uint8Array>): Promise<void> => {
      for await (const chunk of source) feeder.feed(chunk);
    };
    if (kind === 'gzip') await pipeline(createReadStream(path), createGunzip(), sink);
    else await pipeline(createReadStream(path), sink);
    feeder.end();
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException | null)?.code === 'ENOENT';
    io.err(missing ? `There is no file at ${file}.` : `${file} could not be read: ${brief(error)}`);
    return EXIT.FAILED;
  }
  const report = counter.report();
  if (flags.json === true) io.out(JSON.stringify(report, null, 2));
  else for (const line of trafficLines(report)) io.out(line);
  // A file in which no line could be read is not a count of nothing: it is a file this does not read.
  return report.lines > 0 && report.unread === report.lines ? EXIT.FAILED : EXIT.OK;
}
