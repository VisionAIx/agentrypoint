/**
 * Turns the bytes of a log file into lines for the counter, whatever is handing the bytes over:
 * a file on disk in the command line, a chosen file in a browser.
 *
 * It holds at most one line's worth of text at a time. A stretch with no line break that grows
 * past `TRAFFIC_MAX_LINE` is not a request line: it is counted once as not read and dropped as it
 * arrives, so a file with no line breaks cannot fill the memory.
 */
import { TRAFFIC_MAX_LINE, type TrafficCounter } from './traffic.ts';

/** What a file is, from its first bytes. `text` is anything else, read as UTF-8. */
export type LogKind = 'gzip' | 'zip' | 'utf-16le' | 'utf-16be' | 'text';

/** Tell a gzip file, a zip archive and UTF-16 text (what Windows PowerShell's `>` writes) from plain text. */
export function sniffLog(first: Uint8Array): LogKind {
  const [a, b, c, d] = first;
  if (a === 0x1f && b === 0x8b) return 'gzip';
  if (a === 0x50 && b === 0x4b && c === 0x03 && d === 0x04) return 'zip';
  if (a === 0xff && b === 0xfe) return 'utf-16le';
  if (a === 0xfe && b === 0xff) return 'utf-16be';
  return 'text';
}

export interface LineFeeder {
  /** Hand over the next piece of the file. */
  feed(chunk: Uint8Array): void;
  /** Say the file has ended, so its last line is counted. */
  end(): void;
}

/** Feed a file's bytes, a piece at a time, to a counter. */
export function createLineFeeder(
  counter: TrafficCounter,
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be' = 'utf-8',
): LineFeeder {
  const decoder = new TextDecoder(encoding);
  let rest = '';
  // True while inside a stretch that has already been counted as not read.
  let dropping = false;

  const take = (text: string): void => {
    let start = 0;
    for (;;) {
      const end = text.indexOf('\n', start);
      if (end === -1) break;
      if (dropping) dropping = false;
      else counter.add(start === 0 ? rest + text.slice(0, end) : text.slice(start, end));
      if (start === 0) rest = '';
      start = end + 1;
    }
    if (dropping) return;
    rest += text.slice(start);
    if (rest.length > TRAFFIC_MAX_LINE) {
      counter.skip();
      rest = '';
      dropping = true;
    }
  };

  return {
    feed(chunk) {
      take(decoder.decode(chunk, { stream: true }));
    },
    end() {
      take(decoder.decode());
      if (!dropping) counter.add(rest);
      rest = '';
    },
  };
}
