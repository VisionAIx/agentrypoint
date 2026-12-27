/**
 * What an AI coding agent is handed besides the command: the skill, the plugin that carries the
 * skill and the server, and the entry in the registry of servers. Each is held to the code here, so
 * that a tool, a cause, a command or a version cannot change without these saying so.
 */
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENGINE_VERSION } from '@agentrypoint/runner';
import { FAILURE_CAUSES, JOURNEY_DEFAULTS, parseJourney } from '@agentrypoint/spec';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';
import type { CliIo } from './io.ts';
import { createDesk } from './mcp/desk.ts';
import { HOSTED_ORIGIN, hostedTools, TOKEN_NAME } from './mcp/hosted.ts';
import { localTools } from './mcp/tools.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (...path: string[]): string => readFileSync(join(ROOT, ...path), 'utf8').replace(/\r\n/g, '\n');
const json = (...path: string[]): Record<string, unknown> => JSON.parse(read(...path));

const io: CliIo = {
  cwd: ROOT,
  env: {},
  out: () => undefined,
  err: () => undefined,
  loadEnvFile: () => undefined,
};
const LOCAL = localTools({
  io,
  deps: { browserStatus: async () => ({ ok: true, version: '1.2.3', detail: 'Chromium 1.2.3 starts.' }) },
  desk: createDesk(io),
  nodeVersion: process.version,
}).map((tool) => tool.name);
const HOSTED = hostedTools({ token: '', fetch }).map((tool) => tool.name);
/** The commands of the command line, as `agentrypoint --help` lists them. */
const COMMANDS = ['demo', 'init', 'validate', 'run', 'report', 'traffic', 'sandbox', 'doctor', 'mcp'];
const NAME = 'io.github.VisionAIx/agentrypoint';

describe('the skill', () => {
  const path = join(ROOT, 'skills', 'agentrypoint', 'SKILL.md');
  const text = read('skills', 'agentrypoint', 'SKILL.md');
  const [, front = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
  const meta = parse(front) as Record<string, unknown>;
  const flat = body.replace(/\s+/g, ' ');

  test('its first lines fit the Agent Skills format: a name that is its folder, and what it does and when to use it', () => {
    expect(Object.keys(meta).sort()).toEqual(['compatibility', 'description', 'license', 'metadata', 'name']);
    expect(meta.name).toBe(basename(dirname(path)));
    // The description is one folded block, each line indented. A formatter that takes these lines for
    // Markdown strips the indent, and then no program can read the skill: biome.json leaves the file
    // alone for that reason. The website also quotes the description by joining these lines.
    const block = /^description: >-\n((?: {2}\S.*\n)+)/m.exec(`${front}\n`)?.[1] ?? '';
    const joined = block
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .join(' ');
    expect(joined).toBe(meta.description);
    expect(String(meta.name)).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    const description = String(meta.description);
    expect(description.length).toBeGreaterThan(80);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(description).toContain('Use when');
    expect(String(meta.compatibility).length).toBeLessThanOrEqual(500);
    expect(meta.license).toBe('Apache-2.0');
    // Every value under metadata is text, as the format asks.
    for (const value of Object.values(meta.metadata as object)) expect(typeof value).toBe('string');
    expect((meta.metadata as Record<string, string>).version).toBe(ENGINE_VERSION);
    // Short enough to be read whole each time it is used.
    expect(text.split('\n').length).toBeLessThan(500);
    expect(body.split(/\s+/).length).toBeLessThan(3000);
  });

  test('it names every tool the server offers, and the commands it gives are ones the command line has', () => {
    for (const tool of [...LOCAL, ...HOSTED]) expect(body, tool).toContain(`\`${tool}\``);
    // The table that pairs each tool with its command lists the tools that need no account, and no other.
    const start = body.indexOf('\n## Two ways to drive it');
    const table = body.slice(start, body.indexOf('\n## ', start + 1));
    const paired = [...table.matchAll(/^\| [^|]+\| ([^|]+)\|/gm)].flatMap((row) =>
      [...(row[1] ?? '').matchAll(/`([a-z_]+)`/g)].map((match) => match[1] ?? ''),
    );
    expect(paired).toEqual(LOCAL);
    const given = [...body.matchAll(/npx -y agentrypoint(?:@[\w.]+)? ([a-z]+)/g)].map(
      (match) => match[1] ?? '',
    );
    expect(given.length).toBeGreaterThan(5);
    for (const command of given) expect(COMMANDS, command).toContain(command);
    // The one version it names anywhere is the engine's own.
    for (const match of body.matchAll(/agentrypoint@(\d[\d.]*)/g)) expect(match[1]).toBe(ENGINE_VERSION);
  });

  test('the command that installs Chromium names the Playwright version the engine runs on', () => {
    const runner = json('packages', 'runner', 'package.json') as { dependencies: Record<string, string> };
    expect(body).toContain(`npx playwright@${runner.dependencies.playwright} install chromium`);
    for (const match of body.matchAll(/npx playwright@\d[^\s`]* install chromium/g)) {
      expect(match[0]).toBe(`npx playwright@${runner.dependencies.playwright} install chromium`);
    }
  });

  test('every cause a failed run can be filed under is listed with its label and its usual fix, and no other', () => {
    const start = body.indexOf('\n### The cause of a failed run');
    const table = body.slice(start, body.indexOf('\n### ', start + 1));
    const rows = [...table.matchAll(/^\| `([a-z_]+)` +\| ([^|]+?) +\| ([^|]+?) +\|$/gm)];
    expect(rows.map((row) => row[1]).sort()).toEqual(Object.keys(FAILURE_CAUSES).sort());
    for (const [, cause = '', label, fix] of rows) {
      const known = FAILURE_CAUSES[cause as keyof typeof FAILURE_CAUSES];
      expect(label, cause).toBe(known.label);
      expect(fix, cause).toContain(known.typical_fix.replace(/;.*$/, ''));
    }
  });

  test('its journey files are ones the engine accepts, and the defaults it states are the code’s', () => {
    const files = [...body.matchAll(/```yaml\n([\s\S]*?)```/g)].map((match) => match[1] ?? '');
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const file of files) expect(() => parseJourney(file), file).not.toThrow();
    for (const check of [
      'url_contains',
      'url_matches',
      'basket_has',
      'element_visible',
      'text_visible',
      'judge',
    ]) {
      expect(body, check).toContain(`\`${check}\``);
    }
    expect(flat).toContain(`\`stop_before\` (\`${JOURNEY_DEFAULTS.stop_before}\` unless set)`);
    expect(flat).toContain(`\`runs\` (${JOURNEY_DEFAULTS.runs} unless set, from 1 to 20)`);
  });

  test('it promises no more than the engine does, and gives no figure as a result', () => {
    expect(flat).toContain('refuses every action it recognises that would pay or place an order');
    expect(flat).toMatch(/security\.md#limits-you-should-know-about/);
    expect(flat).not.toMatch(/never pays|never places an order|refuses to place an order|does not pay/);
    expect(flat).not.toMatch(/\d+(?:\.\d+)?\s?%/);
    expect(flat).not.toMatch(/trusted by|our customers|testimonial/i);
    // The hosted tools are named with the one setting that offers them and the one address it goes to.
    expect(flat).toContain(`\`${TOKEN_NAME}\``);
    expect(flat).toContain(HOSTED_ORIGIN);
  });
});

describe('the plugin and the registry entry', () => {
  const start = { command: 'npx', args: ['-y', `agentrypoint@${ENGINE_VERSION}`, 'mcp'] };

  test('the marketplace file offers one plugin, which is this repository', () => {
    const market = json('.claude-plugin', 'marketplace.json') as {
      name: string;
      owner: { name: string };
      plugins: { name: string; source: string; description: string }[];
    };
    expect(market.name).toBe('agentrypoint');
    expect(market.owner.name.length).toBeGreaterThan(0);
    expect(market.plugins).toHaveLength(1);
    expect(market.plugins[0]).toMatchObject({ name: 'agentrypoint', source: './' });
  });

  test('the plugin starts the server of the release it is part of, and carries no setting of its own', () => {
    const plugin = json('.claude-plugin', 'plugin.json') as {
      name: string;
      version: string;
      license: string;
      mcpServers: Record<string, { command: string; args: string[]; env?: unknown }>;
    };
    expect(plugin.name).toBe('agentrypoint');
    expect(plugin.version).toBe(ENGINE_VERSION);
    expect(plugin.license).toBe('Apache-2.0');
    // A key or a token is the person's to set. A file in a repository holds none, and names none
    // that a client would then demand before it starts the server.
    expect(plugin.mcpServers).toEqual({ agentrypoint: start });
  });

  test('the registry entry is this release of the npm package, started as the plugin starts it', () => {
    const entry = json('server.json') as {
      $schema: string;
      name: string;
      description: string;
      version: string;
      repository: { url: string; source: string };
      packages: {
        registryType: string;
        identifier: string;
        version: string;
        runtimeHint: string;
        transport: { type: string };
        packageArguments: { type: string; value: string }[];
        environmentVariables: { name: string; isRequired: boolean; isSecret: boolean }[];
      }[];
    };
    const pack = json('packages', 'cli', 'package.json') as {
      name: string;
      version: string;
      mcpName: string;
    };
    expect(entry.$schema).toBe(
      'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    );
    // The registry checks the name against the npm package's own, letter for letter.
    expect(entry.name).toBe(NAME);
    expect(pack.mcpName).toBe(NAME);
    expect(entry.description.length).toBeLessThanOrEqual(100);
    expect(entry.version).toBe(ENGINE_VERSION);
    expect(pack.version).toBe(ENGINE_VERSION);
    expect(entry.repository).toEqual({ url: 'https://github.com/VisionAIx/agentrypoint', source: 'github' });
    expect(entry.packages).toHaveLength(1);
    const [only] = entry.packages;
    expect(only).toMatchObject({
      registryType: 'npm',
      identifier: pack.name,
      version: ENGINE_VERSION,
      runtimeHint: start.command,
      transport: { type: 'stdio' },
      packageArguments: [{ type: 'positional', value: 'mcp' }],
    });
    // The one setting the server itself reads, said as what it is: a secret nobody has to give.
    expect(only?.environmentVariables).toEqual([
      expect.objectContaining({ name: TOKEN_NAME, isRequired: false, isSecret: true }),
    ]);
  });
});
