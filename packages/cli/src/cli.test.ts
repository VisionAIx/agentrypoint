/**
 * Tests of the command line. Most run `main` in-process with their own folder, environment and
 * output; a few start the real `bin.ts` under plain Node, to prove the entry point itself works.
 */
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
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

/** Run the command in-process, in its own folder with its own environment. */
async function cli(
  argv: string[],
  options: { cwd?: string; env?: Record<string, string | undefined>; deps?: CliDeps } = {},
): Promise<Result> {
  const out: string[] = [];
  const err: string[] = [];
  const env = options.env ?? {};
  const io: CliIo = {
    cwd: options.cwd ?? work,
    env,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    // What `process.loadEnvFile` does, into this test's environment instead of the process's.
    loadEnvFile: (path) => {
      for (const [name, value] of Object.entries(parseEnv(readFileSync(path, 'utf8')))) {
        if (env[name] === undefined) env[name] = value;
      }
    },
  };
  const code = await main(argv, io, options.deps ?? browserOk);
  return { code, out: out.join('\n'), err: err.join('\n'), all: [...out, ...err].join('\n') };
}

/** Run the real entry point under plain Node, with the named variables removed from its environment. */
function bin(argv: string[], cwd: string, unset: string[] = []): Promise<Result> {
  const env = { ...process.env };
  for (const name of unset) delete env[name];
  return new Promise((done) => {
    execFile(process.execPath, [BIN, ...argv], { cwd, env, timeout: 90_000 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      done({ code, out: stdout, err: stderr, all: `${stdout}\n${stderr}` });
    });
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
      'demo-store.yaml',
      'shopify-add-to-basket.yaml',
      'woocommerce-add-to-basket.yaml',
    ]);
    for (const file of files) {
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

describe('init', () => {
  test('writes a starter journey that is valid as written', async () => {
    const cwd = await folder('init');
    const result = await cli(['init'], { cwd });
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain('Wrote journey.yaml.');
    expect(await readFile(join(cwd, 'journey.yaml'), 'utf8')).toContain('stop_before: checkout');
    expect((await cli(['validate', 'journey.yaml'], { cwd })).code).toBe(0);
  });

  test('takes the site and the file name, and does not replace a file unless told to', async () => {
    const cwd = await folder('init-site');
    const first = await cli(['init', 'shop.yaml', '--site', 'https://shop.example'], { cwd });
    expect(first.code).toBe(0);
    expect(await readFile(join(cwd, 'shop.yaml'), 'utf8')).toContain('site: "https://shop.example"');

    await writeFile(join(cwd, 'shop.yaml'), 'mine', 'utf8');
    const again = await cli(['init', 'shop.yaml'], { cwd });
    expect(again.code).toBe(1);
    expect(again.err).toContain('shop.yaml already exists');
    expect(await readFile(join(cwd, 'shop.yaml'), 'utf8')).toBe('mine');
    expect((await cli(['init', 'shop.yaml', '--force'], { cwd })).code).toBe(0);
    expect(await readFile(join(cwd, 'shop.yaml'), 'utf8')).toContain('name: add-to-basket');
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
  });

  test('--demo with a fault exits 1 and gives the cause and its typical fix', async () => {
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
    expect(result.out).toContain(
      'Typical fix: Make the banner dismissible by keyboard and label its buttons.',
    );
    expect(existsSync(join(cwd, 'evidence', 'report.html'))).toBe(true);
    expect(existsSync(join(cwd, '.agentrypoint'))).toBe(false);
  });

  test('a run that is an engine fault is said to be one, and no key or address is needed to see it', async () => {
    const cwd = await folder('run-no-model');
    const result = await cli(['run', '--demo', '--model', 'default', '--runs', '1'], { cwd, env: {} });
    expect(result.code).toBe(1);
    expect(result.out).toContain('run 1 of 1  error');
    expect(result.out).toContain('AGENTRYPOINT_MODEL');
    expect(result.out).toContain(
      '0 of 1 passed: agent generic, model none, fidelity "Generic agent", origin local',
    );
    expect(result.out).toContain('Engine faults: 1. An engine fault is not a result about the site.');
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
  });

  test('exits 1 when Chromium does not start, and says how to install it', async () => {
    const detail = 'Chromium is not installed. Install it with: pnpm exec playwright install chromium';
    const result = await cli(['doctor'], {
      cwd: await folder('doctor-no-browser'),
      deps: { browserStatus: async () => ({ ok: false, version: null, detail }) },
    });
    expect(result.code).toBe(1);
    expect(result.out).toContain(`  problem  ${detail}`);
    expect(result.out).toContain('Not ready');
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
    expect(version).toMatchObject({ code: 0, out: '0.1.0' });
    const help = await cli(['--help']);
    expect(help.code).toBe(0);
    for (const command of ['init', 'validate', 'run', 'report', 'doctor']) {
      expect(help.out).toMatch(new RegExp(`^ {2}${command}\\b`, 'm'));
    }
    expect(help.out).toContain('never pays');
  });
});
