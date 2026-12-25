/**
 * How the command writes to a terminal: colour only where a person is reading, and nothing that
 * came from a tested page until it is safe to print.
 *
 * The words are the same with colour and without it, so output that is piped or kept by an
 * automated check reads the same on every machine.
 */
import { styleText } from 'node:util';
import type { CliIo } from './io.ts';

type Format = Parameters<typeof styleText>[0];

/** Paints text for the terminal. Without colour every method returns the text as it was given. */
export interface Paint {
  readonly colour: boolean;
  bold: (text: string) => string;
  dim: (text: string) => string;
  good: (text: string) => string;
  bad: (text: string) => string;
  warn: (text: string) => string;
  place: (text: string) => string;
}

function isSet(value: string | undefined): boolean {
  return value !== undefined && value !== '';
}

/**
 * Colour is used only when standard output is a terminal, `NO_COLOR` is not set, and the command is
 * not running in an automated check (`CI`). A terminal that calls itself `dumb` gets none either.
 */
export function wantsColour(io: CliIo): boolean {
  if (io.isTerminal !== true) return false;
  if (isSet(io.env.NO_COLOR)) return false;
  if (isSet(io.env.CI) && io.env.CI !== 'false' && io.env.CI !== '0') return false;
  return io.env.TERM !== 'dumb';
}

export function painter(io: CliIo): Paint {
  const colour = wantsColour(io);
  // The decision is made above, from what the command was given, so Node is told not to make its own.
  const paint =
    (format: Format) =>
    (text: string): string =>
      colour && text.trim() !== '' ? styleText(format, text, { validateStream: false }) : text;
  return {
    colour,
    bold: paint('bold'),
    dim: paint('dim'),
    good: paint('green'),
    bad: paint('red'),
    warn: paint('yellow'),
    place: paint('cyan'),
  };
}

/** The width used where none is known, as when the output is piped or kept by an automated check. */
const UNKNOWN_WIDTH = 100;

/**
 * How wide a wrapped line may be: the terminal's width when it says, and never very narrow or very
 * wide. Where there is no terminal the width is fixed, so the same run prints the same lines.
 */
export function lineWidth(io: CliIo): number {
  const columns = io.columns;
  if (io.isTerminal !== true || typeof columns !== 'number' || !Number.isFinite(columns) || columns <= 0) {
    return UNKNOWN_WIDTH;
  }
  return Math.max(60, Math.min(Math.floor(columns) - 1, 110));
}

const ESC = 0x1b;
const CSI = 0x9b;
const BELL = 0x07;
const STRING_END = 0x9c;

/** A character that moves the cursor, changes what the terminal does, or reorders what is shown. */
function unsafe(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) ||
    // Marks and overrides that change the direction text is shown in, and the separators that end a line.
    code === 0x200e ||
    code === 0x200f ||
    (code >= 0x202a && code <= 0x202e) ||
    code === 0x2028 ||
    code === 0x2029 ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  );
}

/** The index just past the escape sequence that starts at `at`. */
function afterEscape(text: string, at: number): number {
  let i = at + 1;
  const first = text.charCodeAt(at);
  const kind = first === CSI ? 0x5b : text.charCodeAt(i);
  if (first === ESC && !Number.isNaN(kind)) i += 1;
  if (kind === 0x5b) {
    // A control sequence: parameters, then intermediates, then one final character.
    while (i < text.length && text.charCodeAt(i) >= 0x30 && text.charCodeAt(i) <= 0x3f) i += 1;
    while (i < text.length && text.charCodeAt(i) >= 0x20 && text.charCodeAt(i) <= 0x2f) i += 1;
    if (i < text.length && text.charCodeAt(i) >= 0x40 && text.charCodeAt(i) <= 0x7e) i += 1;
    return i;
  }
  // `]`, `P`, `X`, `^` and `_` each start a string that runs to a bell or a string terminator.
  if (kind === 0x5d || kind === 0x50 || kind === 0x58 || kind === 0x5e || kind === 0x5f) {
    while (i < text.length) {
      const code = text.charCodeAt(i);
      if (code === BELL || code === STRING_END) return i + 1;
      if (code === ESC) return text.charCodeAt(i + 1) === 0x5c ? i + 2 : i;
      i += 1;
    }
    return i;
  }
  return i;
}

/**
 * Text that is safe to print. A control's name, an address or a note can come from the tested
 * page, and a page can put anything in them: an escape sequence that recolours the terminal, moves
 * the cursor over an earlier line or sets the window's title. Every escape sequence is taken out
 * whole, every other control character becomes a space, and runs of spaces are closed up.
 */
export function printable(value: unknown): string {
  const text = String(value ?? '');
  let out = '';
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === ESC || code === CSI) {
      i = afterEscape(text, i);
      continue;
    }
    out += unsafe(code) ? ' ' : text[i];
    i += 1;
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

/** Text cut to at most `max` characters, with three dots where it was cut. */
export function clip(text: string, max: number): string {
  const characters = Array.from(text);
  if (characters.length <= max) return text;
  return `${characters
    .slice(0, Math.max(1, max - 3))
    .join('')
    .trimEnd()}...`;
}

/** Text broken into lines of at most `width` characters, at spaces where there are any. */
export function wrap(text: string, width: number): string[] {
  const limit = Math.max(20, width);
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ').filter(Boolean)) {
    let rest = word;
    // A word longer than a line, such as an address, is broken where the line ends.
    while (rest.length > limit) {
      if (line) {
        lines.push(line);
        line = '';
      }
      lines.push(rest.slice(0, limit));
      rest = rest.slice(limit);
    }
    if (line && line.length + 1 + rest.length > limit) {
      lines.push(line);
      line = rest;
    } else {
      line = line ? `${line} ${rest}` : rest;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * The words a person types to run this command again, so that a line that suggests the next command
 * can be pasted as it is printed. Under `npx` that is `npx agentrypoint`. Run as the workspace's
 * script in a copy of the repository it is `pnpm agentrypoint`, and the entry point says when it is
 * a source file given to Node.
 */
export function commandName(io: CliIo): string {
  const agent = io.env.npm_config_user_agent ?? '';
  if (io.env.npm_command === 'exec' && /^npm\//.test(agent)) return 'npx agentrypoint';
  if (io.env.npm_lifecycle_event === 'agentrypoint' && /^pnpm\//.test(agent)) return 'pnpm agentrypoint';
  return io.command ?? 'agentrypoint';
}

/**
 * Commands worth running next, each with a few words on what it is for: in two columns, or with the
 * words under each command where a line would not hold both.
 */
export function hintLines(io: CliIo, paint: Paint, hints: [command: string, why: string][]): string[] {
  const name = commandName(io);
  const commands = hints.map(([command]) => `${name} ${command}`);
  const widest = Math.max(0, ...commands.map((command) => command.length));
  const fits = hints.every(([, why]) => 2 + widest + 3 + why.length <= lineWidth(io));
  return hints.flatMap(([, why], index) => {
    const command = commands[index] ?? '';
    return fits
      ? [`  ${paint.bold(command)}${' '.repeat(widest - command.length)}   ${paint.dim(why)}`]
      : [`  ${paint.bold(command)}`, `      ${paint.dim(why)}`];
  });
}
