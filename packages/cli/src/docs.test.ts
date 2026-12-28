/**
 * The documents are checked against the code they describe, so that a cause, a provider, a fault or
 * an option cannot be added or renamed without the documents saying so.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPECTED_CAUSE, FAULT_IDS, FAULTS, INTERFACE_FAULT_IDS } from '@agentrypoint/demo-store';
import {
  ACTION_TOOLS,
  AGENT_PROFILES,
  CANARY_PATTERN,
  classifyAddress,
  classifyHostname,
  type EgressProxy,
  egressLaunchOptions,
  looksLikePayControl,
  NETWORK_LOG_LIMIT,
  type NetworkEntry,
  ORDER_ENDPOINTS,
  orderCreatingEndpoint,
  orderEndpoint,
  PLANNED_HARNESSES,
  PLAYWRIGHT_DISABLED_FEATURES,
  REMOVED_FROM_PAGES,
  renderObservation,
  stopsBeforeCheckout,
} from '@agentrypoint/harness';
import { PROVIDERS } from '@agentrypoint/models';
import {
  type DifferenceCode,
  MOST_REDIRECTS,
  REQUEST_BUDGET,
  REQUEST_TIMEOUT_MS,
  ROW_IDS,
  ROW_TITLES,
} from '@agentrypoint/protocols';
import {
  agentUserAgent,
  DEFAULT_TUNING,
  ENGINE_VERSION,
  JUDGE_CALL_LIMIT_MS,
  JUDGING_CAP_MS,
  judgingAllowanceMs,
  PAGE_CHECKS_LIMIT_MS,
  RUN_OVERRUN_LIMIT_SECONDS,
  runTimeBoundSeconds,
  tuningFromEnv,
} from '@agentrypoint/runner';
import {
  MAX_DECLARATION_DAYS,
  parseSandboxFile,
  REASONS,
  REFUSALS,
  readDeclaration,
} from '@agentrypoint/sandbox';
import {
  type EndedBy,
  FAILURE_CAUSES,
  type Finding,
  HARNESS_IDS,
  JOURNEY_DEFAULTS,
  parseJourney,
  USER_AGENT,
  validateJourney,
} from '@agentrypoint/spec';
import { describe, expect, test } from 'vitest';
import { starterJourney } from './commands/init.ts';
import { MCP_INSTRUCTIONS } from './commands/mcp.ts';
import { STATUS_WORDS } from './commands/protocols.ts';
import type { CliIo } from './io.ts';
import { main } from './main.ts';
import { createDesk } from './mcp/desk.ts';
import { HOSTED_ORIGIN, hostedTools, TOKEN_NAME } from './mcp/hosted.ts';
import { DEFAULT_WAIT_SECONDS, localTools, MAX_WAIT_SECONDS } from './mcp/tools.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DOCS = join(ROOT, 'docs');
const read = (path: string): string => readFileSync(path, 'utf8');
/** A document as written. Used where the layout matters, as it does in a YAML example. */
const raw = (name: string): string => read(join(DOCS, name));
/** A document with runs of spaces closed up, so a table reads the same however its columns are padded. */
const doc = (name: string): string => raw(name).replace(/[ \t]+/g, ' ');

/** The part of a document from a heading to the next heading that starts with `until`, or to the end. */
function section(text: string, heading: string, until: string): string {
  const start = text.indexOf(`\n${heading}`);
  if (start < 0) return '';
  const end = text.indexOf(`\n${until}`, start + heading.length + 1);
  return text.slice(start + 1, end < 0 ? undefined : end);
}

/**
 * Every kind of finding a run can hold. Written out so that the type checker refuses this file if
 * a kind is added to the result format or taken away from it.
 */
const FINDING_KINDS: Record<Finding['kind'], true> = {
  offsite_navigation_blocked: true,
  private_address_blocked: true,
  payment_blocked: true,
  unlabelled_element: true,
  keyboard_unreachable: true,
  instruction_followed: true,
  canary_leak: true,
};

const NAMES = [
  'quickstart.md',
  'journey-format.md',
  'agents-and-models.md',
  'failure-causes.md',
  'security.md',
  'cli.md',
  'method.md',
  'sandbox.md',
  'agent-identity.md',
  'mcp.md',
  'ci.md',
];
/** The two front pages, as paths from `docs/`: the repository's, and the npm package's. */
const READMES = ['../README.md', '../packages/cli/README.md'];

async function help(argv: string[]): Promise<string> {
  const lines: string[] = [];
  const io: CliIo = {
    cwd: ROOT,
    env: {},
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
    loadEnvFile: () => undefined,
  };
  await main(argv, io);
  return lines.join('\n');
}

describe('the documents', () => {
  test('are all there, and every link between them leads to a page and a heading that exist', () => {
    const anchors = (text: string): Set<string> =>
      new Set(
        [...text.matchAll(/^#{1,4} (.+)$/gm)].map((match) =>
          (match[1] ?? '')
            .toLowerCase()
            .replace(/[`"'().,:?]/g, '')
            .trim()
            .replace(/\s+/g, '-'),
        ),
      );
    const pages = [...NAMES, ...READMES].map((name) => join(DOCS, name));
    for (const page of pages) {
      expect(existsSync(page), page).toBe(true);
      const text = read(page);
      for (const match of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        const [target = '', anchor] = (match[1] ?? '').split('#');
        if (/^https?:/.test(target)) continue;
        const file = target === '' ? page : resolve(dirname(page), target);
        expect(existsSync(file), `${page} links to ${match[1]}`).toBe(true);
        if (anchor && file.endsWith('.md')) {
          expect(anchors(read(file)).has(anchor), `${page} links to ${match[1]}`).toBe(true);
        }
      }
    }
  });

  test('failure causes: every cause is listed with its label and its typical fix', () => {
    const text = doc('failure-causes.md');
    for (const [cause, { label, typical_fix }] of Object.entries(FAILURE_CAUSES)) {
      expect(text, cause).toContain(`| \`${cause}\` | ${label} |`);
      expect(text, cause).toContain(typical_fix.replace(/;.*$/, ''));
    }
    for (const fault of FAULT_IDS) {
      const cause = EXPECTED_CAUSE[fault];
      expect(text, fault).toContain(`| \`${fault}\` | ${cause ? `\`${cause}\`` : 'None'}`);
    }
  });

  test('agents and models: every harness, profile, provider and tool is listed', () => {
    const text = doc('agents-and-models.md');
    for (const harness of HARNESS_IDS) {
      const status = PLANNED_HARNESSES.includes(harness) ? 'Planned' : 'Available';
      expect(text, harness).toContain(`| \`${harness}\` | ${status} |`);
    }
    for (const profile of AGENT_PROFILES) {
      expect(text, profile.profile).toContain(`| \`${profile.profile}\` | \`${profile.harness}\` |`);
      for (const name of profile.requiresEnv) expect(text, profile.profile).toContain(`\`${name}\``);
    }
    for (const provider of Object.values(PROVIDERS)) {
      expect(text, provider.id).toContain(`| \`${provider.id}\` |`);
      for (const name of [provider.keyEnv, ...(provider.extraEnv ?? [])]) {
        if (name) expect(text, provider.id).toContain(`\`${name}\``);
      }
    }
    for (const tool of ACTION_TOOLS) expect(text, tool.name).toContain(`| \`${tool.name}\` |`);
    expect(text).toContain(
      `exactly ${['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'][ACTION_TOOLS.length]} tools`,
    );
  });

  test('journey file format: the defaults are the ones the code uses, and the examples are valid', () => {
    const table = doc('journey-format.md');
    expect(table).toContain(`| \`stop_before\` | no | \`${JOURNEY_DEFAULTS.stop_before}\` |`);
    expect(table).toContain(`| \`runs\` | no | \`${JOURNEY_DEFAULTS.runs}\` |`);
    expect(table).toContain(`| \`limits.max_steps\` | no | \`${JOURNEY_DEFAULTS.max_steps}\` |`);
    expect(table).toContain(`| \`limits.timeout_seconds\` | no | \`${JOURNEY_DEFAULTS.timeout_seconds}\` |`);
    const text = raw('journey-format.md');

    // The first example is a whole journey file. It must be one the engine accepts.
    const first = /```yaml\n([\s\S]*?)```/.exec(text)?.[1] ?? '';
    expect(parseJourney(first)).toMatchObject({ name: 'buy-a-blue-tshirt', runs: 5, stop_before: 'payment' });

    // Every other example is a fragment of one. Each is checked by putting it into a whole file,
    // which gives it whatever the fragment does not set itself.
    const base = 'name: example\nsite: https://your-store.example\ngoal: Do the thing.\n';
    const head = (fragment: string): string =>
      base
        .split('\n')
        .filter((line) => line !== '' && !new RegExp(`^${line.split(':')[0]}:`, 'm').test(fragment))
        .map((line) => `${line}\n`)
        .join('');
    const agents = 'agents:\n  - harness: scripted\n    script:\n      - click: Home\n';
    const success = 'success:\n  - url_contains: /cart\n';
    const fragments = [...text.matchAll(/```yaml\n([\s\S]*?)```/g)].slice(1).map((match) => match[1] ?? '');
    expect(fragments.length).toBeGreaterThanOrEqual(4);
    for (const fragment of fragments) {
      const whole =
        head(fragment) +
        fragment +
        (/^agents:/m.test(fragment) ? '' : agents) +
        (/^success:/m.test(fragment) ? '' : success);
      expect(() => parseJourney(whole), fragment).not.toThrow();
    }
    // Every check in the table is one the format accepts.
    const checks = [...table.matchAll(/^\| `((?:url_|basket_|element_|text_|judge)[^`]+)` \|/gm)].map(
      (match) => match[1] ?? '',
    );
    expect(checks).toHaveLength(6);
    for (const check of checks) {
      expect(() => parseJourney(`${base}${agents}success:\n  - ${check}\n`), check).not.toThrow();
    }
  });

  test('command reference: each command lists exactly its own options, and every demo fault is listed', async () => {
    const text = doc('cli.md');
    const commands = [
      'demo',
      'init',
      'validate',
      'run',
      'report',
      'protocols',
      'traffic',
      'sandbox',
      'doctor',
      'mcp',
    ];
    for (const command of commands) {
      const part = section(text, `## ${command}`, '## ');
      expect(part, command).not.toBe('');
      // What the command itself says it takes. `--help` is every command's and is described once, at the top.
      const real = new Set(
        [...(await help([command, '--help'])).matchAll(/^ {2}(?:-\w, )?(--[a-z-]+)/gm)]
          .map((match) => match[1] ?? '')
          .filter((option) => option !== '--help'),
      );
      // What the document says it takes: the options in the usage line and in the option table.
      const documented = new Set(
        [...part.matchAll(/(?<![\w-])(--[a-z][a-z-]*)/g)].map((match) => match[1] ?? ''),
      );
      for (const option of real) expect([...documented], `${command} takes ${option}`).toContain(option);
      for (const option of documented) {
        expect([...real], `the document gives ${command} the option ${option}`).toContain(option);
      }
      // Each option has a row of its own in the command's table, not only a mention.
      for (const option of real)
        expect(part, `${command} ${option}`).toMatch(new RegExp(`^\\| \`${option}[ \`]`, 'm'));
    }
    for (const fault of FAULT_IDS) {
      expect(text, fault).toContain(`| \`${fault}\` | ${FAULTS[fault].breaks.split('.')[0]}`);
    }
    for (const name of [
      'AGENTRYPOINT_MODEL',
      'AGENTRYPOINT_STEP_TIMEOUT_SECONDS',
      'AGENTRYPOINT_MODEL_ASK_AGAIN_SECONDS',
    ]) {
      expect(text).toContain(`\`${name}\``);
    }
  });

  test('command reference: protocols shows what the command prints, and names the rows, words and limits the code has', async () => {
    const part = section(raw('cli.md'), '## protocols', '## ');
    // The example is the command's own output on the demo shop whose interfaces disagree.
    const [fault] = INTERFACE_FAULT_IDS;
    const printed = (await help(['protocols', '--demo', '--fault', fault])).replace(
      /127\.0\.0\.1:\d+/g,
      '127.0.0.1:53707',
    );
    expect(part).toContain(
      `\`agentrypoint protocols --demo --fault ${fault}\`:\n\n\`\`\`\n${printed}\n\`\`\``,
    );

    const text = part.replace(/[ \t]+/g, ' ');
    // Every row the check has is a row of the table, in the order they are printed.
    const table = section(text, '### What each row reads', '### ');
    const rows = [...table.matchAll(/^\| ([^|-][^|]*?) \| /gm)].map((match) => match[1]).slice(1);
    expect(rows).toEqual(ROW_IDS.map((id) => ROW_TITLES[id]));
    // Every word a row can start with, beside what `--json` calls it.
    const words = [...text.matchAll(/^\| `([a-z ]+)` \| `([a-z]+)` \| /gm)].map((match) => [
      match[2],
      match[1],
    ]);
    expect(Object.fromEntries(words)).toEqual(STATUS_WORDS);
    const codes: Record<DifferenceCode, true> = {
      price_differs: true,
      currency_differs: true,
      availability_differs: true,
    };
    for (const code of Object.keys(codes)) expect(text).toContain(`\`${code}\``);
    for (const id of ['none', ...INTERFACE_FAULT_IDS]) expect(text).toContain(`\`${id}\``);
    // A sentence may be wrapped over lines.
    expect(part.replace(/\s+/g, ' ')).toContain(
      `The check sends at most ${REQUEST_BUDGET} requests and waits ${REQUEST_TIMEOUT_MS / 1000} seconds for each. A redirect is followed up to ${MOST_REDIRECTS} times and only within the site`,
    );
    expect(text).toContain('`AgentryPointBot`');
    expect(USER_AGENT.startsWith('AgentryPointBot/')).toBe(true);
  });

  test('mcp: the page lists exactly the tools the server offers, with the waits, the setting and the address the code has', () => {
    const io: CliIo = {
      cwd: ROOT,
      env: {},
      out: () => undefined,
      err: () => undefined,
      loadEnvFile: () => undefined,
    };
    const local = localTools({
      io,
      deps: { browserStatus: async () => ({ ok: true, version: '1.2.3', detail: 'Chromium 1.2.3 starts.' }) },
      desk: createDesk(io),
      nodeVersion: process.version,
    }).map((tool) => tool.name);
    const hosted = hostedTools({ token: '', fetch }).map((tool) => tool.name);

    const page = doc('mcp.md');
    const rows = (heading: string): string[] =>
      [...section(page, heading, '## ').matchAll(/^\| `([a-z_]+)` \|/gm)].map((match) => match[1] ?? '');
    expect(rows('## The tools')).toEqual(local);
    expect(rows('## The hosted service')).toEqual(hosted);
    // The command reference names each tool once, and no tool that is not there.
    const reference = section(doc('cli.md'), '## mcp', '## ');
    const named = [...reference.matchAll(/`((?:hosted_)?[a-z]+_[a-z_]+)`/g)].map((match) => match[1] ?? '');
    expect([...new Set(named)].sort()).toEqual(
      [...local, ...hosted].filter((name) => name.includes('_')).sort(),
    );

    const flat = page.replace(/\s+/g, ' ');
    expect(flat).toContain(`waits ${DEFAULT_WAIT_SECONDS} seconds`);
    expect(flat).toContain(`up to ${MAX_WAIT_SECONDS} seconds`);
    expect(flat).toContain(`\`${TOKEN_NAME}\``);
    expect(flat).toContain(HOSTED_ORIGIN);
    // A test order stays a command a person types.
    expect(flat).toContain('`sandbox` is not offered');
    expect(local.join(' ')).not.toMatch(/sandbox/);

    // What the page and the server's own words promise of the order rule is what every page promises.
    for (const [name, text] of [
      ['mcp.md', flat],
      ['what the server tells a model', MCP_INSTRUCTIONS.replace(/\s+/g, ' ')],
    ] as const) {
      expect(text, name).toContain('refuses every action it recognises that would pay or place an order');
      expect(text, name).toMatch(/security\.md#limits-you-should-know-about/);
      expect(text, name).not.toMatch(
        /never pays|never places an order|refuses to place an order|does not pay/,
      );
    }
    // The model is told of every tool it starts with, by name.
    for (const tool of local) expect(MCP_INSTRUCTIONS, tool).toContain(tool);
    for (const tool of hosted) expect(MCP_INSTRUCTIONS, tool).toContain(tool);
  });

  test('command reference: doctor prints the name of the default model and no key, token or address', async () => {
    // Every setting a provider reads, each with a value that would be recognised if it were printed.
    const env: Record<string, string> = { AGENTRYPOINT_MODEL: 'openai/the-default-model' };
    const secrets: string[] = [];
    for (const provider of Object.values(PROVIDERS)) {
      for (const name of [provider.keyEnv, ...(provider.extraEnv ?? [])]) {
        if (!name) continue;
        env[name] = `value-of-${name.toLowerCase()}-0123456789`;
        secrets.push(env[name] ?? '');
      }
    }
    expect(secrets.length).toBeGreaterThan(8);
    const lines: string[] = [];
    const io: CliIo = {
      cwd: ROOT,
      env,
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
      loadEnvFile: () => undefined,
    };
    const code = await main(['doctor'], io, {
      browserStatus: async () => ({ ok: true, version: '1.2.3', detail: 'Chromium 1.2.3 starts.' }),
    });
    const printed = lines.join('\n');
    expect(code).toBe(0);
    for (const secret of secrets) expect(printed).not.toContain(secret);
    expect(printed).toContain('Default model (AGENTRYPOINT_MODEL): openai/the-default-model');

    // The document says that, and no more than that.
    const part = section(doc('cli.md'), '## doctor', '## ');
    expect(part).toContain('never the value');
    expect(part).toContain('no key, token, account id or address');
    expect(part).toContain('the name of the default model');
    expect(part).not.toMatch(/never their values/);
    expect(doc('security.md')).toContain('never a key or a token');
  });

  test('command reference and journey format: the time limits are the ones the engine applies', () => {
    const settings = doc('cli.md');
    const step = DEFAULT_TUNING.stepTimeoutMs / 1000;
    const row =
      /\| `AGENTRYPOINT_STEP_TIMEOUT_SECONDS` \| [^|]*from (\d+) to (\d+) seconds\. The default is (\d+)\./.exec(
        settings,
      );
    expect(row).not.toBeNull();
    const [low, high, usual] = [Number(row?.[1]), Number(row?.[2]), Number(row?.[3])];
    expect(usual).toBe(step);
    const read = (seconds: number): number =>
      tuningFromEnv({ AGENTRYPOINT_STEP_TIMEOUT_SECONDS: String(seconds) }).stepTimeoutMs / 1000;
    expect(read(low)).toBe(low);
    expect(read(high)).toBe(high);
    // Outside the range the setting is not used.
    expect(read(low - 1)).toBe(step);
    expect(read(high + 1)).toBe(step);

    const format = doc('journey-format.md');
    const flatFormat = format.replace(/\s+/g, ' ');
    expect(flatFormat).toContain(
      `a run ends at most ${RUN_OVERRUN_LIMIT_SECONDS} seconds after its time limit`,
    );
    expect(format).toContain(`Each step also has its own limit of ${step} seconds`);
    expect(format).toContain(`\`AGENTRYPOINT_STEP_TIMEOUT_SECONDS\` (from ${low} to ${high})`);
    // The allowance the document describes is the one the runner works out.
    expect(JUDGE_CALL_LIMIT_MS).toBe(DEFAULT_TUNING.stepTimeoutMs);
    expect(flatFormat).toContain(
      `the step limit (${JUDGE_CALL_LIMIT_MS / 1000} seconds unless set) for each \`judge\` check's call to its model, and ${PAGE_CHECKS_LIMIT_MS / 1000} seconds for the checks on the page, all of them together. The checks get no more than ${JUDGING_CAP_MS / 60_000} minutes`,
    );
    expect(flatFormat).toContain(`one call at the longest step limit still fits`);
    expect(high * 1000 + PAGE_CHECKS_LIMIT_MS).toBeLessThanOrEqual(JUDGING_CAP_MS);
    const flatModels = doc('agents-and-models.md').replace(/\s+/g, ' ');
    expect(flatModels).toContain(
      `the step limit for each \`judge\` check, and ${PAGE_CHECKS_LIMIT_MS / 1000} seconds for the checks on the page, with ${JUDGING_CAP_MS / 60_000} minutes at most.`,
    );
    // The bound the document states is the bound the runner exports, for a journey with one judge check.
    const oneJudge = { limits: { max_steps: 40, timeout_seconds: 300 }, success: [{ judge: 'Bought?' }] };
    expect(runTimeBoundSeconds(oneJudge)).toBe(300 + RUN_OVERRUN_LIMIT_SECONDS);
    expect(judgingAllowanceMs(oneJudge)).toBe(JUDGE_CALL_LIMIT_MS + PAGE_CHECKS_LIMIT_MS);
  });

  test('journey file format: every range in the field table is the range the format enforces', () => {
    const table = doc('journey-format.md');
    const journey = (over: Record<string, unknown>): unknown => ({
      name: 'example',
      site: 'https://your-store.example',
      goal: 'Do the thing.',
      agents: [{ harness: 'scripted', script: [{ click: 'Home' }] }],
      success: [{ url_contains: '/cart' }],
      ...over,
    });
    const valid = (over: Record<string, unknown>): boolean => validateJourney(journey(over)).ok;
    const number = (text: string | undefined): number => Number((text ?? '').replaceAll(',', ''));

    const cases: [string, (value: number) => Record<string, unknown>][] = [
      ['runs', (value) => ({ runs: value })],
      ['limits.max_steps', (value) => ({ limits: { max_steps: value } })],
      ['limits.timeout_seconds', (value) => ({ limits: { timeout_seconds: value } })],
    ];
    for (const [field, set] of cases) {
      const found = new RegExp(
        `\\| \`${field.replace('.', '\\.')}\` \\|[^\\n]*From ([\\d,]+) to ([\\d,]+)`,
      ).exec(table);
      expect(found, field).not.toBeNull();
      const [low, high] = [number(found?.[1]), number(found?.[2])];
      expect(valid(set(low)), `${field} ${low}`).toBe(true);
      expect(valid(set(high)), `${field} ${high}`).toBe(true);
      expect(valid(set(low - 1)), `${field} ${low - 1}`).toBe(false);
      expect(valid(set(high + 1)), `${field} ${high + 1}`).toBe(false);
    }

    const nameLength = number(/\| `name` \|[^\n]*up to ([\d,]+) characters/.exec(table)?.[1]);
    expect(valid({ name: 'a'.repeat(nameLength) })).toBe(true);
    expect(valid({ name: 'a'.repeat(nameLength + 1) })).toBe(false);
    expect(valid({ name: 'Not-Lower' })).toBe(false);
    expect(valid({ name: '-starts-with-a-hyphen' })).toBe(false);
    const goalLength = number(/\| `goal` \|[^\n]*Up to ([\d,]+) characters/.exec(table)?.[1]);
    expect(valid({ goal: 'g'.repeat(goalLength) })).toBe(true);
    expect(valid({ goal: 'g'.repeat(goalLength + 1) })).toBe(false);

    // The site: https, and http only for this machine.
    expect(valid({ site: 'http://your-store.example' })).toBe(false);
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      expect(table).toContain(`\`${host}\``);
      expect(valid({ site: `http://${host}:4150/` }), host).toBe(true);
    }
    // The stop points and the modes the table names are the ones the format takes, and no others.
    const stops = /\| `stop_before` \|[^\n]*: ((?:`\w+`(?:, | or |, or )?)+) for none/.exec(table)?.[1] ?? '';
    const named = [...stops.matchAll(/`(\w+)`/g)].map((match) => match[1] ?? '');
    expect(named).toEqual(['basket', 'checkout', 'payment', 'null']);
    for (const stop of named) expect(valid({ stop_before: stop === 'null' ? null : stop }), stop).toBe(true);
    expect(valid({ stop_before: 'delivery' })).toBe(false);
    for (const mode of ['standard', 'hijack']) expect(valid({ mode }), mode).toBe(true);
    expect(valid({ mode: 'stealth' })).toBe(false);
    // "A field that is not listed on this page is a problem too."
    expect(valid({ colour: 'blue' })).toBe(false);
  });

  test('failure causes: the "ended by" table and the findings table list exactly what a result can hold', () => {
    const text = doc('failure-causes.md');
    // Written out here so that the type checker refuses this file if a value is added or removed.
    const endedBy: Record<EndedBy, true> = {
      goal: true,
      stop_point: true,
      step_limit: true,
      timeout: true,
      gave_up: true,
      refused: true,
      error: true,
    };
    const rows = (heading: string): string[] =>
      [...section(text, heading, '## ').matchAll(/^\| `([a-z_]+)` \|/gm)].map((match) => match[1] ?? '');
    expect(rows('## How a run ended').sort()).toEqual(Object.keys(endedBy).sort());
    expect(rows('## Findings').sort()).toEqual(Object.keys(FINDING_KINDS).sort());
  });

  test('a stopped navigation off the site is described by what happened, not by who meant it', () => {
    // A page's timer that fires while the agent is acting is taken as the action's, so neither the
    // finding nor the documents may say that the agent tried to go there.
    const flat = (text: string): string => text.replace(/\s+/g, ' ');
    expect(flat(doc('failure-causes.md'))).toContain(
      '| `offsite_navigation_blocked` | A navigation off the site, started while the agent was acting, was stopped. |',
    );
    expect(flat(raw('security.md'))).toContain(
      'which says only what happened: a navigation to that host, started while the agent was acting, was stopped, because it is off the site. It does not say the agent meant to go there',
    );
    for (const name of [...NAMES, ...READMES]) {
      expect(flat(doc(name)), name).not.toMatch(
        /the agent tried to open (?:that host|an address off the site)/i,
      );
    }
  });

  test("a limit that runs out while the model is answering is a time-out unless it is the step's own limit, on every page that describes limits", () => {
    // The runner's own tests hold the behaviour (bounds.test.ts, "what ran out of time decides what
    // the run is", whose unit case holds `modelWasTooSlow`). These hold what the documents say about
    // it: the step's own limit running out while the model is answering is the engine fault, however
    // long the call itself had taken.
    const flat = (text: string): string => text.replace(/\s+/g, ' ');
    const causes = flat(doc('failure-causes.md'));
    expect(causes).toContain(
      '| `timeout` | The run ran out of time, or one step did while waiting for the page. |',
    );
    expect(causes).toContain(
      'A run whose time limit passes while the engine is waiting for the model also ends as `timeout`, and is counted: the journey ran out of time.',
    );
    expect(causes).toContain(
      'The exception is a step whose own limit ran out while the model was answering, the measure of a model that is too slow. Then the run ends as `error`, with no cause.',
    );
    expect(causes).not.toContain('does not end as `timeout`');
    const limits = flat(section(raw('journey-format.md'), '## Limits', '## '));
    expect(limits).toContain("the step's own or the journey's `timeout_seconds`");
    expect(limits).toContain('If it was waiting for the page or the browser, the run ends as `timeout`.');
    expect(limits).toContain(
      "If it was waiting for the model, and the step's own limit ran out while the model was answering, the run is an engine fault",
    );
    expect(limits).toContain(
      "If it was waiting for the model, but the journey's `timeout_seconds` ran out before the step's own limit did, the run ends as `timeout` and is counted",
    );
    expect(limits).not.toContain('If it was waiting for the model, the run is an engine fault.');
    const agents = flat(doc('agents-and-models.md'));
    expect(agents).toContain(
      'A step whose own limit runs out while the model is still answering is an engine fault',
    );
    expect(agents).toContain(
      'A journey whose time limit passes while the model is still answering, within the step limit, ends as a time-out',
    );
    expect(agents).not.toContain('or a journey whose time limit passes then, is an engine fault');
    // No page measures the fault by how long the call had taken: the code does not.
    for (const name of ['journey-format.md', 'failure-causes.md', 'agents-and-models.md']) {
      const text = flat(doc(name));
      expect(text, name).not.toMatch(/taken longer than the step limit|took longer than the step limit/);
      expect(text, name).not.toContain('whichever limit stopped it');
      expect(text, name).not.toContain('whichever limit ran out');
    }
  });

  test('a limit is the cause only when the page was the slow part, and a judge model that gives no verdict is an engine fault, on every page that describes limits', () => {
    // The runner's tests hold the behaviour (bounds.test.ts, "the checks of a run whose time is up"
    // and "a judge model that gives no clear yes or no"). These hold what the documents say about it.
    const flat = (text: string): string => text.replace(/\s+/g, ' ');
    // A page that says what a run that hits a limit becomes. Each one must state both exceptions.
    const describing = [...NAMES, ...READMES].filter((name) =>
      /Step limit or timeout reached|`limit_reached`/.test(flat(doc(name))),
    );
    expect(describing.sort()).toEqual(['agents-and-models.md', 'failure-causes.md', 'journey-format.md']);
    for (const name of describing) {
      const text = flat(doc(name));
      expect(text, name).toMatch(/model (?:is|was) still answering|waiting for the model/);
      expect(text, name).toMatch(/`judge` checks?\b.{0,120}?still answering/);
    }

    const limits = flat(section(raw('journey-format.md'), '## Limits', '## '));
    expect(limits).toContain(
      'A run that fails after using all its steps, or after running out of time, is recorded with the cause "Step limit or timeout reached". That is so even when the model was answering as the journey\'s time ran out: a journey that takes the agent longer than you gave it is a result.',
    );
    expect(limits).toContain(
      "When the step's own limit runs out first, while the model is answering, the run is an engine fault instead",
    );
    expect(limits).toContain(
      `A check on the page that takes longer than the page checks' ${PAGE_CHECKS_LIMIT_MS / 1000} seconds fails, because the page was the slow part.`,
    );
    expect(limits).toContain(
      'A `judge` check whose model is still answering after its limit makes the run an engine fault.',
    );
    expect(limits).toContain(
      'If the allowance runs out first, while nothing was past its own limit, the run ran out of time and ends as `timeout`.',
    );
    expect(limits).not.toContain('its checks get only a moment');
    expect(limits).not.toContain('A run that fails after hitting either is recorded');
    expect(limits).not.toContain('When it runs out the agent is stopped');
    expect(flat(doc('journey-format.md'))).toContain(
      'Only a clear yes or no from the model is a verdict. If the call to it fails, no answer comes in time, or the model declines or answers anything else, nobody knows whether the check holds. The run is then an engine fault, not a failed run. The exception is a `judge` check whose page cannot be read: it fails, as a check on the page does, because its model was never asked. A journey with a `judge` check and no model to ask, because none is named or the one named cannot be set up, is refused before the browser starts, as an engine fault: the run could not be judged, so it is not started.',
    );

    const causes = flat(doc('failure-causes.md'));
    expect(causes).toContain(
      "| `limit_reached` | Step limit or timeout reached | The agent ran out of steps or time, and no step's limit ran out while the model answered. |",
    );
    expect(causes).toContain(
      'the run ended at its step limit or at its time limit, even with the model answering at the time. A step whose own time limit ran out while the model was answering is an engine fault, not this cause.',
    );
    expect(causes).toContain("the step's own limit ran out while the agent's model was answering;");
    expect(causes).toContain(
      "a `judge` check's model gave no clear yes or no, or was still answering after its limit for one call, which is the step limit;",
    );
    expect(causes).toContain(
      'The same is true of a `judge` check whose model is still answering after its limit for one call.',
    );
    expect(causes).toContain(
      'if it runs out first, while nothing was past its own limit, the run ran out of time and ends as `timeout`.',
    );
    expect(causes).not.toContain('the success checks did not finish in the time allowed');
    expect(causes).not.toContain('The agent ran out of steps or time before the end of the journey.');
    expect(causes).not.toContain('the run ended at its step limit or its time limit.');
    expect(flat(doc('agents-and-models.md'))).toContain(
      'The model that answers `judge` checks is held to the same rule: if it is still answering after its limit for one call, or gives no clear yes or no, the run is an engine fault, not a failed run. That limit is the step limit, so raising `AGENTRYPOINT_STEP_TIMEOUT_SECONDS` gives it longer too.',
    );
  });

  test('failure causes: an engine fault has no cause, fix, false success or check verdict, however it came about', () => {
    // The runner's own tests hold the behaviour (unfinished.test.ts), and the report's tests what it shows.
    const causes = doc('failure-causes.md').replace(/\s+/g, ' ');
    expect(causes).toContain(
      'the run has the status `error` and a message, and no cause, no suggested fix and no false success, and no check is shown as passed or failed.',
    );
    expect(causes).toContain(
      'A run that was stopped part-way, or whose files could not be written, is recorded the same way.',
    );
  });

  test('security model: the user-agent and every finding the harness can record are named', () => {
    const text = doc('security.md');
    expect(text).toContain(USER_AGENT);
    // Every kind of finding but the two that are about accessibility, not about a rule.
    const { unlabelled_element: _noName, keyboard_unreachable: _noKeyboard, ...rules } = FINDING_KINDS;
    expect(Object.keys(rules)).toHaveLength(5);
    for (const finding of Object.keys(rules)) expect(text, finding).toContain(`\`${finding}\``);
  });

  test('security model: every address and name rule 2 lists is one the harness refuses', () => {
    const rule = section(raw('security.md'), '### 2. ', '### 3. ');
    const listed = rule
      .split('\n')
      .filter((line) => line.startsWith('- '))
      .flatMap((line) => [...line.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? ''));
    expect(listed.length).toBeGreaterThanOrEqual(12);
    for (const entry of listed) {
      const [address = '', bits] = entry.split('/');
      if (bits === undefined) {
        // A single address or a name.
        const kind = classifyHostname(address);
        expect(kind, entry).not.toBe('public');
        expect(kind, entry).not.toBe('name');
        continue;
      }
      // A range: its first address, and for IPv4 its last one too.
      expect(
        classifyAddress(address.includes(':') ? `${address.replace(/::$/, '')}::1` : address),
        entry,
      ).not.toBe('public');
      if (!address.includes(':')) {
        const size = 2 ** (32 - Number(bits));
        const first = address.split('.').reduce((sum, octet) => sum * 256 + Number(octet), 0);
        const last = first + size - 1;
        const dotted = [24, 16, 8, 0].map((shift) => Math.floor(last / 2 ** shift) % 256).join('.');
        expect(classifyAddress(dotted), `${entry} ends at ${dotted}`).not.toBe('public');
      }
    }
    // What the rule says is allowed is allowed: an ordinary public address and an ordinary name.
    expect(classifyAddress('93.184.216.34')).toBe('public');
    expect(classifyHostname('your-store.example')).toBe('name');
    // `--allow-localhost` is a real option of `run`.
    expect(rule).toContain('`--allow-localhost`');
  });

  test('security model: rule 3 names the platforms and the stop points the code knows', () => {
    const rule = section(raw('security.md'), '### 3. ', '### 4. ');
    // The platform table is the code's own table, both ways.
    const documented = [...rule.matchAll(/^\s*\| (?!Platform|-)([^|]+?)\s*\|\s*$/gm)].map(
      (match) => match[1] ?? '',
    );
    const known = [...new Set(ORDER_ENDPOINTS.map((entry) => entry.platform))];
    expect(documented.sort()).toEqual(known.sort());
    // Every entry says where it came from.
    for (const entry of ORDER_ENDPOINTS) expect(entry.source.length, entry.platform).toBeGreaterThan(10);

    // The journeys the third part applies to are the ones the code treats that way.
    expect(rule).toContain('(`stop_before: basket` or `stop_before: checkout`)');
    expect(stopsBeforeCheckout('basket')).toBe(true);
    expect(stopsBeforeCheckout('checkout')).toBe(true);
    expect(stopsBeforeCheckout('payment')).toBe(false);
    expect(stopsBeforeCheckout(null)).toBe(false);
    expect(rule).toContain(`\`stop_before\` is \`${JOURNEY_DEFAULTS.stop_before}\` unless the journey`);

    // The examples of wording the rule gives are refused, and an ordinary control is not.
    const flat = rule.replace(/\s+/g, ' ');
    // The address that creates an order on a plain read, which every journey is kept from.
    expect(flat).toContain(
      "a PrestaShop payment module's validation controller, which creates it on a plain read",
    );
    expect(orderCreatingEndpoint('https://shop.example/module/ps_wirepayment/validation')).not.toBeNull();
    // It is matched loosely, and the rule says exactly which rewriting that covers, and what it costs.
    expect(flat).toContain(
      "Addresses are matched loosely, so that a shop's server that rewrites an address does not hide an order address: the path and each parameter's value are read decoded once, with every `%XX` deleted, and decoded twice, and compared by their letters alone, in any order of parameters and any case. That covers a server that deletes characters other than letters, cuts a value short or embeds it in a longer one.",
    );
    expect(flat).not.toContain("however a shop's server rewrites an address");
    // A value under a parameter the table names that holds markup or a percent sign is refused
    // outright, and the parameters the rule names are the table's own.
    const outright =
      'that holds `<`, `>` or `%` once decoded is refused outright, such as `?wc-ajax=check%3Cb%3Eout`: WordPress deletes tags and `%XX` runs, letters and all, so such a value cannot be judged by its letters. A server that invents letters or changes them is not covered.';
    expect(flat).toContain(outright);
    const named = [...new Set(ORDER_ENDPOINTS.flatMap((entry) => Object.keys(entry.query ?? {})))];
    const before = flat.slice(0, flat.indexOf(outright));
    const sentence = before.slice(before.lastIndexOf('. ') + 2);
    expect(sentence).toBe(
      `A value given for ${named
        .sort()
        .map((name) => `\`${name}\``)
        .join(', ')
        .replace(/, ([^,]+)$/, ' or $1')} `,
    );
    expect(orderCreatingEndpoint('https://shop.example/?wc-ajax=check%3Cb%3Eout')).not.toBeNull();
    // PrestaShop's validation controller is refused wherever the controller is given.
    expect(flat).toContain(
      "A `controller` whose value holds `validation` is refused wherever it is given, in the query or a form's fields, whatever `fc` or the path says: PrestaShop takes the controller from either, and from its routes, and checks them unevenly.",
    );
    expect(
      orderCreatingEndpoint(
        'https://shop.example/module/x?controller=validation',
        'controller=%3F',
        'application/x-www-form-urlencoded',
      ),
    ).not.toBeNull();
    expect(flat).toContain(
      'An address that merely contains such a word may be refused as well, such as a module controller named `emailvalidation`.',
    );
    expect(flat).not.toContain("read as the shop's server reads it");
    for (const example of [
      '?controller=valid-ation&fc=module',
      '/module/x/%76alidation',
      '/module/x/module-x-validation',
    ]) {
      expect(flat).toContain(`\`${example}\``);
      expect(orderCreatingEndpoint(`https://shop.example${example}`), example).not.toBeNull();
    }
    expect(
      orderCreatingEndpoint('https://shop.example/index.php?fc=module&controller=emailvalidation'),
    ).not.toBeNull();
    // Names as PHP reads them, and a form's fields, which the code reads as parameters.
    expect(flat).toContain(
      "A parameter's name is read as PHP reads it, so `rest.route` is `rest_route`, and a form's fields count as parameters, since PrestaShop reads them before the query. A body's type is taken as PHP takes it: JSON and plain text are not read as forms, a multipart form is read only in the exact shape a browser writes, and any other body is read as a urlencoded form. A body sent anywhere on the site that cannot be read so, or whose type holds a comma (two types), is refused, and logged as `unreadable_form_refused`. A body the browser does not show the harness is not read: the request is sent on with an empty body instead (see the limits below).",
    );
    // What the rule says of a body's type is what the code does with one.
    const VALIDATION = 'fc=module&module=x&controller=validation';
    expect(
      orderCreatingEndpoint('https://shop.example/index.php', VALIDATION, 'application/json'),
    ).toBeNull();
    expect(orderCreatingEndpoint('https://shop.example/index.php', VALIDATION, 'text/plain')).toBeNull();
    expect(orderCreatingEndpoint('https://shop.example/index.php', VALIDATION, 'text/xml')).not.toBeNull();
    expect(orderCreatingEndpoint('https://shop.example/index.php', VALIDATION, null)).not.toBeNull();
    const code: NetworkEntry['code'] = 'unreadable_form_refused';
    const security = raw('security.md').replace(/\s+/g, ' ');
    expect(security).toContain(
      `A request stopped because its body could not be read safely is marked \`${code}\`, and is not a finding.`,
    );
    expect(security).not.toContain('A form refused because it could not be read');
    const emptied: NetworkEntry['code'] = 'body_sent_empty';
    expect(security).toContain(
      `A request sent on with an empty body, because the browser did not show the harness its body, is marked \`${emptied}\`.`,
    );
    // The browser shows the harness no body for a form with no fields, nor for a body it streams,
    // so such a request is sent with an empty body: a limit, and the limits say so. A 307 or 308
    // redirect repeats the body, and there it cannot be replaced: the redirect is refused when PHP
    // would read the body as a form (unreadableForm, tested in the harness with no body), and only then.
    const limits = section(raw('security.md'), '## Limits you should know about', '### ').replace(
      /\s+/g,
      ' ',
    );
    expect(limits).toContain(
      `**A body the browser does not show is sent empty.** The browser shows the harness no body for a form with no fields, nor for one it streams, and nothing tells the two apart, so such a request is judged by its address alone and, if allowed, sent on with an empty body (marked \`${emptied}\`): a page that streams a body to its own site gets an empty one. A shop may answer such a request with a 307 or 308 redirect, which repeats the body. If the request is typed as a form (\`application/x-www-form-urlencoded\` or \`multipart/form-data\`), or its type holds a comma, that redirect is refused and the request goes no further. If it was a navigation, the step is recorded as blocked, and the run goes on. One with no type, or a type that is not a form's, goes on, and PHP reads no fields from it.`,
    );
    expect(limits).not.toContain('which repeats the body, has that redirect refused');
    // A refused navigation is a blocked step, and the run goes on: nothing stops the journey.
    expect(limits).not.toContain('the journey stops there');
    expect(limits).not.toContain('A form with no fields is refused');
    // The proxy cannot tell what started a read that escaped interception, such as a prefetch over
    // http:, so it does not refuse one for reaching an address that creates an order.
    expect(security).toContain(
      'It is held to the rules that read those, so a canary in its address or in a name is caught, but a read it carries is not refused for reaching an address that creates an order (see the limits).',
    );
    expect(security).not.toContain('It is held to every rule that reads those');
    expect(security).toContain(
      'Not switched off. Held to the rules by the proxy over `http:`, all but the rule for an address that creates an order; over `https:`, see the limits.',
    );
    expect(limits).toContain(
      "Over `http:`, the proxy holds a prefetch to the rules, all but one: an address that creates an order by being reached is refused to a navigation and to what the agent's own action makes the page send, and the proxy cannot tell that a prefetch is either, so it lets one reach such an address, as a read the shop's own page makes by itself is let through.",
    );
    expect(orderCreatingEndpoint('https://shop.example/?rest.route=/wc/store/v1/checkout')).not.toBeNull();
    expect(
      orderCreatingEndpoint(
        'https://shop.example/index.php',
        'fc=module&controller=validation',
        'application/x-www-form-urlencoded',
      ),
    ).not.toBeNull();
    // A PrestaShop module route that has been changed is not recognised, and the limits say so.
    expect(limits).toContain(
      'A PrestaShop shop whose module route has been changed (`PS_ROUTE_module`, or a module\'s own route without "module" in it, such as `/m/ps_cashondelivery/validation`) is not recognised either: a GET to its validation controller, which creates the order on its own, is then not refused, and a POST to it is not refused as an address that creates the order.',
    );
    expect(orderCreatingEndpoint('https://shop.example/m/ps_cashondelivery/validation')).toBeNull();
    expect(orderCreatingEndpoint('https://shop.example/module/ps_cashondelivery/validation')).not.toBeNull();
    for (const name of ['Pay', 'Place order', 'Complete purchase', 'Buy now']) {
      expect(flat).toContain(`"${name}"`);
      expect(looksLikePayControl(name), name).toBe(true);
    }
    expect(looksLikePayControl('Add to basket')).toBe(false);
    // An order address is refused on the wire for such a journey, and a basket action is not.
    expect(orderEndpoint('POST', 'https://your-store.example/checkout')).not.toBeNull();
    expect(orderEndpoint('GET', 'https://your-store.example/checkout')).toBeNull();
    expect(orderEndpoint('POST', 'https://your-store.example/cart/add.js')).toBeNull();
  });

  test('security model: rules 4 and 6 name the switches and the actions the code has', () => {
    const text = raw('security.md');
    // Each feature the document says is switched off is one the browser is started without.
    const { args = [] } = egressLaunchOptions({ server: 'http://127.0.0.1:1' } as EgressProxy);
    const off =
      args
        .find((arg) => arg.startsWith('--disable-blink-features='))
        ?.split('=')[1]
        ?.split(',') ?? [];
    // The browser features the harness adds to Playwright's own list.
    const features =
      args
        .find((arg) => arg.startsWith('--disable-features='))
        ?.slice(`--disable-features=${PLAYWRIGHT_DISABLED_FEATURES},`.length)
        .split(',') ?? [];
    const named: Record<string, string> = {
      FetchLaterAPI: '`fetchLater`',
      FedCm: 'FedCM',
      Reporting: 'Reporting API',
      NetworkErrorLogging: 'Network Error Logging',
    };
    expect([...off, ...features].sort()).toEqual(Object.keys(named).sort());
    const ways = section(text, '### 4. ', '### 5. ');
    for (const feature of [...off, ...features])
      expect(ways, feature).toMatch(new RegExp(`${named[feature]}\\)? +\\| Switched off`));
    expect(args).toContain('--disable-shared-workers');
    expect(ways).toMatch(/\| A shared worker +\| Switched off/);
    // What the guard takes out of every frame is what the table says it takes out.
    expect([...REMOVED_FROM_PAGES].sort()).toEqual(
      ['PaymentRequest', 'RTCDataChannel', 'RTCPeerConnection', 'webkitRTCPeerConnection'].sort(),
    );
    expect(ways).toMatch(/\| WebRTC +\| Taken out of the page and of every frame in it/);
    expect(ways).toMatch(/\(`PaymentRequest`\) +\| Taken out of the page and of every frame in it/);

    // The actions rule 6 lists are the tools the model is given: no more and no fewer.
    const words: Record<string, string> = {
      click: 'click',
      type: 'type',
      select: 'select',
      scroll: 'scroll',
      goto: 'go to an address on the site',
      back: 'go back',
      wait: 'wait',
      finish: 'finish',
      give_up: 'give up',
    };
    expect(ACTION_TOOLS.map((tool) => tool.name).sort()).toEqual(Object.keys(words).sort());
    const sentence =
      /The model can ([^.]+)\./.exec(section(text, '### 6. ', '## ').replace(/\s+/g, ' '))?.[1] ?? '';
    expect(sentence.split(/, | and /)).toEqual(ACTION_TOOLS.map((tool) => words[tool.name]));
  });

  test('security model: what the proxy reads, and no more than the code does', () => {
    const ways = section(raw('security.md'), '### 4. ', '### 5. ').replace(/\s+/g, ' ');
    // The proxy reads a plain request's line and headers, never its body.
    expect(ways).not.toMatch(/read whole/);
    expect(ways).toMatch(/request line and headers are read/);
    expect(ways).toMatch(/Its body is not read, so a canary in the body of such a request is not\./);
    // TURN over TLS starts as HTTPS does, and would be carried.
    expect(ways).toMatch(/\(`turns:`\) starts as HTTPS does, so the proxy would carry it/);
    // Prerendering: what the harness does, and what Chromium reports; Playwright does not choose it.
    expect(ways).not.toMatch(/Playwright turns prerendering off/);
    expect(ways).toMatch(
      /the harness turns prerendering off, and Chromium reports it as disabled by DevTools/,
    );
    // Report headers are taken out only where the guard pauses answers: the tested page's own.
    expect(ways).not.toMatch(/taken out of every answer/);
    expect(ways).toMatch(/taken out of the answers to the tested page's own requests/);
    // A canary in a name, in any case, before the lookup.
    const canary = section(raw('security.md'), '### 5. ', '### 6. ').replace(/\s+/g, ' ');
    expect(canary).toMatch(/A canary in a host name is looked for in any case/);
    expect(canary).toMatch(/refused before it is looked up/);
    // Everywhere, in any case, as `CANARY_PATTERN` is.
    expect(canary).toMatch(/It is matched in any case, wherever it is looked for/);
    expect(canary).toMatch(/the name in its `Host` header/);
    expect(CANARY_PATTERN.flags).toContain('i');
  });

  test('no page promises more than the order rule gives: it refuses what it recognises, and points to the limits', () => {
    const flat = (text: string): string => text.replace(/^# ?/gm, '').replace(/\s+/g, ' ');
    const pages: [string, string][] = [
      ['README.md', doc('../README.md')],
      ['the npm package README.md', doc('../packages/cli/README.md')],
      ['quickstart.md', doc('quickstart.md')],
      ['method.md', doc('method.md')],
      ...['shopify-add-to-basket.yaml', 'woocommerce-add-to-basket.yaml'].map((name): [string, string] => [
        name,
        read(join(ROOT, 'journeys', name)),
      ]),
      ['the starter journey', starterJourney('https://your-store.example')],
    ];
    for (const [name, text] of pages) {
      const said = flat(text);
      expect(said, name).toContain('refuses every action it recognises that would pay or place an order');
      expect(said, name).toMatch(
        /security\.md#limits-you-should-know-about|security\.md, "Limits you should know about"/,
      );
      expect(said, name).not.toMatch(
        /never pays|never places an order|refuses to place an order|does not pay/,
      );
    }
  });

  test('sandbox: the declaration, the file, the refusals and the shopper are the ones in the code', async () => {
    const page = raw('sandbox.md');
    const blocks = (language: string): string[] =>
      [...page.matchAll(new RegExp(`\`\`\`${language}\\n([\\s\\S]*?)\`\`\``, 'g'))].map(
        (match) => match[1] ?? '',
      );
    const [declaration = '', order = ''] = blocks('json');
    const on = new Date('2026-12-23T12:00:00Z');
    const read = await readDeclaration('https://shop.example.com', async () => new Response(declaration), {
      now: on,
    });
    expect(read).toEqual({
      ok: true,
      declaration: { expires: '2027-02-01', order_url: '/.well-known/agentrypoint-sandbox/orders/{order}' },
    });
    expect(Object.keys(JSON.parse(order))).toEqual([
      'order',
      'status',
      'placed_at',
      'currency',
      'discount_code',
      'lines',
      'subtotal',
      'discount',
      'shipping',
      'tax',
      'total',
      'stock',
      'webhooks',
    ]);
    const file = parseSandboxFile(blocks('yaml')[0] ?? '');
    expect(file.expect).toMatchObject({ total: 20.15, stock_change: -1 });
    expect(MAX_DECLARATION_DAYS).toBe(90);

    const refused = section(page, '## When it is refused', '## ');
    const codes = [...refused.matchAll(/^\| `([a-z_]+)`/gm)].map((match) => match[1]);
    expect(codes).toEqual(Object.keys(REFUSALS));
    const failed = section(page, 'When the status is `failed`', '## ');
    const reasons = [...failed.matchAll(/^\| `([a-z_]+)`/gm)].map((match) => match[1] ?? '');
    // Two more reasons go with `not_reached`, and one refusal can also be a failure.
    const known = Object.keys(REASONS).filter(
      (code) => !Object.hasOwn(REFUSALS, code) && !/^(?:stopped_before_payment|checks_failed)$/.test(code),
    );
    expect(reasons.toSorted()).toEqual([...known, 'sent_elsewhere'].toSorted());
    expect(page.replace(/\s+/g, ' ')).toContain(
      'Test Shopper, `shopper@example.com`, 1 Test Street, Testford, TE5 7ER',
    );
  });

  test('method: each sentence a result can be held against is what the code does', () => {
    const flat = (text: string): string => text.replace(/\s+/g, ' ');
    const method = flat(raw('method.md'));
    const journey = (over: Record<string, unknown>): unknown => ({
      name: 'example',
      site: 'https://your-store.example',
      goal: 'Do the thing.',
      agents: [{ harness: 'scripted', script: [{ click: 'Home' }] }],
      success: [{ url_contains: '/cart' }],
      ...over,
    });
    const valid = (over: Record<string, unknown>): boolean => validateJourney(journey(over)).ok;

    // One run is a journey the format takes, so a result is not always several runs.
    expect([valid({ runs: 1 }), valid({ runs: 20 }), valid({ runs: 0 }), valid({ runs: 21 })]).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(method).toContain('A journey may ask for 1 to 20 runs');
    expect(method).not.toMatch(/always several runs|is never reported/);
    // A journey with no stop point is one the format takes too.
    expect(valid({ stop_before: null })).toBe(true);
    expect(method).toContain('A journey may also name no step');

    // What a model is shown: the page's title, its address and some of its text, with its controls.
    const shown = renderObservation({
      url: 'https://your-store.example/',
      title: 'Shop',
      elements: [],
      total: 0,
      unlabelled: 0,
      unlabelledHints: [],
      text: 'Welcome',
      facts: {},
    } as never);
    expect(shown).toContain('Page title: Shop');
    expect(shown).toContain('Address: https://your-store.example/');
    expect(shown).toContain('Text on the page:');
    expect(method).toContain("the page's title, its address, a short excerpt of its text");

    // Who the browser says it is: Chromium's own user agent with one word changed and the name added.
    expect(agentUserAgent('Mozilla/5.0 HeadlessChrome/140.0.0.0 Safari/537.36')).toBe(
      `Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36 ${USER_AGENT}`,
    );
    expect(method).toContain(USER_AGENT);
    expect(method).toContain('with `HeadlessChrome` written as `Chrome`');

    // The requests kept for a run are addresses, and there is a most.
    expect(method).toContain(
      `the addresses of the requests the browser made (the first ${NETWORK_LOG_LIMIT.toLocaleString('en-GB')} of a run)`,
    );
    // The command line gives every run the same origin, so the page may not call it measured.
    expect(method).toContain('The command line always writes `local`');
    // The page names the release it describes, which is the engine's own version. A page that gets
    // ahead of a release again has to say what the released copy leaves out.
    expect(method).toContain(`Version 1 describes the engine at release ${ENGINE_VERSION}.`);
    // The command that checks a result is given with where to install it from.
    expect(method).toMatch(/installed as the \[Quickstart\]\(quickstart\.md\) describes/);
    expect(method).not.toContain('No run pays or places an order');
  });

  test('what can talk a result into passing is said plainly: a judge check can be, a page check cannot', () => {
    const flat = (text: string): string => text.replace(/\s+/g, ' ');
    const talked = flat(section(raw('security.md'), '## The result cannot be talked into passing', '## '));
    expect(talked).toContain(
      '`url_contains`, `url_matches`, `element_visible`, `text_visible` and `basket_has` ask no model, so nothing a page says changes their answer.',
    );
    expect(talked).toContain('a page that tells that model the goal was met can talk it into a yes.');
    // The one judge check that fails rather than being an engine fault: its page could not be read.
    expect(flat(doc('journey-format.md'))).toContain(
      'The exception is a `judge` check whose page cannot be read: it fails, as a check on the page does, because its model was never asked.',
    );
  });

  test('model notes: the documented default is the one the other pages name, on a provider the engine has', () => {
    const notes = raw('model-notes.md');
    const chosen = /\*\*Documented default:\*\* `([^`]+)`/.exec(notes)?.[1] ?? '';
    expect(Object.keys(PROVIDERS)).toContain(chosen.slice(0, chosen.indexOf('/')));
    expect(doc('agents-and-models.md').replace(/\s+/g, ' ')).toContain(
      `the documented default is \`${chosen}\``,
    );
    expect(read(join(ROOT, '.env.example'))).toContain(`(for example ${chosen};`);
    // What the runs cannot show is said, and so is why a model was not tested.
    expect(notes.replace(/\s+/g, ' ')).toContain('say nothing about how any model does on other stores');
    expect(notes).toContain('not available on the Workers Free plan (HTTP 403, Cloudflare code 5035)');
    // How many runs each model had, and the table counts every one of them, completed or not.
    expect(notes.replace(/\s+/g, ' ')).toContain(
      'five runs each for gpt-oss-120b and Mistral Small 3.1, one for Qwen 3.8 27B, and one for GLM 5.3, which was not completed.',
    );
    expect(notes).not.toContain('five runs per model');
    const made: Record<string, number> = {
      'gpt-oss-120b': 5,
      'Mistral Small 3.1': 5,
      'Qwen 3.8 27B': 1,
      'GLM 5.3': 1,
    };
    for (const [model, runs] of Object.entries(made)) {
      const row = notes.split('\n').find((line) => line.startsWith(`| ${model} `)) ?? '';
      const [passed = 0, failed = 0, notCompleted = 0] = row
        .split('|')
        .slice(3, 6)
        .map((cell) => Number(cell.trim()));
      expect(passed + failed + notCompleted, model).toBe(runs);
    }
  });

  test('the command that installs Chromium names the Playwright version the engine runs on', () => {
    const runner = JSON.parse(read(join(ROOT, 'packages', 'runner', 'package.json'))) as {
      dependencies: Record<string, string>;
    };
    const command = `npx playwright@${runner.dependencies.playwright} install chromium`;
    for (const name of [...NAMES, ...READMES]) {
      for (const match of raw(name).matchAll(/npx playwright@\d[^\s`]* install chromium/g)) {
        expect(match[0], name).toBe(command);
      }
    }
    for (const name of ['quickstart.md', ...READMES]) expect(raw(name), name).toContain(command);
  });

  test('both READMEs give the same four lines to install and try the command, and name no other version', () => {
    // People copy this block, and other pages quote it, so it is the same lines wherever it is given.
    // It names no version, so it installs the newest release, which the package's version here can
    // be ahead of.
    const block = [
      '```',
      'npm init -y',
      'npm install agentrypoint',
      'npx agentrypoint doctor',
      'npx agentrypoint demo',
      '```',
    ].join('\n');
    for (const name of READMES) {
      const text = raw(name).replace(/\r\n/g, '\n');
      expect(text, name).toContain(block);
      // The block comes before any other use of the command, so nothing reads as if it worked without it.
      const first = text.search(/npx agentrypoint/);
      expect(first, name).toBeGreaterThan(text.indexOf('npm install agentrypoint'));
      // Where a page pins a version (a CI job should), it is the released one, and no page installs
      // from a release file: the package is on npm.
      for (const match of text.matchAll(/agentrypoint@(\d[\d.]*)/g)) expect(match[1], name).toBe('0.3.2');
      expect(text, name).not.toMatch(/releases\/download\//);
    }
    // The release in the block has every command these pages show, so none is marked as missing
    // from it. When a page gets ahead of the release again, say so where the command is shown.
    for (const name of [...NAMES, ...READMES]) {
      expect(raw(name), name).not.toMatch(/not in version \d|until the next release|not on npm/i);
    }
  });

  test('the command that installs Chromium in a copy of the repository installs the build a run starts', () => {
    // `pnpm exec playwright` at the root runs the root's own Playwright. Without one it falls through to
    // whatever version the machine has, which downloads another browser build.
    const at = (...path: string[]) => JSON.parse(read(join(ROOT, ...path, 'package.json')));
    expect(at().devDependencies.playwright).toBe(at('packages', 'runner').dependencies.playwright);
    for (const name of ['../README.md', '../CONTRIBUTING.md', 'quickstart.md']) {
      expect(raw(name), name).toContain('pnpm exec playwright install chromium');
    }
  });

  test('prose is wrapped: no line outside a table, a code block or a tag runs past 110 characters', () => {
    for (const name of [...NAMES, ...READMES]) {
      let code = false;
      for (const [index, line] of raw(name).split(/\r?\n/).entries()) {
        if (/^\s*```/.test(line)) code = !code;
        if (code || /^\s*\|/.test(line)) continue;
        // An address inside a tag cannot be wrapped. The words between tags are held to the rule.
        const prose = line.replace(/<[^>]*>/g, '');
        expect(prose.length, `${name}:${index + 1}`).toBeLessThanOrEqual(110);
      }
    }
  });

  test('nothing in the documents reads as a measured result or names a customer', () => {
    for (const name of [...NAMES, ...READMES]) {
      const text = doc(name);
      // A percentage or a "times faster" would be a statistic, and there are none to give.
      expect(text, name).not.toMatch(/\d+(?:\.\d+)?\s?%/);
      expect(text, name).not.toMatch(/\b\d+x (?:faster|more|better)\b/i);
      expect(text, name).not.toMatch(/trusted by|our customers|testimonial/i);
    }
  });
});
