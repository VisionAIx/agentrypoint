/**
 * Tests of the command line. Most run `main` in-process with their own folder, environment and
 * output; a few start the real `bin.ts` under plain Node, to prove the entry point itself works.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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

/** Run the command in-process, in its own folder with its own environment. */
async function cli(
  argv: string[],
  options: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    deps?: CliDeps;
    /** Sees each line as the command prints it. */
    onOut?: (line: string) => void;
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
    for (const command of ['init', 'validate', 'run', 'report', 'traffic', 'doctor']) {
      expect(help.out).toMatch(new RegExp(`^ {2}${command}\\b`, 'm'));
    }
    // What is true: the harness refuses what it recognises, and says where to read the limits.
    expect(help.out).toContain(
      'the harness refuses every action it recognises that would pay or\nplace an order',
    );
    expect(help.out).toContain('docs/security.md, "Limits you should know about"');
    expect(help.out).not.toContain('never pays');
  });
});
