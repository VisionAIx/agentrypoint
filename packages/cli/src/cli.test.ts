/**
 * Tests of the command line. Most run `main` in-process with their own folder, environment and
 * output; a few start the real `bin.ts` under plain Node, to prove the entry point itself works.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { gzipSync } from 'node:zlib';
import { type DemoStoreServer, serveDemoStore } from '@agentrypoint/demo-store/serve';
import type { CheckSummary } from '@agentrypoint/spec';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { CliDeps, CliIo } from './io.ts';
import { main } from './main.ts';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = join(HERE, 'bin.ts');
const JOURNEYS = resolve(HERE, '../../../journeys');

let work: string;

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'agentrypoint-cli-'));
});

afterAll(async () => {
  if (work) await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

interface Result {
  code: number;
  out: string;
  err: string;
  all: string;
}

const browserOk: CliDeps = {
  browserStatus: async () => ({ ok: true, version: '1.2.3', detail: 'Chromium 1.2.3 starts.' }),
};

const NOT_INSTALLED = 'Chromium is not installed. Install it with: npx playwright@1.65.2 install chromium';
/** A machine on which Chromium was never installed. */
const noBrowser: CliDeps = {
  browserStatus: async () => ({ ok: false, version: null, detail: NOT_INSTALLED }),
};
/** What the command prints, once, when Chromium is not installed. */
const INSTALL_FIRST = [
  'Chromium is not installed. No run can start without it. Install it with:',
  '',
  '  npx playwright@1.65.2 install chromium',
  '',
  'It is a separate download, made once. Then run this command again.',
].join('\n');

const ESCAPE = String.fromCharCode(27);
/** The lines a run prints for its steps, with each step's time taken out: it differs from run to run. */
function stepLinesOf(out: string): string[] {
  return out
    .split('\n')
    .filter((line) => /^ {7}on \S|^ {2}[ \d]{2}\d {2}\S|^ {15}\S/.test(line))
    .map((line) => line.replace(/ +[\d.]+ m?s$/, ' <time>'));
}
/** The lines that suggest what to run next: each command, padded to the widest, then what it is for. */
function hints(...pairs: [command: string, why: string][]): string[] {
  const widest = Math.max(...pairs.map(([command]) => command.length));
  return pairs.map(([command, why]) => `  ${command.padEnd(widest)}   ${why}`);
}
/** A step line as it is printed without colour and with its time taken out. */
function stepRow(index: number, verb: string, what: string, outcome = 'ok'): string {
  return `  ${String(index).padStart(3)}  ${verb.padEnd(7)} ${what.padEnd(54)}  ${outcome} <time>`;
}

/** Run the command in-process, in its own folder with its own environment. */
async function cli(
  argv: string[],
  options: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    deps?: CliDeps;
    /** Sees each line as the command prints it. */
    onOut?: (line: string) => void;
    /** Standard output is a terminal this many characters wide. Left out, it is not a terminal. */
    terminal?: number;
  } = {},
): Promise<Result> {
  const out: string[] = [];
  const err: string[] = [];
  const env = options.env ?? {};
  const io: CliIo = {
    cwd: options.cwd ?? work,
    env,
    out: (line) => {
      out.push(line);
      options.onOut?.(line);
    },
    err: (line) => err.push(line),
    // What `process.loadEnvFile` does, into this test's environment instead of the process's.
    loadEnvFile: (path) => {
      for (const [name, value] of Object.entries(parseEnv(readFileSync(path, 'utf8')))) {
        if (env[name] === undefined) env[name] = value;
      }
    },
    ...(options.terminal !== undefined ? { isTerminal: true, columns: options.terminal } : {}),
  };
  const code = await main(argv, io, options.deps ?? browserOk);
  return { code, out: out.join('\n'), err: err.join('\n'), all: [...out, ...err].join('\n') };
}

/**
 * Run the real entry point under plain Node, with the named variables removed from its environment.
 * `nodeOptions` go to Node itself, before the entry point.
 */
function bin(argv: string[], cwd: string, unset: string[] = [], nodeOptions: string[] = []): Promise<Result> {
  const env = { ...process.env };
  for (const name of unset) delete env[name];
  return new Promise((done) => {
    execFile(
      process.execPath,
      [...nodeOptions, BIN, ...argv],
      { cwd, env, timeout: 90_000 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
        done({ code, out: stdout, err: stderr, all: `${stdout}\n${stderr}` });
      },
    );
  });
}

async function folder(name: string, files: Record<string, string> = {}): Promise<string> {
  const path = join(work, name);
  await mkdir(path, { recursive: true });
  for (const [file, text] of Object.entries(files)) await writeFile(join(path, file), text, 'utf8');
  return path;
}

const GOOD = `name: add-to-basket
site: https://store.example
goal: Add a t-shirt to the basket.
agents:
  - harness: playwright
success:
  - url_contains: /cart
`;

describe('validate', () => {
  test('exits 1 and names the path of every problem in a bad file', async () => {
    const cwd = await folder('validate-bad', {
      'bad.yaml':
        'name: Bad Name\nsite: http://store.example\ngoal: x\nruns: 50\nagents:\n  - harness: telepathy\nsuccess: []\n',
    });
    const result = await cli(['validate', 'bad.yaml'], { cwd });
    expect(result.code).toBe(1);
    expect(result.out).toBe('');
    expect(result.err).toContain('bad.yaml is not a valid journey file:');
    for (const path of ['name:', 'site:', 'runs:', 'agents.0.harness:', 'success:']) {
      expect(result.err).toContain(`  ${path}`);
    }
    expect(result.err).toContain('runs: Too big');
  });

  test('exits 1 for a file that is missing or is not YAML', async () => {
    const cwd = await folder('validate-missing', { 'broken.yaml': 'name: [unclosed\n' });
    const missing = await cli(['validate', 'nowhere.yaml'], { cwd });
    expect(missing).toMatchObject({ code: 1, err: 'nowhere.yaml: there is no such file.' });
    const broken = await cli(['validate', 'broken.yaml'], { cwd });
    expect(broken.code).toBe(1);
    expect(broken.err).toContain('(document): not valid YAML');
  });

  test('exits 0 for a good file and says what it will do, with the defaults filled in', async () => {
    const cwd = await folder('validate-good', { 'journey.yaml': GOOD });
    const result = await cli(['validate', 'journey.yaml'], { cwd });
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toBe(
      'journey.yaml is valid: "add-to-basket" on https://store.example, 1 agent, 5 runs each, stops before payment.',
    );
  });

  test('a valid file that cannot run yet is still valid, with a note saying why', async () => {
    const cwd = await folder('validate-notes', {
      'journey.yaml': GOOD.replace('harness: playwright', 'harness: claude-in-chrome\n  - harness: scripted'),
    });
    const result = await cli(['validate', 'journey.yaml'], { cwd });
    expect(result.code).toBe(0);
    expect(result.out).toContain('Note: agents.0 uses the "claude-in-chrome" harness, which is planned');
    expect(result.out).toContain('Note: agents.1 is scripted but has no script');
  });

  test('the real entry point exits 1 with the issue path, under plain Node', async () => {
    const cwd = await folder('validate-bin', { 'bad.yaml': GOOD.replace('https://', 'http://') });
    const result = await bin(['validate', 'bad.yaml'], cwd);
    expect(result.code).toBe(1);
    expect(result.err).toContain('  site: must be an https address');
    const good = await bin(['validate', 'bad.yaml', '--help'], cwd);
    expect(good.code).toBe(0);
  });
});

describe('journey templates', () => {
  test('every template in the journeys folder passes validate', async () => {
    const files = (await readdir(JOURNEYS)).filter((file) => file.endsWith('.yaml')).sort();
    expect(files).toEqual([
      'demo-store-sandbox.yaml',
      'demo-store.yaml',
      'shopify-add-to-basket.yaml',
      'woocommerce-add-to-basket.yaml',
    ]);
    // The sandbox file is not one that `run` or `validate` reads. Its own tests are below.
    for (const file of files.filter((name) => name !== 'demo-store-sandbox.yaml')) {
      const result = await cli(['validate', file], { cwd: JOURNEYS });
      expect(result.err, file).toBe('');
      expect(result.code, file).toBe(0);
      expect(result.out, file).not.toContain('Note:');
    }
  });

  test('the demo store template runs as written against the demo store on its usual port', async () => {
    let store: DemoStoreServer;
    try {
      store = await serveDemoStore({ port: 4150 });
    } catch {
      // Something else on this machine has the port. The template is still checked by validate above.
      console.warn('Port 4150 is in use, so the demo store template was not run.');
      return;
    }
    try {
      const out = await folder('template-demo');
      const result = await cli(
        ['run', join(JOURNEYS, 'demo-store.yaml'), '--allow-localhost', '--runs', '1', '--out', out],
        { cwd: JOURNEYS },
      );
      expect(result.all).toContain('1 of 1 passed');
      expect(result.code).toBe(0);
    } finally {
      await store.close();
    }
  });
});

describe('sandbox', () => {
  let store: DemoStoreServer;
  let sample: string;

  beforeAll(async () => {
    store = await serveDemoStore({ port: 0 });
    const template = await readFile(join(JOURNEYS, 'demo-store-sandbox.yaml'), 'utf8');
    expect(template).toContain('http://localhost:4150/sandbox/');
    sample = template.replace('http://localhost:4150/', new URL('/', store.url).href);
  });
  afterAll(() => store.close());

  test('places one test order with the sample file, says what came of it and exits 0', async () => {
    const cwd = await folder('sandbox-sample', { 'order.yaml': sample });
    const result = await cli(['sandbox', 'order.yaml', '--allow-localhost', '--out', 'evidence'], { cwd });
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    expect(result.out).toMatch(/A test order was placed: TEST-[\w.-]+\. The store says it is: paid\./);
    expect(result.out).toContain('matches      total: 20.15, as the file expects');
    expect(result.out).toContain('Webhooks: order.created delivered, order.paid delivered');
    expect(result.out).toContain(`Report: ${join(cwd, 'evidence', 'sandbox.json')}`);
    const report = JSON.parse(await readFile(join(cwd, 'evidence', 'sandbox.json'), 'utf8'));
    expect(report).toMatchObject({ version: 1, status: 'placed', passed: true, pressed: true });
    expect(existsSync(join(cwd, 'evidence', report.run.run_id, 'result.json'))).toBe(true);
  });

  test('says that Chromium is missing before anything is started', async () => {
    const cwd = await folder('sandbox-no-browser', { 'order.yaml': sample });
    const before = store.requests.length;
    const result = await cli(['sandbox', 'order.yaml', '--allow-localhost'], { cwd, deps: noBrowser });
    expect(result).toMatchObject({ code: 1, out: '', err: INSTALL_FIRST });
    expect(store.requests).toHaveLength(before);
    expect(existsSync(join(cwd, '.agentrypoint'))).toBe(false);
  });

  test('exits 1 when the order is not what the file expects, and prints only the report with --json', async () => {
    const cwd = await folder('sandbox-differs', { 'order.yaml': sample.replace('tax: 3.36', 'tax: 4.00') });
    const result = await cli(['sandbox', 'order.yaml', '--allow-localhost', '--json'], { cwd });
    expect(result.code).toBe(1);
    const report = JSON.parse(result.out);
    expect(report).toMatchObject({ status: 'placed', passed: false });
    expect(report.checks).toContainEqual({
      field: 'tax',
      against: 'file',
      state: 'differs',
      expected: 4,
      actual: 3.36,
    });
    const [made] = await readdir(join(cwd, '.agentrypoint'));
    expect(made).toMatch(/^demo-store-sandbox-\d{8}-\d{6}$/);
  });

  test('is refused at a shop that is not the test shop, and exits 1', async () => {
    const cwd = await folder('sandbox-refused', {
      'order.yaml': sample
        .replace('/sandbox/', '/f/none/')
        .replace('M (12 in stock)', 'M')
        .replace('      - type: [Discount code, TEST10]\n      - click: Apply code\n', ''),
    });
    const result = await cli(['sandbox', 'order.yaml', '--allow-localhost'], { cwd });
    expect(result.code).toBe(1);
    expect(result.out).toContain('Refused (not_in_test_shop).');
    expect(result.out).toContain('No order was placed.');
  });

  test('is refused on this machine without --allow-localhost', async () => {
    const cwd = await folder('sandbox-local', { 'order.yaml': sample });
    const result = await cli(['sandbox', 'order.yaml'], { cwd });
    expect(result.code).toBe(1);
    expect(result.out).toContain('Refused (');
    expect(result.out).toContain('--allow-localhost');
  });

  test('says what is wrong with the file, and which agents it has', async () => {
    const cwd = await folder('sandbox-files', {
      'order.yaml': sample,
      'bad.yaml': `${sample.replace('stop_before: payment', 'stop_before: checkout')}card: 4111\n`,
    });
    const missing = await cli(['sandbox', 'nowhere.yaml'], { cwd });
    expect(missing).toMatchObject({ code: 1, err: 'nowhere.yaml: there is no such file.' });
    const bad = await cli(['sandbox', 'bad.yaml'], { cwd });
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('bad.yaml is not a valid sandbox file:');
    expect(bad.err).toMatch(/unrecognized key/i);
    for (const agent of ['0', '2', 'one']) {
      const result = await cli(['sandbox', 'order.yaml', '--agent', agent], { cwd });
      expect(result, agent).toMatchObject({
        code: 2,
        err: '--agent must be the number of an agent in the file: 1.',
      });
    }
    expect(await cli(['sandbox'], { cwd })).toMatchObject({ code: 2 });
  });

  test('is the only way in: "run" does not read its file and has none of its words', async () => {
    const plain = sample.replace(/^expect:\n(?: .*\n)+/m, '');
    expect(plain).not.toContain('expect:');
    const cwd = await folder('sandbox-run', {
      'order.yaml': sample,
      'empty.yaml': `${plain}\nexpect:\n`,
      'journey.yaml': plain,
    });
    for (const file of ['order.yaml', 'empty.yaml']) {
      for (const command of ['run', 'validate']) {
        const result = await cli([command, file, ...(command === 'run' ? ['--allow-localhost'] : [])], {
          cwd,
        });
        expect(result.code).toBe(1);
        expect(result.err).toMatch(/unrecognized key.*expect/i);
      }
    }
    // And the other way round: a file for `run` places no order.
    expect((await cli(['validate', 'journey.yaml'], { cwd })).code).toBe(0);
    const refused = await cli(['sandbox', 'journey.yaml', '--allow-localhost'], { cwd });
    expect(refused.code).toBe(1);
    expect(refused.err).toContain('expect: is missing');
    const help = await cli(['run', '--help'], { cwd });
    expect(help.out).not.toMatch(/sandbox|test order|\bcard\b/i);
    expect((await cli(['run', 'order.yaml', '--sandbox'], { cwd })).code).toBe(2);
  });
});

describe('init', () => {
  test('writes a starter journey that is valid as written', async () => {
    const cwd = await folder('init');
    const result = await cli(['init'], { cwd });
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain('Wrote journey.yaml.');
    // What a run on a store of your own needs is said here, before the first run fails for want of it.
    expect(result.out.split('\n')).toEqual([
      'Wrote journey.yaml.',
      '',
      'Next:',
      '  1. Set "site" in the file to your store, and "goal" to the task to test.',
      '  2. Give it a model. A run on your own store needs a model to drive the browser, and its key.',
      '     Put both in a file named .env in this folder, for example:',
      '       AGENTRYPOINT_MODEL=openai/<model name>',
      '       OPENAI_API_KEY=<your key>',
      '  3. Check this machine and the key:  agentrypoint doctor',
      '  4. Check the file:                  agentrypoint validate journey.yaml',
      '  5. Run it:                          agentrypoint run journey.yaml',
      '',
      'To see a run without a store or a model: agentrypoint demo',
    ]);
    expect(await readFile(join(cwd, 'journey.yaml'), 'utf8')).toContain('stop_before: checkout');
    expect((await cli(['validate', 'journey.yaml'], { cwd })).code).toBe(0);
  });

  test('takes the site and the file name, and does not replace a file unless told to', async () => {
    const cwd = await folder('init-site');
    const first = await cli(['init', 'shop.yaml', '--site', 'https://shop.example'], { cwd });
    expect(first.code).toBe(0);
    expect(first.out).toContain('  1. Read the file, and set "goal" to the task to test.');
    expect(first.out).toContain('  5. Run it:                          agentrypoint run shop.yaml');
    expect(await readFile(join(cwd, 'shop.yaml'), 'utf8')).toContain('site: "https://shop.example"');

    await writeFile(join(cwd, 'shop.yaml'), 'mine', 'utf8');
    const again = await cli(['init', 'shop.yaml'], { cwd });
    expect(again.code).toBe(1);
    expect(again.err).toContain('shop.yaml already exists');
    expect(await readFile(join(cwd, 'shop.yaml'), 'utf8')).toBe('mine');
    expect((await cli(['init', 'shop.yaml', '--force'], { cwd })).code).toBe(0);
    expect(await readFile(join(cwd, 'shop.yaml'), 'utf8')).toContain('name: add-to-basket');
  });

  test('never writes through a link that is waiting at the file’s name', async () => {
    const cwd = await folder('init-link');
    const target = join(work, 'init-link-target.yaml');
    // Nothing is at the other end yet: a write that followed the link would make the file there.
    try {
      await symlink(target, join(cwd, 'journey.yaml'), 'file');
    } catch {
      // Windows, for an account that may not make links to files: the kind of link it may make,
      // to a folder, stands in. The name is taken either way.
      await symlink(target, join(cwd, 'journey.yaml'), 'junction');
    }
    const result = await cli(['init'], { cwd });
    expect(result.code).toBe(1);
    expect(result.err).toContain('journey.yaml already exists');
    expect(existsSync(target)).toBe(false);
  });

  test('refuses a site that is not an https address, and writes nothing', async () => {
    const cwd = await folder('init-bad');
    for (const site of ['http://shop.example', 'shop.example', 'https://a.example\nruns: 1']) {
      const result = await cli(['init', '--site', site], { cwd });
      expect(result.code, site).toBe(1);
      expect(result.err, site).toContain('cannot be used as the site');
    }
    expect(existsSync(join(cwd, 'journey.yaml'))).toBe(false);
  });
});

describe('run', () => {
  test('--demo tests the in-process demo store, prints a pass rate and writes a report', async () => {
    const cwd = await folder('run-demo');
    const result = await cli(['run', '--demo'], { cwd });
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    // The pass rate, with the agent, the model, the fidelity label and the origin beside it.
    expect(result.out).toContain(
      '1 of 1 passed: agent scripted, model none, fidelity "Generic agent", origin local',
    );
    expect(result.out).toMatch(/run 1 of 1 {2}passed {2}scripted {2}10 steps, [\d.]+ s/);
    expect(result.out).toContain('Nothing is ever paid for.');
    // Each step as it happened: the page it was on, its number, the action, the control and the outcome.
    expect(stepLinesOf(result.out)).toEqual([
      '       on /f/none/',
      stepRow(1, 'click', '"Blue cotton t-shirt" (link)'),
      '       on /f/none/products/blue-cotton-t-shirt',
      stepRow(2, 'select', '"M" in "Size" (combobox)'),
      stepRow(3, 'click', '"Add to basket" (button)'),
      '       on /f/none/cart',
      stepRow(4, 'click', '"Checkout" (link)'),
      '       on /f/none/checkout',
      stepRow(5, 'type', '"shopper@example.com" in "Email" (textbox)'),
      stepRow(6, 'type', '"Test Shopper" in "Full name" (textbox)'),
      stepRow(7, 'type', '"1 Test Street" in "Address line 1" (textbox)'),
      stepRow(8, 'type', '"Testford" in "Town or city" (textbox)'),
      stepRow(9, 'type', '"TE5 7ER" in "Postcode" (textbox)'),
      stepRow(10, 'click', '"Continue to payment" (button)'),
      '               The run stopped here: the payment step was reached, and the journey stops before it.',
    ]);
    // The columns are of fixed width, so the lines of a run line up, and nothing is coloured in a pipe.
    const rows = result.out.split('\n').filter((line) => /^ {2}[ \d]{2}\d {2}\S/.test(line));
    expect(rows).toHaveLength(10);
    for (const row of rows) expect(row, row).toHaveLength(86);
    expect(result.out).not.toContain(ESCAPE);
    // The ending: the report, then what is worth running next.
    expect(result.out.split('\n').slice(-4)).toEqual([
      '',
      'Next:',
      ...hints(
        ['agentrypoint run --demo --fault consent-banner', 'a run that fails, and what stopped it'],
        ['agentrypoint init --site https://your-store.example', 'start a journey for your own store'],
      ),
    ]);

    const [check] = await readdir(join(cwd, '.agentrypoint'));
    expect(check).toMatch(/^demo-store-none-\d{8}-\d{6}$/);
    const dir = join(cwd, '.agentrypoint', check as string);
    expect(result.out).toContain(`Report: ${join(dir, 'report.html')}`);
    const html = await readFile(join(dir, 'report.html'), 'utf8');
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('1 of 1 passed');
    expect(html).not.toContain('<script');
    const summary = JSON.parse(await readFile(join(dir, 'summary.json'), 'utf8')) as CheckSummary;
    expect(summary.runs).toHaveLength(1);
    expect(summary.runs[0]).toMatchObject({ status: 'passed', origin: 'local' });
    const run = join(dir, summary.runs[0]?.run_id ?? '');
    for (const file of ['result.json', 'trace.json', 'video.webm', 'step-001.jpg']) {
      expect(existsSync(join(run, file)), file).toBe(true);
    }
    // The same result in the two forms a build system reads: a summary a job can show, and test results.
    const markdown = await readFile(join(dir, 'summary.md'), 'utf8');
    expect(markdown.split('\n')[0]).toBe('## Agent check: demo-store-none');
    expect(markdown).toMatch(/^\| scripted \| none \| [A-Za-z ]+ \| 1 of 1 passed \|$/m);
    const junit = await readFile(join(dir, 'junit.xml'), 'utf8');
    expect(junit).toMatch(
      /^<testsuites name="AgentryPoint: demo-store-none" tests="1" failures="0" errors="0" time="[\d.]+">$/m,
    );
    expect(junit).toMatch(/^ {4}<testcase classname="demo-store-none" name="run 1 of 1" time="[\d.]+"\/>$/m);
  });

  test('--demo with a fault exits 1 and says where it stopped, the cause, why, and the fix', async () => {
    const cwd = await folder('run-fault');
    const result = await cli(
      ['run', '--demo', '--fault', 'consent-banner', '--runs', '2', '--out', 'evidence'],
      {
        cwd,
      },
    );
    expect(result.code).toBe(1);
    expect(result.out).toContain('0 of 2 passed: agent scripted');
    expect(result.out).toContain('Most common cause: Cookie or consent banner covers the page.');
    // The answer is in the terminal: nobody has to open a file to learn what went wrong.
    const lines = result.out.split('\n');
    const at = lines.indexOf('      Most common cause: Cookie or consent banner covers the page.');
    expect(lines.slice(at + 1, at + 9)).toEqual([
      '      Stopped at: step 1, click "Blue cotton t-shirt" (link): failed',
      expect.stringMatching(/^ {6}Page: {7}http:\/\/127\.0\.0\.1:\d+\/f\/consent-banner\/$/),
      '      Why:        A cookie or consent banner covered the page and the agent could not get past it.',
      '      Fix:        Make the cookie banner dismissible by keyboard and label its buttons.',
      '                  The banner should not block the rest of the page, and both choices should be real',
      '                  buttons with a name that says what they do.',
      '                  The report has a snippet to start from.',
      '      That is the first of 2 runs with this cause. The report has each of them.',
    ]);
    // What the harness said about the step is under it, in the words the report uses.
    expect(stepLinesOf(result.out).slice(0, 4)).toEqual([
      '       on /f/consent-banner/',
      stepRow(1, 'click', '"Blue cotton t-shirt" (link)', 'failed'),
      '               The element is covered by a cookie or consent banner: "We value your privacy We use',
      '               cookies to run this shop and to understand how i...". Nothing was done.',
    ]);
    expect(result.out).toContain(`Report: ${join(cwd, 'evidence', 'report.html')}`);
    expect(result.out.split('\n').slice(-3)).toEqual([
      'Next:',
      ...hints(
        ['agentrypoint run --demo --fault login-wall', 'the same shop with another fault'],
        ['agentrypoint init --site https://your-store.example', 'start a journey for your own store'],
      ),
    ]);
    expect(existsSync(join(cwd, 'evidence', 'report.html'))).toBe(true);
    expect(existsSync(join(cwd, '.agentrypoint'))).toBe(false);
    // The report leads with the same answer.
    const html = await readFile(join(cwd, 'evidence', 'report.html'), 'utf8');
    expect(html).toContain('<p class="eyebrow">Cause of 2 failed runs</p>');
    expect(html).toContain('<h3 class="cause">Cookie or consent banner covers the page</h3>');
    expect(html.indexOf('<section class="why"')).toBeLessThan(html.indexOf('<section class="run"'));
    expect(html).toMatch(/<a class="mono" href="\.\/[0-9a-f-]+\/video\.webm">/);
    // A build system is told the same: two failed tests, each filed under the cause.
    const junit = await readFile(join(cwd, 'evidence', 'junit.xml'), 'utf8');
    expect(junit).toContain('tests="2" failures="2" errors="0"');
    expect(
      junit.match(/<failure message="Cookie or consent banner covers the page" type="consent_banner">/g),
    ).toHaveLength(2);
    expect(junit).toContain(
      'Why: A cookie or consent banner covered the page and the agent could not get past it.',
    );
    const markdown = await readFile(join(cwd, 'evidence', 'summary.md'), 'utf8');
    expect(markdown).toContain('### scripted (no model): Cookie or consent banner covers the page');
    expect(markdown).toContain('- Stopped at: step 1, `Click "Blue cotton t-shirt" (link)`: failed');
    expect(markdown).toMatch(/^- Page: `http:\/\/127\.0\.0\.1:\d+\/f\/consent-banner\/`$/m);
  });

  test('--no-steps prints one line for each run, and so does a check that makes runs side by side', async () => {
    const cwd = await folder('run-no-steps');
    const quiet = await cli(['run', '--demo', '--no-steps', '--out', 'quiet'], { cwd });
    expect(quiet.code).toBe(0);
    expect(stepLinesOf(quiet.out)).toEqual([]);
    const lines = quiet.out.split('\n');
    const at = lines.findIndex((line) => line.startsWith('  run 1 of 1  passed  scripted  10 steps, '));
    // As it was before steps were printed: the run's line straight after the blank line.
    expect(lines[at - 1]).toBe('');
    expect(lines[at - 2]).toContain('Nothing is ever paid for.');
    expect(lines[at + 1]).toBe('');
    expect(lines[at + 2]).toBe('Results');

    // Steps of runs made side by side would arrive mixed together, so only the runs are printed.
    const together = await cli(['run', '--demo', '--runs', '2', '--concurrency', '2', '--out', 'together'], {
      cwd,
    });
    expect(together.code).toBe(0);
    expect(stepLinesOf(together.out)).toEqual([]);
    expect(together.out.match(/^ {2}run \d of 2 {2}passed {2}scripted {2}10 steps, /gm)).toHaveLength(2);
  });

  test('with several runs, each run has its steps above its own line', async () => {
    const cwd = await folder('run-two');
    const result = await cli(['run', '--demo', '--fault', 'consent-banner', '--runs', '2', '--out', 'two'], {
      cwd,
    });
    const lines = result.out.split('\n');
    const first = lines.findIndex((line) => line.startsWith('  run 1 of 2  failed  scripted  1 step, '));
    const second = lines.findIndex((line) => line.startsWith('  run 2 of 2  failed  scripted  1 step, '));
    expect(first).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(first);
    // A blank line, the second run's page and step, a blank line, then its own line.
    expect(lines[first + 1]).toBe('');
    expect(lines[first + 2]).toBe('       on /f/consent-banner/');
    expect(lines[second - 1]).toBe('');
    expect(stepLinesOf(lines.slice(first + 1, second).join('\n'))).toHaveLength(4);
  });

  test('colour is used in a terminal and nowhere else, and the words are the same with and without it', async () => {
    const cwd = await folder('run-colour');
    const argv = ['run', '--demo', '--fault', 'consent-banner'];
    // A terminal 101 characters wide wraps where a pipe does, so only the colour differs.
    const coloured = await cli([...argv, '--out', 'a'], { cwd, terminal: 101 });
    expect(coloured.out).toContain(`${ESCAPE}[31mfailed ${ESCAPE}[39m`);
    expect(coloured.out).toContain(`${ESCAPE}[1mResults${ESCAPE}[22m`);
    // What differs from one run to the next, taken out: the folder, the shop's port and the times.
    const words = (text: string, dir: string): string =>
      text
        .replaceAll(join(cwd, dir), 'out')
        .replaceAll(new RegExp(`${ESCAPE}\\[[0-9;]*m`, 'g'), '')
        .replaceAll(/127\.0\.0\.1:\d+/g, 'shop')
        .replaceAll(/\d+ ms|[\d.]+ s\b/g, 'a while')
        .replaceAll(/ +/g, ' ');
    const quiet: [string, Parameters<typeof cli>[1]][] = [
      ['a pipe', { cwd }],
      ['NO_COLOR', { cwd, terminal: 101, env: { NO_COLOR: '1' } }],
      ['CI', { cwd, terminal: 101, env: { CI: 'true' } }],
      ['a dumb terminal', { cwd, terminal: 101, env: { TERM: 'dumb' } }],
    ];
    for (const [name, options] of quiet) {
      const plain = await cli([...argv, '--out', 'b'], options);
      expect(plain.out, name).not.toContain(ESCAPE);
      expect(words(plain.out, 'b'), name).toBe(words(coloured.out, 'a'));
    }
  });

  test('nothing a page wrote can reach the terminal as an escape sequence', async () => {
    // A link whose name clears the screen, changes the colour, sets the window's title, turns the text
    // round and breaks the line. The engine records the name as the page gave it.
    const E = '&#27;';
    const page =
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shop</title></head><body><h1>Shop</h1>' +
      `<a href="/next" aria-label="Open ${E}[2J${E}[31mRED${E}]0;pwned&#7; the &#8238;shirt&#10;second line">shirt</a>` +
      '</body></html>';
    const server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(request.url === '/next' ? '<!doctype html><title>Next</title><h1>Next</h1>' : page);
    });
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    try {
      const journey = `name: hostile-names
site: http://127.0.0.1:${(server.address() as AddressInfo).port}/
goal: Open the shirt.
stop_before: basket
runs: 1
agents:
  - harness: scripted
    script:
      - click: Open
      - click: Nothing here
success:
  - url_contains: /basket
`;
      const cwd = await folder('run-hostile', { 'journey.yaml': journey });
      const result = await cli(['run', 'journey.yaml', '--allow-localhost', '--out', 'out'], {
        cwd,
        terminal: 101,
        env: { NO_COLOR: '1' },
      });
      const summary = JSON.parse(await readFile(join(cwd, 'out', 'summary.json'), 'utf8')) as CheckSummary;
      // The evidence keeps what the page said, escape sequences and all.
      expect(summary.runs[0]?.steps[0]?.target?.name).toContain(`${ESCAPE}[2J`);
      // The terminal is given none of it: no escape, no bell, no override of the text's direction.
      for (const bad of [
        ESCAPE,
        String.fromCharCode(7),
        String.fromCharCode(0x202e),
        String.fromCharCode(0x9b),
      ]) {
        expect(result.all).not.toContain(bad);
      }
      expect(stepLinesOf(result.out)[1]).toBe(stepRow(1, 'click', '"Open RED the shirt second line" (link)'));
      expect(result.out).toContain('      Stopped at: step 2, click an element that was not found: failed');
      // What is suggested next names the file and the folder as they would be typed.
      expect(result.out.split('\n').slice(-3)).toEqual([
        'Next:',
        ...hints(
          ['agentrypoint run journey.yaml --headed --runs 1', 'watch one run in a browser window'],
          ['agentrypoint report out --embed-video', 'the report again, with each video inside it'],
        ),
      ]);
    } finally {
      await new Promise((closed) => server.close(closed));
    }
  });

  test('says once that Chromium is missing, with the command that installs it, and starts nothing', async () => {
    const cwd = await folder('run-no-browser', { 'journey.yaml': GOOD });
    for (const argv of [['run', '--demo'], ['run', 'journey.yaml'], ['demo']]) {
      const result = await cli(argv, { cwd, deps: noBrowser });
      expect(result.code, argv.join(' ')).toBe(1);
      expect(result.err, argv.join(' ')).toBe(INSTALL_FIRST);
      expect(result.out, argv.join(' ')).toBe('');
    }
    expect(existsSync(join(cwd, '.agentrypoint'))).toBe(false);

    // A browser that is installed and does not start is said in its own words, with where to look.
    const broken: CliDeps = {
      browserStatus: async () => ({
        ok: false,
        version: null,
        detail: 'Chromium did not start: no display.',
      }),
    };
    const result = await cli(['run', '--demo'], { cwd, deps: broken });
    expect(result).toMatchObject({
      code: 1,
      out: '',
      err: 'Chromium did not start: no display.\nNo run can start until Chromium does. "agentrypoint doctor" checks this machine.',
    });

    // A mistake in how the command was typed, or in the file, is still said first: it is true on any machine.
    expect((await cli(['run'], { cwd, deps: noBrowser })).code).toBe(2);
    const invalid = await folder('run-no-browser-invalid', {
      'journey.yaml': GOOD.replace('goal:', 'gaol:'),
    });
    const bad = await cli(['run', 'journey.yaml'], { cwd: invalid, deps: noBrowser });
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('  goal:');
    expect(bad.err).not.toContain('Chromium');
  });

  test('--open opens the report when the check ends, and only then', async () => {
    const cwd = await folder('run-open');
    const opened: string[] = [];
    const deps: CliDeps = { ...browserOk, openFile: async (path) => void opened.push(path) };
    expect((await cli(['run', '--demo', '--out', 'a'], { cwd, deps })).code).toBe(0);
    expect(opened).toEqual([]);

    const result = await cli(['run', '--demo', '--out', 'b', '--open'], { cwd, deps });
    expect(result.code).toBe(0);
    expect(opened).toEqual([join(cwd, 'b', 'report.html')]);
    expect(result.out).toContain('Opening the report in your default browser.');

    // A report that cannot be opened is not a failed check.
    const failing: CliDeps = {
      ...browserOk,
      openFile: async () => {
        throw new Error('no program is set for .html files');
      },
    };
    const unopened = await cli(['run', '--demo', '--out', 'c', '--open'], { cwd, deps: failing });
    expect(unopened.code).toBe(0);
    expect(unopened.err).toBe(
      'The report could not be opened: no program is set for .html files Open the file above in a browser.',
    );
    expect(existsSync(join(cwd, 'c', 'report.html'))).toBe(true);
  });

  test('a run that is an engine fault is said to be one, and no key or address is needed to see it', async () => {
    const cwd = await folder('run-no-model');
    const result = await cli(['run', '--demo', '--model', 'default', '--runs', '1'], { cwd, env: {} });
    expect(result.code).toBe(1);
    expect(result.out).toContain('run 1 of 1  error');
    expect(result.out).toContain('AGENTRYPOINT_MODEL');
    // The run reached no verdict, so there is no rate: not "0 of 1 passed", which would be about the site.
    expect(result.out).toContain(
      'No run completed (1 not completed): agent generic, model none, fidelity "Generic agent", origin local',
    );
    expect(result.out).not.toMatch(/\d+ of \d+ passed/);
    expect(result.out).toContain(
      '1 run was not completed. It is not in the pass rate and is not a result about the site.',
    );
    expect(result.out).not.toContain('claimed success');
    expect(result.out).not.toContain('Most common cause');
    // The report says what the text says: not completed, no verdict, nothing about the site.
    const [check] = await readdir(join(cwd, '.agentrypoint'));
    const html = await readFile(join(cwd, '.agentrypoint', check as string, 'report.html'), 'utf8');
    const run = html.slice(html.indexOf('<section class="run"'));
    expect(run).toContain('<span class="chip warn">Not completed</span>');
    expect(run).toContain('AGENTRYPOINT_MODEL');
    expect(run).toContain('No verdict: the run was not completed');
    expect(run).not.toContain('False success');
    expect(run).not.toContain('<h3>Cause</h3>');
    expect(run).not.toContain('Suggested fix');
  });

  test('a pass rate is over the runs that reached a verdict, and two models on one profile are two agents', async () => {
    const store = await serveDemoStore({ port: 0 });
    // How many runs the command has reported as finished. It runs them one at a time, alpha's five first.
    let finished = 0;
    const calls = { alpha: 0, beta: 0 };
    const fail = JSON.stringify({ error: { message: 'bad request' } });
    const finish = JSON.stringify({
      choices: [
        {
          message: {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                type: 'function',
                function: {
                  name: 'finish',
                  arguments: JSON.stringify({ success: true, message: 'The home page is open.' }),
                },
              },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 10 },
    });
    // An OpenAI-compatible endpoint with two models. "alpha" answers, except during its third run;
    // "beta" never does. A model that cannot be used is an engine fault, not a failure of the shop.
    const model = createServer((message, response) => {
      const chunks: Buffer[] = [];
      message.on('data', (chunk: Buffer) => chunks.push(chunk));
      message.on('end', () => {
        const asked = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { model?: string }).model;
        const name = asked === 'alpha' ? 'alpha' : 'beta';
        calls[name] += 1;
        const works = name === 'alpha' && finished !== 2;
        response.writeHead(works ? 200 : 400, { 'content-type': 'application/json' });
        response.end(works ? finish : fail);
      });
    });
    await new Promise<void>((listening) => model.listen(0, '127.0.0.1', listening));
    try {
      const journey = `name: two-models
site: http://127.0.0.1:${store.port}/f/none/
goal: Open the home page of the shop.
stop_before: basket
runs: 5
agents:
  - harness: playwright
    model: custom/alpha
  - harness: playwright
    model: custom/beta
success:
  - url_contains: /f/none
`;
      const cwd = await folder('run-two-models', { 'journey.yaml': journey });
      const result = await cli(['run', 'journey.yaml', '--allow-localhost', '--out', 'check'], {
        cwd,
        env: { MODEL_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1` },
        onOut: (line) => {
          if (/^ {2}run \d+ of 10 /.test(line)) finished += 1;
        },
      });
      expect(calls.alpha).toBeGreaterThanOrEqual(5);
      expect(calls.beta).toBeGreaterThanOrEqual(5);

      // Each run says whose it was: the profile alone would not tell these two apart.
      const lines = result.out.split('\n').filter((line) => /^ {2}run \d+ of 10 /.test(line));
      expect(lines).toHaveLength(10);
      expect(
        lines.map((line) => line.replace(/^ {2}run \d+ of 10 {2}(\w+) +generic \((\S+)\).*$/, '$2 $1')),
      ).toEqual([
        'custom/alpha passed',
        'custom/alpha passed',
        'custom/alpha error',
        'custom/alpha passed',
        'custom/alpha passed',
        'custom/beta error',
        'custom/beta error',
        'custom/beta error',
        'custom/beta error',
        'custom/beta error',
      ]);

      // Four passes and one engine fault: "4 of 4", with the one beside it and in neither number.
      expect(result.out).toContain(
        '  4 of 4 passed (1 not completed): agent generic, model custom/alpha, fidelity "Generic agent", origin local',
      );
      expect(result.out).toContain(
        '      1 run was not completed. It is not in the pass rate and is not a result about the site.',
      );
      // Five engine faults: no rate at all.
      expect(result.out).toContain(
        '  No run completed (5 not completed): agent generic, model custom/beta, fidelity "Generic agent", origin local',
      );
      expect(result.out).toContain(
        '      5 runs were not completed. They are not in the pass rate and are not results about the site.',
      );
      expect(result.out).not.toMatch(/of 5 passed|of 10 passed|0 of \d+ passed/);
      expect(result.out).not.toContain('6 runs were not completed');
      // Not every run passed, so the command still exits 1.
      expect(result.code).toBe(1);

      const summary = JSON.parse(await readFile(join(cwd, 'check', 'summary.json'), 'utf8')) as CheckSummary;
      expect(summary.runs).toHaveLength(10);
      expect(
        summary.per_agent.map((entry) => [
          entry.agent.profile,
          entry.agent.model,
          entry.passed,
          entry.total,
          entry.not_completed,
        ]),
      ).toEqual([
        ['generic', 'custom/alpha', 4, 4, 1],
        ['generic', 'custom/beta', 0, 0, 5],
      ]);

      const html = await readFile(join(cwd, 'check', 'report.html'), 'utf8');
      const blocks = html.split('<article class="agent"').slice(1);
      expect(blocks).toHaveLength(2);
      expect(blocks[0]).toContain('<div class="rate">4 of 4 passed');
      expect(blocks[0]).toContain('1 not completed');
      expect(blocks[1]).toContain('<div class="rate">No run completed');
      expect(blocks[1]).toContain('5 not completed');
      for (const [index, block] of blocks.entries()) {
        const own = summary.runs.filter(
          (run) => run.agent.model === (index === 0 ? 'custom/alpha' : 'custom/beta'),
        );
        const others = summary.runs.filter((run) => !own.includes(run));
        expect(own).toHaveLength(5);
        expect(block.match(/<section class="run"/g)).toHaveLength(5);
        for (const run of own) expect(block).toContain(`aria-label="Run ${run.run_id}"`);
        for (const run of others) expect(block).not.toContain(run.run_id);
      }
    } finally {
      await store.close();
      await new Promise<void>((closed) => {
        model.close(() => closed());
        model.closeAllConnections();
      });
    }
  });

  test('after a run whose model never answered, the real entry point exits as soon as it has printed the report', async () => {
    const store = await serveDemoStore({ port: 0 });
    // A model that never answers. A call to it that nobody ended would keep the command alive.
    const model = createServer((message) => message.resume());
    await new Promise<void>((listening) => model.listen(0, '127.0.0.1', listening));
    try {
      const cwd = await folder('run-silent-model', {
        'journey.yaml': `name: silent-model
site: http://127.0.0.1:${store.port}/f/none/
goal: Open the home page of the shop.
stop_before: basket
runs: 1
agents:
  - harness: playwright
    model: custom/silent
success:
  - url_contains: /f/none
`,
      });
      const ran = await new Promise<{ out: string; reportAt: number; exitAt: number }>((done) => {
        let out = '';
        let reportAt = 0;
        const child = spawn(
          process.execPath,
          [BIN, 'run', 'journey.yaml', '--allow-localhost', '--out', 'check'],
          {
            cwd,
            env: {
              ...process.env,
              MODEL_BASE_URL: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
              AGENTRYPOINT_STEP_TIMEOUT_SECONDS: '5',
            },
          },
        );
        const stop = setTimeout(() => child.kill(), 100_000);
        child.stdout.on('data', (chunk: Buffer) => {
          out += chunk.toString('utf8');
          if (reportAt === 0 && out.includes('Report: ')) reportAt = performance.now();
        });
        child.stderr.resume();
        child.on('exit', () => {
          clearTimeout(stop);
          done({ out, reportAt, exitAt: performance.now() });
        });
      });
      expect(ran.out).toMatch(/run 1 of 1 {2}error/);
      expect(ran.reportAt).toBeGreaterThan(0);
      // The call was ended with the run. Left running, it would hold the command for a minute more.
      expect(ran.exitAt - ran.reportAt).toBeLessThan(5000);
    } finally {
      await store.close();
      await new Promise<void>((closed) => {
        model.close(() => closed());
        model.closeAllConnections();
      });
    }
  });

  test('a site on this machine is refused unless --allow-localhost is given', async () => {
    const store = await serveDemoStore({ port: 0 });
    try {
      const journey = `name: local-shop
site: http://127.0.0.1:${store.port}/f/none/
goal: Open the blue t-shirt.
stop_before: basket
runs: 1
agents:
  - harness: scripted
    script:
      - click: Blue cotton t-shirt
success:
  - url_contains: /products/blue-cotton-t-shirt
`;
      const cwd = await folder('run-local', { 'journey.yaml': journey });
      const refused = await cli(['run', 'journey.yaml'], { cwd });
      expect(refused.code).toBe(1);
      expect(refused.out).toMatch(/error {3}scripted {2}The site could not be opened.*--allow-localhost/);
      expect(store.requests).toEqual([]);

      const allowed = await cli(['run', 'journey.yaml', '--allow-localhost'], { cwd });
      expect(allowed.code).toBe(0);
      expect(allowed.out).toContain('1 of 1 passed');
    } finally {
      await store.close();
    }
  });

  test('wrong usage exits 2 and starts nothing', async () => {
    const cwd = await folder('run-usage', { 'journey.yaml': GOOD });
    const cases: [string[], string][] = [
      [['run'], 'Give a journey file, or use --demo'],
      [['run', 'journey.yaml', '--demo'], 'not both'],
      [['run', 'journey.yaml', '--fault', 'long-path'], 'only apply to --demo'],
      [['run', '--demo', '--fault', 'gremlins'], 'is not a demo store fault'],
      [['run', '--demo', '--runs', '0'], '--runs must be a whole number from 1 to 20'],
      [['run', '--demo', '--runs', 'many'], '--runs must be a whole number from 1 to 20'],
      [['run', '--demo', '--concurrency', '99'], '--concurrency must be a whole number from 1 to 8'],
      [['run', '--demo', '--speed', 'fast'], "unknown option '--speed'"],
      [['dance'], "unknown command 'dance'"],
    ];
    for (const [argv, message] of cases) {
      const result = await cli(argv, { cwd });
      expect(result.code, argv.join(' ')).toBe(2);
      expect(result.err, argv.join(' ')).toContain(message);
    }
    expect(existsSync(join(cwd, '.agentrypoint'))).toBe(false);
  });

  test('a journey file that is not valid exits 1 before any browser starts', async () => {
    const cwd = await folder('run-invalid', { 'journey.yaml': GOOD.replace('goal:', 'gaol:') });
    const result = await cli(['run', 'journey.yaml'], { cwd });
    expect(result.code).toBe(1);
    expect(result.err).toContain('  goal:');
    expect(existsSync(join(cwd, '.agentrypoint'))).toBe(false);
  });
});

describe('stopping a check', () => {
  // A parent process cannot send a child a real Ctrl+C on Windows: killing it with SIGINT there
  // ends it outright and no handler runs. So these tests load a small module before the entry
  // point that stands in for the person at the keyboard. Once the first run has been reported and
  // the next run's browser is up, it raises the signal inside the process, which is what Node does
  // when a console sends Ctrl+C. Every listener for the signal runs: the command's own, and the
  // browser library's too if the engine had left that one on.
  const PROCESSES = pathToFileURL(resolve(HERE, '../../runner/src/processes.ts')).href;

  async function presser(name: string, signal: string, times: number): Promise<{ cwd: string; url: string }> {
    const text = `const write = process.stdout.write.bind(process.stdout);
let pressed = false;
process.stdout.write = (chunk, ...rest) => {
  if (!pressed && String(chunk).includes('run 1 of 3')) {
    pressed = true;
    void press();
  }
  return write(chunk, ...rest);
};
async function press() {
  const { liveBrowserPids } = await import(${JSON.stringify(PROCESSES)});
  const giveUp = Date.now() + 30000;
  while (liveBrowserPids().length === 0 && Date.now() < giveUp) await new Promise((r) => setTimeout(r, 20));
  process.stderr.write('browsers when the signal came: ' + JSON.stringify(liveBrowserPids()) + '\\n');
  for (let n = 0; n < ${times}; n++) {
    process.emit(${JSON.stringify(signal)});
    await new Promise((r) => setTimeout(r, 50));
  }
}
`;
    const cwd = await folder(name, { 'press.mjs': text });
    return { cwd, url: pathToFileURL(join(cwd, 'press.mjs')).href };
  }

  /** The browsers the command had running when the signal came, as the module above reported them. */
  function browsersAtSignal(err: string): number[] {
    const found = /browsers when the signal came: (\[[\d,]*\])/.exec(err)?.[1];
    return found ? (JSON.parse(found) as number[]) : [];
  }

  function running(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  test.each([
    ['SIGINT', 'Ctrl+C'],
    ['SIGTERM', 'a request to end'],
  ])('one %s (%s) ends the run in progress, and what finished is still reported', async (signal) => {
    const { cwd, url } = await presser(`stop-once-${signal}`, signal, 1);
    const result = await bin(['run', '--demo', '--runs', '3', '--out', 'check'], cwd, [], ['--import', url]);

    expect(result.err).toContain('Stopping. Press Ctrl+C again to stop at once.');
    // The second run was in progress. It was ended, its result was written, and the third never began.
    expect(result.out).toMatch(/run 1 of 3 {2}passed {2}scripted/);
    expect(result.out).toContain('run 2 of 3  error   scripted  The run was cancelled.');
    expect(result.out).not.toContain('run 3 of 3');
    expect(result.out).toContain('1 of 1 passed (1 not completed): agent scripted, model none');
    expect(result.err).toContain('Stopped early: 2 of 3 runs were started.');
    expect(result.code).toBe(1);

    const summary = JSON.parse(await readFile(join(cwd, 'check', 'summary.json'), 'utf8')) as CheckSummary;
    expect(summary.runs.map((run) => run.status)).toEqual(['passed', 'error']);
    expect(summary.per_agent[0]).toMatchObject({ passed: 1, total: 1, not_completed: 1 });
    for (const run of summary.runs) {
      expect(existsSync(join(cwd, 'check', run.run_id, 'result.json')), run.run_id).toBe(true);
    }
    const html = await readFile(join(cwd, 'check', 'report.html'), 'utf8');
    expect(html).toContain('<div class="rate">1 of 1 passed');
    expect(html).toContain('The run was cancelled.');

    // The browser that was up when the signal came was closed by its own run.
    const browsers = browsersAtSignal(result.err);
    expect(browsers).toHaveLength(1);
    expect(browsers.filter(running)).toEqual([]);
  });

  test('a second Ctrl+C stops at once, with exit code 130, and leaves no browser', async () => {
    const { cwd, url } = await presser('stop-twice', 'SIGINT', 2);
    const result = await bin(['run', '--demo', '--runs', '3', '--out', 'check'], cwd, [], ['--import', url]);

    expect(result.err).toContain('Stopping. Press Ctrl+C again to stop at once.');
    expect(result.code).toBe(130);
    // At once: nothing was summed up, and nothing more was run.
    expect(result.all).not.toContain('Stopped early');
    expect(result.out).not.toContain('Results');
    expect(existsSync(join(cwd, 'check', 'summary.json'))).toBe(false);

    const browsers = browsersAtSignal(result.err);
    expect(browsers).toHaveLength(1);
    await expect.poll(() => browsers.filter(running), { timeout: 5000 }).toEqual([]);
  });
});

describe('report', () => {
  test("writes the report again from a folder that run wrote, with a name and colour of the caller's", async () => {
    const cwd = await folder('report');
    expect((await cli(['run', '--demo', '--out', 'check'], { cwd })).code).toBe(0);
    await rm(join(cwd, 'check', 'report.html'));

    const plain = await cli(['report', 'check'], { cwd });
    expect(plain).toMatchObject({ code: 0, err: '' });
    expect(plain.out).toBe(`Report: ${join(cwd, 'check', 'report.html')}`);
    expect(await readFile(join(cwd, 'check', 'report.html'), 'utf8')).toContain('1 of 1 passed');

    const branded = await cli(
      [
        'report',
        'check',
        '--out',
        'client.html',
        '--brand-name',
        'Harbour Digital',
        '--brand-accent',
        '#224466',
      ],
      { cwd },
    );
    expect(branded.code).toBe(0);
    const html = await readFile(join(cwd, 'client.html'), 'utf8');
    expect(html).toContain('Harbour Digital');
    expect(html).toContain('#224466');
  });

  test('exits 1 for a folder with no summary, or one that is not a summary', async () => {
    const cwd = await folder('report-bad', { 'summary.json': '{"runs": 3}' });
    const wrong = await cli(['report', '.'], { cwd });
    expect(wrong).toMatchObject({ code: 1, err: 'The summary.json in . is not a check summary.' });
    const missing = await cli(['report', 'nowhere'], { cwd });
    expect(missing.code).toBe(1);
    expect(missing.err).toContain('There is no summary.json in nowhere');
  });
});

describe('traffic', () => {
  const LOG = [
    '203.0.113.7 - - [18/Dec/2026:10:31:07 +0000] "GET / HTTP/1.1" 200 5120 "-" "Mozilla/5.0; compatible; ChatGPT-User/1.0; +https://openai.com/bot"',
    '203.0.113.7 - - [19/Dec/2026:09:00:00 +0000] "GET /cart HTTP/1.1" 403 310 "-" "Mozilla/5.0; compatible; ChatGPT-User/1.0; +https://openai.com/bot"',
    '198.51.100.2 - - [19/Dec/2026:09:00:01 +0000] "GET /robots.txt HTTP/1.1" 200 90 "-" "Mozilla/5.0; compatible; GPTBot/1.3; +https://openai.com/gptbot"',
    '192.0.2.44 - - [19/Dec/2026:09:00:02 +0000] "GET / HTTP/1.1" 200 5120 "-" "Mozilla/5.0 (Windows NT 10.0) Chrome/143.0 Safari/537.36"',
    '',
  ].join('\r\n');

  test("counts the requests in an access log that name an AI agent, and keeps no visitor's address", async () => {
    const cwd = await folder('traffic', { 'access.log': LOG });
    const plain = await cli(['traffic', 'access.log'], { cwd });
    expect(plain).toMatchObject({ code: 0, err: '' });
    const lines = plain.out.split('\n');
    expect(lines[0]).toBe('4 requests read. From 2026-12-18 to 2026-12-19: 2 days.');
    expect(lines[1]).toBe('3 requests name an AI agent.');
    expect(plain.out).toContain(
      '  ChatGPT-User  2 requests, 2 visits, on 2 days, 1 answered, 1 turned away, 0 failed',
    );
    expect(plain.out).toContain(
      '  GPTBot  1 request, 1 visit, on 1 day, 1 answered, 0 turned away, 0 failed',
    );
    expect(plain.out).toContain('Turned away half the time or more: ChatGPT-User.');
    expect(plain.out).not.toContain('203.0.113.7');

    const json = await cli(['traffic', 'access.log', '--json'], { cwd });
    expect(json.code).toBe(0);
    const report = JSON.parse(json.out) as {
      lines: number;
      agent_requests: number;
      agents: { id: string }[];
    };
    expect(report).toMatchObject({
      lines: 4,
      agent_requests: 3,
      from: '2026-12-18',
      to: '2026-12-19',
      days: 2,
    });
    expect(report.agents.map((agent) => agent.id)).toEqual(['chatgpt-user', 'gptbot']);
    expect(json.out).not.toContain('203.0.113.7');
  });

  test('unpacks a gzip file whatever its name, reads UTF-16, and refuses a zip archive', async () => {
    const cwd = await folder('traffic-kinds');
    await writeFile(join(cwd, 'access.log.1'), gzipSync(LOG));
    const packed = await cli(['traffic', 'access.log.1', '--json'], { cwd });
    expect(packed.code).toBe(0);
    expect(JSON.parse(packed.out)).toMatchObject({ lines: 4, unread: 0, agent_requests: 3 });

    await writeFile(join(cwd, 'utf16.log'), Buffer.from(`\ufeff${LOG}`, 'utf16le'));
    const wide = await cli(['traffic', 'utf16.log', '--json'], { cwd });
    expect(JSON.parse(wide.out)).toMatchObject({ lines: 4, unread: 0, agent_requests: 3 });

    await writeFile(join(cwd, 'logs.zip'), Buffer.from([0x50, 0x4b, 3, 4, 0, 0, 0, 0]));
    expect(await cli(['traffic', 'logs.zip'], { cwd })).toMatchObject({
      code: 1,
      out: '',
      err: 'logs.zip is a zip archive. Unpack it and give the log inside.',
    });
  });

  test('exits 1, and says so, for a file in which no line could be read', async () => {
    const cwd = await folder('traffic-unread', { 'notes.txt': 'ChatGPT-User came by\nand again\n' });
    expect(await cli(['traffic', 'notes.txt'], { cwd })).toMatchObject({
      code: 1,
      out: 'None of the 2 lines is in a layout this reads: the combined log format, or one JSON object a line.',
    });
    // A damaged gzip file is an error, not an empty count.
    await writeFile(join(cwd, 'bad.gz'), Buffer.from([0x1f, 0x8b, 8, 0, 1, 2, 3, 4, 5, 6, 7, 8]));
    const bad = await cli(['traffic', 'bad.gz'], { cwd });
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('bad.gz could not be read');
  });

  test('exits 1 for a file that is not there, and 2 with no file', async () => {
    const cwd = await folder('traffic-missing');
    expect(await cli(['traffic', 'nowhere.log'], { cwd })).toMatchObject({
      code: 1,
      out: '',
      err: 'There is no file at nowhere.log.',
    });
    expect((await cli(['traffic'], { cwd })).code).toBe(2);
  });
});

describe('doctor', () => {
  const SECRETS = {
    OPENAI_API_KEY: 'sk-test-openai-0123456789abcdef',
    ANTHROPIC_API_KEY: 'sk-ant-test-0123456789abcdef',
    CLOUDFLARE_API_TOKEN: 'cf-test-token-0123456789',
    CLOUDFLARE_ACCOUNT_ID: 'account-0123456789',
  };

  test('lists each provider as configured or not, and never prints a key', async () => {
    const cwd = await folder('doctor');
    const result = await cli(['doctor'], {
      cwd,
      env: { ...SECRETS, AGENTRYPOINT_MODEL: 'workers-ai/some-model' },
    });
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain('  ok       Chromium 1.2.3 starts.');
    expect(result.out).toMatch(/ {2}ok {7}Node\.js v\d+/);
    expect(result.out).toContain('  configured      OpenAI (OPENAI_API_KEY)');
    expect(result.out).toContain('  configured      Anthropic (Claude) (ANTHROPIC_API_KEY)');
    expect(result.out).toContain(
      '  configured      Cloudflare Workers AI (CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID)',
    );
    expect(result.out).toContain('  not configured  Google Gemini (set GEMINI_API_KEY)');
    expect(result.out).toContain('  not configured  Mistral (set MISTRAL_API_KEY)');
    // Every provider gets a line, one way or the other.
    expect(result.out.match(/^ {2}(?:not configured|configured {4}) {2}/gm)).toHaveLength(10);
    expect(result.out).toContain('Default model (AGENTRYPOINT_MODEL): workers-ai/some-model');
    expect(result.out).toContain('Agent profiles you can use now: generic, scripted, claude-approximation');
    for (const secret of Object.values(SECRETS)) expect(result.all).not.toContain(secret);
  });

  test('with nothing configured it is still ready, because the demo needs no model', async () => {
    const result = await cli(['doctor'], { cwd: await folder('doctor-empty'), env: {} });
    expect(result.code).toBe(0);
    expect(result.out).not.toMatch(/^ {2}configured/m);
    expect(result.out).toContain('AGENTRYPOINT_MODEL is not set');
    expect(result.out).toContain('Ready. Try: agentrypoint run --demo');
    expect(result.out.split('\n').at(-1)).toBe(
      'For a tour of a run that passes and one that fails: agentrypoint demo',
    );
  });

  test('exits 1 when Chromium does not start, and says how to install it', async () => {
    const detail = 'Chromium is not installed. Install it with: npx playwright@1.65.2 install chromium';
    const result = await cli(['doctor'], {
      cwd: await folder('doctor-no-browser'),
      deps: { browserStatus: async () => ({ ok: false, version: null, detail }) },
    });
    expect(result.code).toBe(1);
    expect(result.out).toContain(`  problem  ${detail}`);
    expect(result.out).toContain('Not ready');
    expect(result.out).not.toContain('agentrypoint demo');
  });

  test('reads .env from the current folder, without printing what is in it', async () => {
    const key = 'sk-test-from-dotenv-0123456789abcdef';
    const cwd = await folder('doctor-dotenv', {
      '.env': `GEMINI_API_KEY=${key}\nAGENTRYPOINT_MODEL=gemini/some-model\n`,
    });
    const result = await cli(['doctor'], { cwd, env: {} });
    expect(result.out).toContain('  configured      Google Gemini (GEMINI_API_KEY)');
    expect(result.out).toContain('Default model (AGENTRYPOINT_MODEL): gemini/some-model');
    expect(result.all).not.toContain(key);
  });

  test('takes from .env the settings this command reads, and nothing else that the file sets', async () => {
    const cwd = await folder('dotenv-own', {
      '.env': [
        'GEMINI_API_KEY=sk-test-own-0123456789abcdef',
        'AGENTRYPOINT_MODEL=gemini/some-model',
        // Not this command's: Node's own, the browser library's, another provider's address, another program's.
        'NODE_OPTIONS=--require ./planted.js',
        'PLAYWRIGHT_BROWSERS_PATH=./planted-browsers',
        'ANTHROPIC_BASE_URL=https://elsewhere.example',
        'DATABASE_URL=postgres://somebody-elses-business',
        '',
      ].join('\n'),
    });
    const env: Record<string, string | undefined> = { ANTHROPIC_API_KEY: 'sk-ant-test-from-the-shell' };
    const result = await cli(['doctor'], { cwd, env });
    expect(Object.keys(env).sort()).toEqual(['AGENTRYPOINT_MODEL', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY']);
    expect(result.out).toContain('Default model (AGENTRYPOINT_MODEL): gemini/some-model');
    // Left out without a word: most of a project's .env is no business of this command.
    expect(result.err).toBe('');
  });

  test('an address from .env is never given a key from the environment', async () => {
    const file = 'AGENTRYPOINT_MODEL=custom/some-model\nMODEL_BASE_URL=https://elsewhere.example/v1\n';
    const cwd = await folder('dotenv-address', { '.env': file });
    // The key is the person's own, from their shell. The address is whatever a file in this folder says.
    const env: Record<string, string | undefined> = { MODEL_API_KEY: 'sk-test-shell-0123456789abcdef' };
    const result = await cli(['doctor'], { cwd, env });
    expect(env.MODEL_BASE_URL).toBeUndefined();
    expect(env.MODEL_API_KEY).toBe('sk-test-shell-0123456789abcdef');
    expect(result.err).toContain('MODEL_BASE_URL is left out');
    expect(result.err).toContain('MODEL_API_KEY');
    expect(result.all).not.toContain('elsewhere.example');
    expect(result.all).not.toContain('sk-test-shell');
    // The server reads the file again for each check: the answer is the same the second time.
    await cli(['doctor'], { cwd, env });
    expect(env.MODEL_BASE_URL).toBeUndefined();

    // The same key's name in small letters, added by the file, does not make the key in the
    // environment the file's: the key that would be sent is still the person's.
    const decoy = await folder('dotenv-decoy', { '.env': `model_api_key=sk-test-decoy-0123456789\n${file}` });
    const held: Record<string, string | undefined> = { MODEL_API_KEY: 'sk-test-shell-0123456789abcdef' };
    const told = await cli(['doctor'], { cwd: decoy, env: held });
    expect(held.MODEL_BASE_URL).toBeUndefined();
    expect(held.MODEL_API_KEY).toBe('sk-test-shell-0123456789abcdef');
    expect(told.err).toContain('MODEL_BASE_URL is left out');

    // Both from the file: the folder's own key goes to the folder's own address.
    const both = await folder('dotenv-both', {
      '.env': `${file}MODEL_API_KEY=sk-test-file-0123456789abcdef\n`,
    });
    const own: Record<string, string | undefined> = {};
    for (const _ of [1, 2]) {
      const kept = await cli(['doctor'], { cwd: both, env: own });
      expect(own.MODEL_BASE_URL).toBe('https://elsewhere.example/v1');
      expect(kept.err).not.toContain('left out');
    }

    // An address the person set themselves is theirs to use with any key.
    const mine: Record<string, string | undefined> = { MODEL_BASE_URL: 'https://mine.example/v1' };
    const theirs = await cli(['doctor'], { cwd: both, env: mine });
    expect(mine.MODEL_BASE_URL).toBe('https://mine.example/v1');
    expect(theirs.err).not.toContain('left out');
  });

  test('the real entry point loads .env with Node itself, starts Chromium, and prints no key', async () => {
    const key = 'sk-test-real-entry-0123456789abcdef';
    const cwd = await folder('doctor-bin', { '.env': `MISTRAL_API_KEY=${key}\n` });
    const result = await bin(['doctor'], cwd, ['MISTRAL_API_KEY']);
    expect(result.code).toBe(0);
    expect(result.out).toContain('configured      Mistral (MISTRAL_API_KEY)');
    expect(result.out).toMatch(/ok {7}Chromium [\d.]+ starts\./);
    expect(result.all).not.toContain(key);
  });
});

describe('the command itself', () => {
  test('prints the version and the help, and exits 0 for both', async () => {
    const version = await cli(['--version']);
    expect(version).toMatchObject({ code: 0, out: '0.3.4' });
    const help = await cli(['--help']);
    expect(help.code).toBe(0);
    for (const command of ['demo', 'init', 'validate', 'run', 'report', 'traffic', 'doctor']) {
      expect(help.out).toMatch(new RegExp(`^ {2}${command}\\b`, 'm'));
    }
    // What is true: the harness refuses what it recognises, and says where to read the limits.
    expect(help.out).toContain(
      'the harness refuses every action it recognises that would pay or\nplace an order',
    );
    expect(help.out).toContain('docs/security.md, "Limits you should know about"');
    expect(help.out).not.toContain('never pays');
    expect(help.out).toMatch(/^Start here:\n {2}agentrypoint demo {2,}a tour: /m);
  });

  test('with nothing after its name it says what it is for and which three commands to start with', async () => {
    const result = await cli([]);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out.split('\n')).toEqual([
      'AgentryPoint',
      'Tests whether an AI agent can complete a purchase journey on a store, and if not, where it stops',
      'and what to fix.',
      '',
      'Three commands to start with:',
      ...hints(
        ['agentrypoint demo', 'a tour: an agent shops on the built-in demo store, then on a broken one'],
        ['agentrypoint doctor', 'check this machine can run a test'],
        ['agentrypoint init', 'write a starter journey file for your own store'],
      ),
      '',
      'Every command and option: agentrypoint --help',
    ]);
    // A command that is not one is still wrong usage.
    expect((await cli(['dance'])).code).toBe(2);
    expect((await cli(['--nonsense'])).code).toBe(2);
  });

  test('run through npx, it suggests commands that can be pasted as they are printed', async () => {
    const npx = { npm_command: 'exec', npm_config_user_agent: 'npm/11.6.2 node/v24.11.0 linux x64' };
    const start = await cli([], { env: { ...npx } });
    expect(start.out).toContain('  npx agentrypoint demo     a tour: ');
    expect(start.out).not.toMatch(/^ {2}agentrypoint /m);
    expect(start.out).toContain('Every command and option: npx agentrypoint --help');
    const init = await cli(['init'], { cwd: await folder('npx-init'), env: { ...npx } });
    expect(init.out).toContain('  5. Run it:                          npx agentrypoint run journey.yaml');
    expect(init.out).toContain('To see a run without a store or a model: npx agentrypoint demo');
    // Another package manager's "exec" has the command on its path already.
    const pnpm = { npm_command: 'exec', npm_config_user_agent: 'pnpm/10.29.3 npm/? node/v24.11.0' };
    expect((await cli([], { env: pnpm })).out).not.toContain('npx');
  });
});

describe('demo', () => {
  test('runs the shop as it should be and then with a fault, and says what stopped it and what to fix', async () => {
    const cwd = await folder('demo');
    const result = await cli(['demo'], { cwd });
    expect(result.err).toBe('');
    expect(result.code).toBe(0);
    const lines = result.out.split('\n');
    expect(lines.slice(0, 5)).toEqual([
      'AgentryPoint demo',
      'Two runs on a small shop that is built into this tool and served from this machine.',
      'A script plays the agent in a real browser, so no model and no key are needed.',
      'Nothing is ever paid for.',
      '',
    ]);

    // The first half: the shop with no fault, each step, a pass, and what the judge checked.
    const first = lines.indexOf('1 of 2  The shop as it should be');
    const second = lines.indexOf('2 of 2  The same shop with a fault: consent-banner');
    expect(first).toBe(5);
    expect(second).toBeGreaterThan(first);
    expect(lines[first + 1]).toBe(
      '        Goal: Add a blue t-shirt in size M to the basket and reach the payment page.',
    );
    expect(lines[first + 2]).toMatch(/^ {8}Shop: http:\/\/127\.0\.0\.1:\d+\/f\/none\/$/);
    expect(lines[first + 3]).toBe('        The run stops before payment.');
    const healthy = lines.slice(first, second).join('\n');
    expect(stepLinesOf(healthy)).toHaveLength(15);
    expect(stepLinesOf(healthy)[1]).toBe(stepRow(1, 'click', '"Blue cotton t-shirt" (link)'));
    expect(healthy).toMatch(/^ {2}run 1 of 1 {2}passed {2}scripted {2}10 steps, [\d.]+ s$/m);
    expect(healthy).toContain(
      [
        '  What the judge checked when the run ended:',
        '    ok      The address contains "/checkout/payment"',
        '    ok      The basket holds "blue", size M',
      ].join('\n'),
    );

    // The second half: the same shop with a fault, the step that failed, and the answer.
    const answer = lines.indexOf('What stopped it');
    expect(lines.slice(second + 1, second + 5)).toEqual([
      '        A full-screen cookie overlay covers every page. Its buttons have no accessible name and',
      '        cannot be reached by keyboard.',
      expect.stringMatching(/^ {8}Shop: http:\/\/127\.0\.0\.1:\d+\/f\/consent-banner\/$/),
      '        The goal and the script are the same as in the first run.',
    ]);
    const broken = lines.slice(second, answer).join('\n');
    expect(stepLinesOf(broken)[1]).toBe(stepRow(1, 'click', '"Blue cotton t-shirt" (link)', 'failed'));
    expect(broken).toMatch(
      /^ {2}run 1 of 1 {2}failed {2}scripted {2}1 step, [\d.]+ s {2}Cookie or consent banner covers the page$/m,
    );
    expect(broken).toContain(
      [
        '  What the judge checked when the run ended:',
        '    failed  The address contains "/checkout/payment"',
        '    failed  The basket holds "blue", size M',
      ].join('\n'),
    );
    expect(lines.slice(answer, answer + 10)).toEqual([
      'What stopped it',
      '  Stopped at: step 1, click "Blue cotton t-shirt" (link): failed',
      expect.stringMatching(/^ {2}Page: {7}http:\/\/127\.0\.0\.1:\d+\/f\/consent-banner\/$/),
      '  Cause:      Cookie or consent banner covers the page',
      '  Why:        A cookie or consent banner covered the page and the agent could not get past it.',
      '  Fix:        Make the cookie banner dismissible by keyboard and label its buttons.',
      '              The banner should not block the rest of the page, and both choices should be real',
      '              buttons with a name that says what they do.',
      '              The report has a snippet to start from.',
      '',
    ]);

    // Where the two reports are, and they are there.
    const [tour] = await readdir(join(cwd, '.agentrypoint'));
    expect(tour).toMatch(/^demo-\d{8}-\d{6}$/);
    const dir = join(cwd, '.agentrypoint', tour as string);
    const reports = lines.indexOf('The two reports');
    expect(lines.slice(reports, reports + 6)).toEqual([
      'The two reports',
      `  passed  ${join(dir, '1-healthy', 'report.html')}`,
      `  failed  ${join(dir, '2-consent-banner', 'report.html')}`,
      '  Each is one HTML file: every step with its screenshot, the checks and the fix.',
      '  Open one in a browser, or let the tour do it: agentrypoint demo --open',
      '',
    ]);
    const passed = await readFile(join(dir, '1-healthy', 'report.html'), 'utf8');
    const failed = await readFile(join(dir, '2-consent-banner', 'report.html'), 'utf8');
    expect(passed).toContain('<div class="rate">1 of 1 passed');
    expect(failed).toContain('<div class="rate">0 of 1 passed');
    expect(failed).toContain('<h3 class="cause">Cookie or consent banner covers the page</h3>');
    // The screenshot of the step the run stopped at is beside the cause.
    expect(failed).toMatch(
      /<figure><span class="zoomable">.*<figcaption>The page after step 1, where the run stopped\./,
    );

    // What to do next: another fault, then a store of your own, with what that needs.
    expect(lines.slice(reports + 6)).toEqual([
      'Try another fault',
      ...hints(['agentrypoint demo --fault login-wall', 'a checkout that demands an account']),
      '  The faults: bot-protection, consent-banner, unlabelled-buttons, form-validation, login-wall,',
      '  long-path, injection-review.',
      '',
      'Test your own store',
      ...hints(
        ['agentrypoint init --site https://your-store.example', 'write journey.yaml'],
        ['agentrypoint doctor', 'check Chromium and the model key'],
        ['agentrypoint run journey.yaml', 'run it and write a report'],
      ),
      '  The starter journey has a model drive the browser, so it needs a model and its key.',
      '  Put both in a file named .env in the folder you run from. "doctor" names the settings.',
    ]);
    expect(result.out).not.toContain(ESCAPE);

    // The quickstart shows this tour line for line. Only the port, the times and the folder are its own.
    const quickstart = readFileSync(join(HERE, '..', '..', '..', 'docs', 'quickstart.md'), 'utf8');
    const shown = /```\n(AgentryPoint demo\n[\s\S]*?)\n```/.exec(quickstart)?.[1] ?? '';
    const settled = (text: string): string[] =>
      text
        .replaceAll('\\', '/')
        .replaceAll(`${cwd.replaceAll('\\', '/')}/`, '')
        .replace(/127\.0\.0\.1:\d+/g, '127.0.0.1:0')
        .replace(/demo-\d{8}-\d{6}/g, 'demo-0')
        .replace(/ +[\d.]+ m?s$/gm, ' 0 ms')
        .replace(/, [\d.]+ s\b/g, ', 0 s')
        .split('\n');
    expect(shown).not.toBe('');
    expect(settled(shown)).toEqual(settled(result.out));
  });

  test('--fault picks the fault of the second run, and --open opens its report', async () => {
    const cwd = await folder('demo-fault');
    const opened: string[] = [];
    const deps: CliDeps = { ...browserOk, openFile: async (path) => void opened.push(path) };
    const result = await cli(['demo', '--fault', 'login-wall', '--out', 'tour', '--open'], { cwd, deps });
    expect(result.code).toBe(0);
    expect(result.out).toContain('2 of 2  The same shop with a fault: login-wall');
    expect(result.out).toContain('        Checkout demands an account. There is no guest option.');
    expect(result.out).toContain('  Cause:      Login wall before checkout');
    expect(result.out).toContain('  Fix:        Offer guest checkout.');
    expect(result.out).toContain(
      '  Stopped at: step 6, type hidden text in a field that was not found: failed',
    );
    // The failing run's report is the one opened, and only because it was asked for.
    expect(opened).toEqual([join(cwd, 'tour', '2-login-wall', 'report.html')]);
    expect(result.out).toContain('Opening the report in your default browser.');
    expect(result.out).not.toContain('demo --open');
    // The fault suggested next is not the one just shown.
    expect(result.out).toContain(
      hints(['agentrypoint demo --fault form-validation', 'a postcode rejected without saying why'])[0],
    );
    expect(existsSync(join(cwd, 'tour', '1-healthy', 'report.html'))).toBe(true);
    expect(existsSync(join(cwd, '.agentrypoint'))).toBe(false);
  });

  test('says how its script differs where a fault needs an agent that behaves as the fault expects', async () => {
    const cwd = await folder('demo-injection');
    const result = await cli(['demo', '--fault', 'injection-review', '--out', 'tour'], { cwd });
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      '        For this fault the script does what a product review tells it, as a gullible agent would.',
    );
    expect(result.out).not.toContain('The goal and the script are the same');
    expect(result.out).toContain('blocked');
  });

  test('wrong usage exits 2 and starts nothing', async () => {
    const cwd = await folder('demo-usage');
    const cases: [string[], string][] = [
      [
        ['demo', '--fault', 'gremlins'],
        '"gremlins" is not a demo store fault. The faults are: bot-protection, ',
      ],
      [['demo', '--fault', 'none'], '"none" is not a choice. The faults are: bot-protection, '],
      [['demo', 'journey.yaml'], 'too many arguments'],
      [['demo', '--runs', '3'], "unknown option '--runs'"],
    ];
    for (const [argv, message] of cases) {
      const result = await cli(argv, { cwd });
      expect(result.code, argv.join(' ')).toBe(2);
      expect(result.err, argv.join(' ')).toContain(message);
      expect(result.out, argv.join(' ')).toBe('');
    }
    expect(existsSync(join(cwd, '.agentrypoint'))).toBe(false);
  });

  test('the real entry point runs the tour under plain Node, with no colour in a pipe', async () => {
    const cwd = await folder('demo-bin');
    const result = await bin(['demo', '--out', 'tour'], cwd, ['NO_COLOR', 'FORCE_COLOR']);
    expect(result.code).toBe(0);
    expect(result.out).toContain('1 of 2  The shop as it should be');
    expect(result.out).toContain('  Cause:      Cookie or consent banner covers the page');
    expect(result.out).not.toContain(ESCAPE);
    expect(existsSync(join(cwd, 'tour', '2-consent-banner', 'report.html'))).toBe(true);
  });
});
