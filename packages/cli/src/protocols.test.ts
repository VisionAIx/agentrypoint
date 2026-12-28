/**
 * Tests of `agentrypoint protocols`: the check that needs no browser. The demo store and a small
 * server of this file's own stand in for a store, on this machine.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PLANTED_DIFFERENCES } from '@agentrypoint/demo-store';
import { ROW_IDS } from '@agentrypoint/protocols';
import { USER_AGENT } from '@agentrypoint/spec';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { CliIo } from './io.ts';
import { main } from './main.ts';

vi.setConfig({ testTimeout: 60_000 });

const ESCAPE = String.fromCharCode(27);

let work: string;
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'agentrypoint-protocols-'));
});
afterAll(async () => {
  if (work) await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** Markdown without its code spans: what is left is what a page that shows Markdown reads as markup. */
function outsideCode(markdown: string): string {
  let out = '';
  let i = 0;
  while (i < markdown.length) {
    if (markdown[i] !== '`') {
      out += markdown[i];
      i += 1;
      continue;
    }
    let run = 0;
    while (markdown[i + run] === '`') run += 1;
    const fence = '`'.repeat(run);
    let close = markdown.indexOf(fence, i + run);
    // The closing run is exactly as long as the opening one.
    while (close !== -1 && (markdown[close + run] === '`' || markdown[close - 1] === '`')) {
      close = markdown.indexOf(fence, close + 1);
    }
    if (close === -1) {
      out += fence;
      i += run;
    } else {
      i = close + run;
    }
  }
  return out;
}

async function cli(argv: string[], terminal?: number): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIo = {
    cwd: work,
    env: {},
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    loadEnvFile: () => undefined,
    ...(terminal !== undefined ? { isTerminal: true, columns: terminal } : {}),
  };
  const code = await main(argv, io, {
    browserStatus: async () => {
      throw new Error('this check starts no browser');
    },
  });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

interface Seen {
  method: string;
  path: string;
  agent: string;
}
const servers: Server[] = [];
/** A store on this machine that answers each path with the text given, and anything else with 404. */
async function store(pages: Record<string, string | { status: number; headers?: Record<string, string> }>) {
  const seen: Seen[] = [];
  const server = createServer((request, response) => {
    seen.push({
      method: request.method ?? '',
      path: request.url ?? '',
      agent: request.headers['user-agent'] ?? '',
    });
    const page = pages[request.url ?? ''];
    if (page === undefined) {
      response.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    } else if (typeof page === 'string') {
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(page);
    } else {
      response.writeHead(page.status, page.headers).end();
    }
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

afterAll(async () => {
  await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
});

/** The rows of a printed report: the word each starts with, and its title. */
const rowsOf = (out: string): [string, string][] =>
  [...out.matchAll(/^ {2}(ok|problem|not offered|not known|not checked) +(\S.*)$/gm)].map((match) => [
    match[1] ?? '',
    match[2] ?? '',
  ]);

describe('agentrypoint protocols', () => {
  test('--demo reads the demo store without a browser and finds nothing wrong', async () => {
    const { code, out, err } = await cli(['protocols', '--demo']);
    expect(err).toBe('');
    expect(code).toBe(0);
    const lines = out.split('\n');
    expect(lines[0]).toMatch(
      /^Demo store started on http:\/\/127\.0\.0\.1:\d+\. It stops when this command ends\.$/,
    );
    expect(lines.slice(1, 6)).toEqual([
      '',
      'AgentryPoint protocols',
      '',
      expect.stringMatching(/^Site {5}http:\/\/127\.0\.0\.1:\d+\/$/),
      expect.stringMatching(/^Product {2}http:\/\/127\.0\.0\.1:\d+\/f\/none\/products\/blue-cotton-t-shirt$/),
    ]);
    expect(rowsOf(out)).toEqual([
      ['ok', 'Home page'],
      ['ok', 'robots.txt'],
      ['ok', 'Product data on the page'],
      ['ok', 'Product data from the platform'],
      ['ok', 'UCP profile'],
      ['ok', 'UCP catalogue'],
      ['ok', 'Agreement between interfaces'],
      ['not known', 'ACP'],
      ['not offered', 'llms.txt'],
    ]);
    expect(out).toContain(
      [
        '  ok           Agreement between interfaces',
        "               3 offers read the same in the structured data on the page, Shopify's product data,",
        "               WooCommerce's product data and the UCP catalogue.",
      ].join('\n'),
    );
    expect(out).toContain(
      'The demo store does not read the profile of who calls its catalogue, so a placeholder address was given.',
    );
    expect(lines.slice(-4)).toEqual([
      '',
      expect.stringMatching(
        /^Nothing wrong was found in what the store serves\. \d+ requests were sent, each under this tool's own$/,
      ),
      'name, and no browser was used.',
      'Whether an agent can complete a purchase there is another test: agentrypoint run',
    ]);
  });

  test('--demo --fault interface-mismatch finds what is planted, and exits with 1', async () => {
    const { code, out } = await cli(['protocols', '--demo', '--fault', 'interface-mismatch']);
    expect(code).toBe(1);
    expect(out.split('\n')[0]).toMatch(
      /^Demo store started on http:\/\/127\.0\.0\.1:\d+ with the shop whose interfaces disagree\. It stops when this command ends\.$/,
    );
    expect(rowsOf(out).filter(([status]) => status === 'problem')).toEqual([
      ['problem', 'Agreement between interfaces'],
    ]);
    const planted = PLANTED_DIFFERENCES.reduce((sum, entry) => sum + entry.sizes.length, 0);
    expect(out).toContain(
      `               ${planted} differences in 3 offers across the structured data on the page, Shopify's product`,
    );
    expect(out).toContain(
      [
        '               - Stock of Blue cotton t-shirt - M (BCT-M): out of stock in the structured data on',
        "                 the page; in stock in Shopify's product data, WooCommerce's product data and the",
        '                 UCP catalogue.',
      ].join('\n'),
    );
    expect(out).toMatch(
      /\n1 problem found\. \d+ requests were sent, each under this tool's own name, and no browser was used\.$/,
    );
  });

  test('--json prints the report alone, as JSON', async () => {
    const { code, out } = await cli(['protocols', '--demo', '--fault', 'interface-mismatch', '--json']);
    expect(code).toBe(1);
    const report = JSON.parse(out) as {
      site: string;
      product: string;
      reached: boolean;
      problems: number;
      requests: number;
      rows: { id: string; title: string; status: string; summary: string; details: string[] }[];
      differences: { code: string }[];
    };
    expect(report.rows.map((row) => row.id)).toEqual([...ROW_IDS]);
    expect(report.reached).toBe(true);
    expect(report.problems).toBe(1);
    expect(report.requests).toBeGreaterThan(8);
    expect(report.product).toMatch(/\/f\/interface-mismatch\/products\/blue-cotton-t-shirt$/);
    expect(report.differences.map((difference) => difference.code).sort()).toEqual(
      PLANTED_DIFFERENCES.flatMap((entry) => entry.sizes.map(() => entry.code)).sort(),
    );
  });

  test('a store on this machine is read only with --allow-localhost, and every request names this tool', async () => {
    const { url, seen } = await store({ '/': 'home', '/robots.txt': 'User-agent: *\nDisallow: /\n' });
    const refused = await cli(['protocols', url]);
    expect(refused.code).toBe(1);
    expect(seen).toEqual([]);
    expect(refused.out).toContain('  not known    Home page');
    expect(refused.out).toContain(
      '               Could not be read: 127.0.0.1 is not on the public internet.',
    );
    // The rows that were not looked at are left out of what is printed. JSON keeps them.
    expect(rowsOf(refused.out)).toEqual([['not known', 'Home page']]);
    expect(refused.out.split('\n').slice(-3)).toEqual([
      '',
      'The site could not be read, so nothing was checked. This is not a result about the store.',
      'A site on this machine is read only with --allow-localhost.',
    ]);
    const asJson = await cli(['protocols', url, '--json']);
    expect(asJson.code).toBe(1);
    const unread = JSON.parse(asJson.out) as { reached: boolean; rows: { status: string }[] };
    expect(unread.reached).toBe(false);
    expect(unread.rows.map((row) => row.status)).toEqual(['unknown', ...Array(8).fill('skipped')]);
    expect(seen).toEqual([]);

    const { code, out } = await cli(['protocols', url, '--allow-localhost']);
    expect(code).toBe(1);
    expect(out).toContain('  problem      robots.txt');
    expect(out).toContain(
      '               Asks 7 of the 7 named agents that shop or search for people to stay out.',
    );
    expect(seen.map((request) => `${request.method} ${request.path}`).sort()).toEqual([
      'GET /',
      'GET /.well-known/acp.json',
      'GET /.well-known/ucp',
      'GET /llms.txt',
      'GET /robots.txt',
    ]);
    expect(new Set(seen.map((request) => request.agent))).toEqual(new Set([USER_AGENT]));
    expect(out).toMatch(/\n1 problem found\. 5 requests were sent/);
  });

  test('what a store writes is printed as text, whatever it holds', async () => {
    const name = `Mug${ESCAPE}[2J${ESCAPE}]0;owned\u0007 \u202Egnp.exe`;
    const data = { '@type': 'Product', name, offers: { '@type': 'Offer', price: '7.50' } };
    const { url } = await store({
      '/': 'home',
      '/products/mug': `<script type="application/ld+json">${JSON.stringify(data)}</script>`,
      '/.well-known/ucp': JSON.stringify({
        ucp: {
          version: '2026-08-25',
          services: { shop: [{ transport: `mcp${ESCAPE}[2J`, endpoint: `${ESCAPE}[31mhttps://x.example/` }] },
          capabilities: { [`search${ESCAPE}]0;owned\u0007`]: [] },
          payment_handlers: {},
        },
      }),
    });
    const argv = ['protocols', url, '--product', '/products/mug', '--allow-localhost'];
    const { code, out } = await cli(argv);
    expect(code).toBe(1);
    expect(out).not.toContain(ESCAPE);
    expect(out).not.toContain('\u0007');
    expect(out).not.toContain('\u202E');
    expect(out).toContain('  problem      Product data on the page\n               "Mug gnp.exe": 1 offer.');
    expect(out).toContain('Version 2026-08-25; over mcp; offers search; no payment handler.');
    // As JSON the words are kept whole, and what could act on a terminal is written as an escape.
    const json = await cli([...argv, '--json']);
    expect(json.out.replaceAll('\n', '')).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]/u);
    const parsed = JSON.parse(json.out) as { rows: { id: string; summary: string }[] };
    expect(parsed.rows.find((row) => row.id === 'product_page')?.summary).toContain('\u202Egnp.exe');
    // On a terminal there is colour, and it is this command's own: without it, the same lines.
    const painted = await cli(argv, 101);
    expect(painted.out).toContain(`${ESCAPE}[31mproblem${ESCAPE}[39m`);
    const colours = new RegExp(`${ESCAPE}\\[\\d+m`, 'g');
    expect(painted.out.replace(colours, '')).toBe(out);
  });

  test('--out writes the result as JSON and as Markdown, beside what is printed', async () => {
    const { code, out } = await cli([
      'protocols',
      '--demo',
      '--fault',
      'interface-mismatch',
      '--out',
      'result',
    ]);
    expect(code).toBe(1);
    expect(out.split('\n').at(-1)).toBe('Written to result: protocols.md and protocols.json');
    const json = JSON.parse(await readFile(join(work, 'result', 'protocols.json'), 'utf8')) as {
      site: string;
      problems: number;
      rows: unknown[];
    };
    expect(json.problems).toBe(1);
    expect(json.rows).toHaveLength(ROW_IDS.length);
    const markdown = await readFile(join(work, 'result', 'protocols.md'), 'utf8');
    const site = json.site;
    expect(markdown.split('\n').slice(0, 9)).toEqual([
      `## Protocol check: \`${site}\``,
      '',
      `Product page: \`${site}f/interface-mismatch/products/blue-cotton-t-shirt\``,
      '',
      '- **ok** Home page: `Answered 200 to a request that says it is a bot.`',
      '- **ok** robots.txt: `No robots.txt (404). Nothing is asked of any agent.`',
      '- **ok** Product data on the page: `"Blue cotton t-shirt": 3 offers, each with a price, a currency and whether it is in stock.`',
      "- **ok** Product data from the platform: `Shopify's product data gives 3 offers and WooCommerce's Store API gives 3 offers.`",
      '- **ok** UCP profile: `Version 2026-08-25; over mcp; offers catalogue search and catalogue lookup; no payment handler.`',
    ]);
    expect(markdown).toContain(
      [
        "- **problem** Agreement between interfaces: `4 differences in 3 offers across the structured data on the page, Shopify's product data, WooCommerce's product data and the UCP catalogue.`",
        "  - `Price of Blue cotton t-shirt - S (BCT-S): 18.00 GBP in the structured data on the page, Shopify's product data and WooCommerce's product data; 15.00 GBP in the UCP catalogue.`",
      ].join('\n'),
    );
    expect(markdown).toContain('\n- **not known** ACP: `Cannot be told from outside.`\n');
    expect(markdown).toContain('\n- **not offered** llms.txt: `Not served.`\n');
    expect(markdown).toMatch(
      /\n\n1 problem found\. \d+ requests were sent, each under this tool's own name, and no browser was used\.\n$/,
    );

    // With --json the files are written too, and nothing but the JSON is printed.
    const quiet = await cli(['protocols', '--demo', '--json', '--out', 'quiet']);
    expect(quiet.code).toBe(0);
    expect((JSON.parse(quiet.out) as { problems: number }).problems).toBe(0);
    expect(await readFile(join(work, 'quiet', 'protocols.md'), 'utf8')).toContain(
      'Nothing wrong was found in what the store serves.',
    );
  });

  test('in the Markdown, what a store writes is code and nothing else', async () => {
    const name =
      'Mug ](https://evil.example/x) @someone <img src=x> ``` www.evil.example\n# Heading\n- [x] done \u202egnp.exe \u001b[31mred';
    const data = { '@type': 'Product', name, offers: { '@type': 'Offer', price: '7.50' } };
    const { url } = await store({
      '/': 'home',
      '/products/mug': `<script type="application/ld+json">${JSON.stringify(data)}</script>`,
    });
    const { code } = await cli([
      'protocols',
      url,
      '--product',
      '/products/mug',
      '--allow-localhost',
      '--out',
      'hostile',
    ]);
    expect(code).toBe(1);
    const markdown = await readFile(join(work, 'hostile', 'protocols.md'), 'utf8');
    expect(markdown).toContain('evil.example');
    const markup = outsideCode(markdown);
    for (const words of ['evil.example', '@someone', '<img', 'Heading', '[x]', 'Mug']) {
      expect(markup, words).not.toContain(words);
    }
    // Nothing in the file turns the writing round or is a command to a terminal: it holds no
    // control character but the line break, and no mark that changes the direction of the text.
    expect(markdown.replaceAll('\n', '')).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]/u);
    // Each row is still one line: a line break in a store's words does not start a new one.
    expect(markdown.split('\n').filter((line) => line.startsWith('- **'))).toHaveLength(ROW_IDS.length);
    expect(markdown.split('\n').some((line) => /^#+ Heading|^- \[x\]/.test(line))).toBe(false);
  });

  test('in the Markdown, an address is said as far as its path', async () => {
    // The file is for a job's page, which more people can read than the address was given to. A key
    // after a ? is left out of it. The JSON beside it is the result in full, and keeps the address.
    const { url } = await store({
      '/': 'home',
      '/products/mug?key=A-KEY-FOR-THE-TEST-STORE': '<html></html>',
    });
    const product = '/products/mug?key=A-KEY-FOR-THE-TEST-STORE';
    await cli(['protocols', url, '--product', product, '--allow-localhost', '--out', 'keyed']);
    const markdown = await readFile(join(work, 'keyed', 'protocols.md'), 'utf8');
    expect(markdown).toContain(`Product page: \`${url}/products/mug\``);
    expect(markdown).not.toContain('A-KEY-FOR-THE-TEST-STORE');
    const json = JSON.parse(await readFile(join(work, 'keyed', 'protocols.json'), 'utf8')) as {
      product: string;
    };
    expect(json.product).toBe(`${url}${product}`);
  });

  test('says so and exits with 1 when the result cannot be written', async () => {
    await writeFile(join(work, 'taken'), 'a file, where a folder is asked for');
    const { code, err } = await cli(['protocols', '--demo', '--out', 'taken']);
    expect(code).toBe(1);
    expect(err).toMatch(/^The result could not be written to taken: /);
  });

  test('wrong usage is said in one line and exits with 2, before anything is asked for', async () => {
    const { url, seen } = await store({ '/': 'home' });
    const cases: [string[], string][] = [
      [['protocols'], 'Give the address of a site, or use --demo to check the built-in demo store.'],
      [
        ['protocols', url, '--demo'],
        '--demo checks the built-in demo store. Leave the site out, or leave --demo out.',
      ],
      [
        ['protocols', '--demo', '--product', '/x'],
        '--demo reads a product page of its own. Leave --product out.',
      ],
      [['protocols', url, '--fault', 'interface-mismatch'], '--fault only applies to --demo.'],
      [
        ['protocols', '--demo', '--fault', 'consent-banner'],
        '"consent-banner" is not a fault this check can meet: it opens no page in a browser. The faults are: none, interface-mismatch.',
      ],
      [['protocols', 'ftp://shop.example/'], 'The site must be an https address.'],
      [
        ['protocols', 'https://someone:secret@shop.example/'],
        "The site's address holds a name or a password. Give it without them.",
      ],
      [['protocols', 'https://'], '"https://" is not an address.'],
      [
        ['protocols', url, '--allow-localhost', '--product', 'https://elsewhere.example/products/mug'],
        'The product page is not on the site.',
      ],
      [
        ['protocols', url, '--allow-localhost', '--agent-profile', 'http://agent.example/profile.json'],
        '--agent-profile must be an https address: where your own UCP profile is served.',
      ],
    ];
    for (const [argv, message] of cases) {
      const { code, err, out } = await cli(argv);
      expect(err, argv.join(' ')).toBe(message);
      expect(code, argv.join(' ')).toBe(2);
      expect(out).toBe('');
    }
    expect(seen).toEqual([]);
    expect((await cli(['protocols', 'https://someone:secret@shop.example/'])).err).not.toContain('secret');
  });

  test('a site written without https:// is read as an https address', async () => {
    // Nothing answers at this name, so the check ends at the home page. What is shown is what was asked.
    const { code, out } = await cli(['protocols', 'shop.invalid/store']);
    expect(code).toBe(1);
    expect(out).toContain('Site     https://shop.invalid/store');
    expect(out).toContain(
      '  not known    Home page\n               Could not be read: no address was found for shop.invalid.',
    );
  });
});
