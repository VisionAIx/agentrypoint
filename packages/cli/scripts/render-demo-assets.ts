/**
 * Draws the two pictures the README shows, from a real tour of the demo store:
 *
 *   docs/assets/demo.svg     the terminal during `agentrypoint demo`, as an animated SVG
 *   docs/assets/report.png   the top of the failing run's report, as Chromium shows it
 *
 *   node packages/cli/scripts/render-demo-assets.ts
 *
 * Run it by hand when the tour's words or the report's look change. It is not part of the tests:
 * it starts browsers and writes into the repository.
 *
 * Every line in the SVG is one the tour printed. Three things are changed so that the picture is
 * the same on any machine: the folder the tour ran in is shown as `.`, the demo store's port is
 * shown as its usual one, and pauses are added between the parts of the tour so that they can be
 * read. Within a run, the steps appear as far apart as they really were.
 */
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { main } from '../src/main.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ASSETS = join(ROOT, 'docs', 'assets');

/** The demo store's usual port, shown in place of the free port the tour was given. */
const PORT = 4150;
/** How many characters fit on a line of the terminal in the picture. The tour wraps one short of its terminal. */
const COLUMNS = 100;

interface Line {
  /** Milliseconds from the start of the tour to this line. */
  at: number;
  text: string;
}

/** Run the tour in a folder of its own, as if in a terminal, and keep each line with its time. */
async function tour(cwd: string): Promise<Line[]> {
  const lines: Line[] = [];
  const problems: string[] = [];
  const started = performance.now();
  const code = await main(['demo'], {
    cwd,
    env: {},
    out: (text) => lines.push({ at: performance.now() - started, text }),
    err: (text) => problems.push(text),
    loadEnvFile: () => {},
    isTerminal: true,
    columns: COLUMNS + 1,
  });
  if (code !== 0 || problems.length > 0) {
    throw new Error(`The tour did not finish as it should (exit ${code}): ${problems.join(' ')}`);
  }
  return lines;
}

/** Take out what belongs to this machine: the folder the tour ran in, and the port it was given. */
function scrubber(cwd: string): (text: string) => string {
  const folder = cwd.replaceAll('\\', '/');
  return (text) =>
    text
      .replaceAll('\\', '/')
      .replaceAll(folder, '.')
      .replaceAll(/127\.0\.0\.1:\d+/g, `127.0.0.1:${PORT}`);
}

const ESCAPE = String.fromCharCode(27);
const SGR = new RegExp(`${ESCAPE}\\[(\\d+)m`, 'g');

interface Span {
  text: string;
  classes: string[];
}

/** A line with terminal colours, as spans. Only the few codes the command uses are known. */
function spans(line: string): Span[] {
  const out: Span[] = [];
  let bold = false;
  let dim = false;
  let colour: string | null = null;
  let last = 0;
  const push = (text: string): void => {
    if (text === '') return;
    const classes = [bold ? 'b' : '', dim ? 'd' : '', colour ?? ''].filter(Boolean);
    out.push({ text, classes });
  };
  for (const match of line.matchAll(SGR)) {
    push(line.slice(last, match.index));
    last = match.index + match[0].length;
    const code = Number(match[1]);
    if (code === 1) bold = true;
    else if (code === 2) dim = true;
    else if (code === 22) bold = dim = false;
    else if (code === 39) colour = null;
    else if (code === 31) colour = 'r';
    else if (code === 32) colour = 'g';
    else if (code === 33) colour = 'y';
    else if (code === 36) colour = 'c';
    else throw new Error(`The tour used a terminal code this script does not draw: ${code}`);
  }
  push(line.slice(last));
  return out;
}

function xml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Seconds to wait before a line that starts a new part of the tour, so the part before it can be read. */
const PAUSES: [starts: string, seconds: number][] = [
  ['1 of 2', 0.6],
  ['2 of 2', 2.2],
  ['What stopped it', 1.6],
  ['The two reports', 4.5],
  ['Try another fault', 2.2],
  ['Test your own store', 1.8],
];

const FONT_SIZE = 12.5;
/** The width of one character: six tenths of the font's size, as the common fixed-width fonts are. */
const CHAR = FONT_SIZE * 0.602;
const LINE = 18;
const ROWS = 30;
const PAD = 18;
/** From the top of the scrolling part to the first row's baseline: a row scrolled off shows nothing below it. */
const FIRST = 14;
const BAR = 34;
const TYPE_AT = 0.5;
const TYPE_FOR = 1.0;
const OUTPUT_AT = 2.0;
const HOLD = 7;

function renderSvg(lines: Line[]): string {
  const command = 'agentrypoint demo';
  const plain = lines.map((line) => line.text.replaceAll(SGR, ''));

  // When each line is shown: as it was printed, later by the pauses before it.
  let pause = 0;
  const shownAt = lines.map((line, index) => {
    const text = plain[index] ?? '';
    for (const [starts, seconds] of PAUSES) if (text.startsWith(starts)) pause += seconds;
    return OUTPUT_AT + line.at / 1000 + pause;
  });
  const total = (shownAt.at(-1) ?? OUTPUT_AT) + HOLD;
  const percent = (seconds: number): string => `${Math.min(99.99, (seconds / total) * 100).toFixed(2)}%`;

  // Line 0 is the prompt and line 1 is blank, so the tour's first line is on row 2.
  const rowOf = (index: number): number => index + 2;
  const rowsInAll = rowOf(lines.length - 1) + 1;
  const scrollFor = (row: number): number => Math.max(0, row + 1 - ROWS) * LINE;
  const finalScroll = scrollFor(rowsInAll - 1);

  // Lines printed at the same moment share one rule.
  const moments = [...new Set(shownAt.map((seconds) => seconds.toFixed(2)))];
  const momentOf = (seconds: number): number => moments.indexOf(seconds.toFixed(2));
  const shows = moments
    .map((seconds, index) => {
      const at = percent(Number(seconds));
      return `@keyframes s${index}{0%{opacity:0}${at},100%{opacity:1}}.s${index}{animation-name:s${index}}`;
    })
    .join('\n');

  // The window scrolls when a line would be printed below its last row.
  const steps: string[] = ['0%{transform:translateY(0)}'];
  let scrolled = 0;
  for (const [index, seconds] of moments.entries()) {
    const lastLine = shownAt.findLastIndex((at) => momentOf(at) === index);
    const offset = scrollFor(rowOf(lastLine));
    if (offset === scrolled) continue;
    scrolled = offset;
    steps.push(`${percent(Number(seconds))}{transform:translateY(-${offset}px)}`);
  }
  steps.push(`100%{transform:translateY(-${finalScroll}px)}`);

  const width = Math.ceil(COLUMNS * CHAR + PAD * 2);
  const view = (ROWS - 1) * LINE + FIRST + 8;
  const top = BAR + 6;
  const height = top + view + 8;
  const y = (row: number): number => FIRST + row * LINE;

  const body = lines
    .map((line, index) => {
      if ((plain[index] ?? '') === '') return '';
      const content = spans(line.text)
        .map((span) =>
          span.classes.length > 0
            ? `<tspan class="${span.classes.join(' ')}">${xml(span.text)}</tspan>`
            : xml(span.text),
        )
        .join('');
      return `<text class="l s${momentOf(shownAt[index] ?? 0)}" x="${PAD}" y="${y(rowOf(index))}">${content}</text>`;
    })
    .filter(Boolean)
    .join('\n');

  const typed = [...command]
    .map((character, index) => `<tspan class="k k${index}">${xml(character)}</tspan>`)
    .join('');
  const keys = [...command]
    .map((_, index) => {
      const at = percent(TYPE_AT + (TYPE_FOR * (index + 1)) / command.length);
      return `@keyframes k${index}{0%{fill-opacity:0}${at},100%{fill-opacity:1}}.k${index}{animation-name:k${index}}`;
    })
    .join('\n');
  const description =
    'The terminal during the tour. An agent shops on the demo store and reaches the payment page in ' +
    'ten steps: the run passes. On the same store with a cookie banner over the page it fails at its ' +
    'first step. The tour then gives the step the run stopped at, the cause, the reason and the fix, ' +
    'says where the two reports are, and lists the commands that test a store of your own.';

  return `<svg xmlns="http://www.w3.org/2000/svg" xml:space="preserve" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="demo-title demo-desc">
<title id="demo-title">agentrypoint demo, as it prints in a terminal</title>
<desc id="demo-desc">${xml(description)}</desc>
<style>
text{font-family:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono","DejaVu Sans Mono",monospace;font-size:${FONT_SIZE}px;fill:#E9E4DE;white-space:pre}
.win{fill:#222B35}.edge{fill:none;stroke:#44505D}.top{fill:#2F3A46}.dot{fill:#F47870}
.name{fill:#CFD5DC;font-size:12px}
.b{font-weight:700;fill:#FFFFFF}.d{fill:#A9B2BD}.g{fill:#6FD0CD}.r{fill:#FF9DB4}.y{fill:#F2C879}.c{fill:#CDBFF2}
.d.b{fill:#A9B2BD}.g.b{fill:#6FD0CD}.r.b{fill:#FF9DB4}.y.b{fill:#F2C879}
.p{fill:#F47870}
.l,.k,.scroll{animation-duration:${total.toFixed(2)}s;animation-iteration-count:infinite;animation-timing-function:step-end}
.scroll{animation-name:scroll}
@keyframes scroll{${steps.join('')}}
${keys}
${shows}
@media (prefers-reduced-motion:reduce){.l,.k,.scroll{animation:none}}
</style>
<rect class="win" width="${width}" height="${height}" rx="10"/>
<path class="top" d="M0 10a10 10 0 0 1 10-10h${width - 20}a10 10 0 0 1 10 10v${BAR - 10}H0z"/>
<circle class="dot" cx="20" cy="${BAR / 2}" r="5.5"/><circle class="dot" cx="38" cy="${BAR / 2}" r="5.5"/><circle class="dot" cx="56" cy="${BAR / 2}" r="5.5"/>
<text class="name" x="${width / 2}" y="${BAR / 2 + 4}" text-anchor="middle">agentrypoint demo</text>
<clipPath id="demo-view"><rect x="0" y="${top}" width="${width}" height="${view}"/></clipPath>
<g clip-path="url(#demo-view)"><g transform="translate(0 ${top})">
<g class="scroll" transform="translate(0 -${finalScroll})">
<text x="${PAD}" y="${y(0)}"><tspan class="p">$</tspan> ${typed}</text>
${body}
</g>
</g></g>
<rect class="edge" x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10"/>
</svg>
`;
}

/** The report of the tour's failing run, with the port it was given shown as the usual one. */
async function failingReport(cwd: string): Promise<string> {
  const [check] = await readdir(join(cwd, '.agentrypoint'));
  const folder = join(cwd, '.agentrypoint', check ?? '');
  const run = (await readdir(folder)).find((name) => name.startsWith('2-'));
  if (!run) throw new Error('The tour wrote no folder for its second run.');
  const html = await readFile(join(folder, run, 'report.html'), 'utf8');
  const copy = join(folder, run, 'report-for-picture.html');
  // Only the port is changed. A report does not name the folder it was written to, and if one
  // ever did, no picture would be taken of it.
  if (html.replaceAll('\\', '/').includes(cwd.replaceAll('\\', '/'))) {
    throw new Error('The report names the folder it was written to, which a picture must not show.');
  }
  await writeFile(copy, html.replaceAll(/127\.0\.0\.1:\d+/g, `127.0.0.1:${PORT}`), 'utf8');
  return copy;
}

/** The top of the report as a reader first sees it: the pass rate, the cause, the fix and the screenshot. */
async function reportPicture(file: string, target: string): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 1000 },
      colorScheme: 'light',
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    await page.goto(pathToFileURL(file).href);
    const answer = await page.locator('section.why').first().boundingBox();
    if (!answer) throw new Error('The report has no answer block to take a picture of.');
    const height = Math.ceil(answer.y + answer.height + 30);
    await page.setViewportSize({ width: 1280, height });
    await page.screenshot({ path: target, clip: { x: 0, y: 0, width: 1280, height } });
    await context.close();
  } finally {
    await browser.close();
  }
}

const cwd = await mkdtemp(join(tmpdir(), 'agentrypoint-assets-'));
try {
  const scrub = scrubber(cwd);
  const lines = (await tour(cwd)).map((line) => ({ at: line.at, text: scrub(line.text) }));
  const svg = renderSvg(lines);
  // Nothing of this machine may be in a picture: no drive, no home folder.
  if (/(?<![A-Za-z])[A-Za-z]:\/(?!\/)|\/home\/|\/Users\//.test(svg)) {
    throw new Error('The picture of the terminal still names a folder of this machine.');
  }
  await writeFile(join(ASSETS, 'demo.svg'), svg, 'utf8');
  await reportPicture(await failingReport(cwd), join(ASSETS, 'report.png'));
  for (const name of ['demo.svg', 'report.png']) {
    const { size } = await stat(join(ASSETS, name));
    console.log(`docs/assets/${name}  ${Math.round(size / 1024)} KB`);
  }
} finally {
  await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
