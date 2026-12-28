/**
 * What an AI coding agent is handed besides the command: the skill, the plugin that carries the
 * skill and the server, the folder a directory of plugins reads (the skill alone, with the command
 * and no word of the server), and the entry in the registry of servers. Each is held to the code here, so that a tool, a cause, a command or a version cannot
 * change without these saying so.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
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
/** The tools of the server whose names are not also commands of the command line. */
const TOOLS_ALONE = [...LOCAL, ...HOSTED].filter((tool) => !COMMANDS.includes(tool));

/** The skill as it is given out. */
const SKILL = ['skills', 'agentrypoint', 'SKILL.md'];
/** The folder a directory of plugins is pointed at. It takes words and pictures, and no program. */
const FOLDER = ['plugins', 'agentrypoint'];
/** A line that fetches a program and runs it, or installs one. `npx --no-install` does neither. */
const FETCHES =
  /\bnpx (?!--no-install )|\b(?:bunx|uvx|pipx)\b|\b(?:pnpm|yarn) dlx\b|\bnpm (?:install|i|ci|exec)\b|\b(?:curl|wget)\b|\bgit clone\b|\b(?:brew|pip) install\b/;

function skill(...at: string[]) {
  const text = read(...at);
  const [, front = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
  const meta = parse(front) as Record<string, unknown>;
  return { path: join(ROOT, ...at), text, front, body, meta, flat: body.replace(/\s+/g, ' ') };
}

/** The part of a page under one heading, up to the next heading that is as deep or less deep. */
function section(body: string, heading: string): string {
  const start = body.indexOf(`\n${heading}\n`);
  if (start < 0) return '';
  const rest = body.slice(start + 1);
  const next = rest.slice(heading.length).search(new RegExp(`\\n#{1,${heading.indexOf(' ')}} `));
  return next < 0 ? rest : rest.slice(0, heading.length + next);
}

describe.each([
  ['the skill', SKILL],
  ['the skill in the folder a directory of plugins reads', [...FOLDER, ...SKILL]],
])('%s', (_, at) => {
  const { path, text, front, body, meta, flat } = skill(...at);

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
    const { version } = meta.metadata as Record<string, string>;
    if (at === SKILL) expect(version).toBe(ENGINE_VERSION);
    else {
      // The folder stays as it was given to a directory to review, so its copy names the release it
      // was written at: this one, or an earlier one of the same minor version.
      const [major, minor, patch] = ENGINE_VERSION.split('.').map(Number);
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
      const [itsMajor, itsMinor, itsPatch] = String(version).split('.').map(Number);
      expect([itsMajor, itsMinor]).toEqual([major, minor]);
      expect(itsPatch).toBeLessThanOrEqual(patch as number);
    }
    // Short enough to be read whole each time it is used.
    expect(text.split('\n').length).toBeLessThan(500);
    expect(body.split(/\s+/).length).toBeLessThan(3000);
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
  });
});

describe('the skill as given out, which may use the server or let a shell fetch the command', () => {
  const { body, flat } = skill(...SKILL);

  test('it names every tool the server offers, and pairs each that needs no account with a command', () => {
    for (const tool of [...LOCAL, ...HOSTED]) expect(body, tool).toContain(`\`${tool}\``);
    // The table that pairs each tool with its command lists the tools that need no account, and no other.
    const table = section(body, '## Two ways to drive it');
    const paired = [...table.matchAll(/^\| [^|]+\| ([^|]+)\|/gm)].flatMap((row) =>
      [...(row[1] ?? '').matchAll(/`([a-z_]+)`/g)].map((match) => match[1] ?? ''),
    );
    expect(paired).toEqual(LOCAL);
  });

  test('the hosted tools are named with the one setting that offers them and the one address it goes to', () => {
    expect(flat).toContain(`\`${TOKEN_NAME}\``);
    expect(flat).toContain(HOSTED_ORIGIN);
  });

  test('the commands it gives are ones the command line has, at no version but the engine’s own', () => {
    const given = [...body.matchAll(/npx -y agentrypoint(?:@[\w.]+)? ([a-z]+)/g)].map(
      (match) => match[1] ?? '',
    );
    expect(given.length).toBeGreaterThan(5);
    for (const command of given) expect(COMMANDS, command).toContain(command);
    for (const match of body.matchAll(/agentrypoint@(\d[\d.]*)/g)) expect(match[1]).toBe(ENGINE_VERSION);
  });

  test('the command that installs Chromium names the Playwright version the engine runs on', () => {
    const runner = json('packages', 'runner', 'package.json') as { dependencies: Record<string, string> };
    expect(body).toContain(`npx playwright@${runner.dependencies.playwright} install chromium`);
    for (const match of body.matchAll(/npx playwright@\d[^\s`]* install chromium/g)) {
      expect(match[0]).toBe(`npx playwright@${runner.dependencies.playwright} install chromium`);
    }
  });
});

describe('the folder a directory of plugins reads', () => {
  const at = join(ROOT, ...FOLDER);
  const given = skill(...SKILL);
  const here = skill(...FOLDER, ...SKILL);
  const page = read(...FOLDER, 'README.md');

  test('holds a manifest, an icon, a licence, a page about itself and the skill, and nothing else', () => {
    const entries = readdirSync(at, { recursive: true, withFileTypes: true });
    // A directory reads files as they are: a link would be refused, and so would anything a program could be.
    expect(entries.filter((entry) => entry.isSymbolicLink())).toEqual([]);
    const files = entries
      .filter((entry) => entry.isFile())
      .map((entry) => relative(at, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
    expect(files.sort()).toEqual([
      '.claude-plugin/icon.png',
      '.claude-plugin/plugin.json',
      'LICENSE',
      'README.md',
      'skills/agentrypoint/SKILL.md',
    ]);
  });

  test('its manifest names the plugin and the engine it describes, and starts no program', () => {
    const plugin = json(...FOLDER, '.claude-plugin', 'plugin.json') as Record<string, unknown>;
    expect(Object.keys(plugin).sort()).toEqual([
      'author',
      'description',
      'displayName',
      'homepage',
      'keywords',
      'license',
      'name',
      'privacyPolicyUrl',
      'repository',
      'supportUrl',
      'termsOfServiceUrl',
      'version',
    ]);
    expect(plugin.name).toBe('agentrypoint');
    expect(plugin.displayName).toBe('AgentryPoint');
    // Where a person who installed it from a directory asks for help: the page this repository has for that.
    expect(plugin.supportUrl).toBe('https://github.com/VisionAIx/agentrypoint/blob/main/SUPPORT.md');
    expect(read('SUPPORT.md')).toContain('# Getting help');
    // The two pages a directory shows beside the plugin.
    expect(plugin.privacyPolicyUrl).toBe('https://agentrypoint.com/privacy/');
    expect(plugin.termsOfServiceUrl).toBe('https://agentrypoint.com/terms/');
    expect(plugin.license).toBe('Apache-2.0');
    // The first two numbers are the engine's, so a release of the engine cannot leave this behind.
    // The third is the folder's own: its words can be put right between two releases.
    expect(String(plugin.version)).toMatch(/^\d+\.\d+\.\d+$/);
    expect(String(plugin.version).split('.').slice(0, 2)).toEqual(ENGINE_VERSION.split('.').slice(0, 2));
    expect(String(plugin.description)).not.toMatch(/MCP server/);
  });

  test('its icon is a square PNG of a size a directory takes', () => {
    const icon = readFileSync(join(at, '.claude-plugin', 'icon.png'));
    expect([...icon.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(icon.subarray(12, 16).toString('latin1')).toBe('IHDR');
    const [width, height] = [icon.readUInt32BE(16), icon.readUInt32BE(20)];
    expect(width).toBe(height);
    expect(width).toBeGreaterThanOrEqual(512);
    expect(width).toBeLessThanOrEqual(2048);
    expect(icon.length).toBeLessThan(2 * 1024 * 1024);
  });

  test('its licence is the repository’s, letter for letter', () => {
    expect(read(...FOLDER, 'LICENSE')).toBe(read('LICENSE'));
  });

  test('its page says what the plugin is in enough words, and gives no line that fetches a program', () => {
    const words = page
      .replace(/```[\s\S]*?```/g, '')
      .split(/\s+/)
      .filter((word) => /\w/.test(word));
    expect(words.length).toBeGreaterThanOrEqual(40);
    expect(page).not.toMatch(FETCHES);
    expect(page.replace(/\s+/g, ' ')).toContain('It installs nothing');
    expect(page).toContain('https://github.com/VisionAIx/agentrypoint/blob/main/docs/quickstart.md#install');
  });

  test('its skill fetches nothing: every command runs the copy already installed, and it stops when there is none', () => {
    expect(here.text).not.toMatch(FETCHES);
    const commands = [...here.body.matchAll(/npx --no-install agentrypoint (--?[a-z]+|[a-z]+)/g)].map(
      (match) => match[1] ?? '',
    );
    expect(commands.length).toBeGreaterThan(5);
    for (const command of commands) expect([...COMMANDS, '--version'], command).toContain(command);
    expect(here.flat).toContain('installs nothing and fetches nothing');
    expect(here.flat).toContain('If the command is not there, stop.');
    expect(here.flat).toContain(
      'https://github.com/VisionAIx/agentrypoint/blob/main/docs/quickstart.md#install',
    );
    expect(String(here.meta.compatibility)).not.toMatch(FETCHES);
  });

  test('it names no server and no tool of one: a directory lists only what it could review', () => {
    for (const [name, text] of [
      ['README.md', page],
      ['SKILL.md', here.text],
    ] as const) {
      expect(text, name).not.toMatch(/\bMCP\b|Model Context Protocol|docs\/mcp\.md/i);
      // The one server either may speak of is the web server whose access log is counted.
      const rest = text.replace(/\s+/g, ' ').replaceAll("a web server's access log", '');
      expect(rest, name).not.toMatch(/server/i);
      for (const tool of TOOLS_ALONE) expect(text, `${name}: ${tool}`).not.toContain(tool);
      // It asks for no token: the hosted service is reached by the server's tools and by nothing here.
      expect(text, name).not.toContain(TOKEN_NAME);
    }
    expect(read(...FOLDER, '.claude-plugin', 'plugin.json')).not.toMatch(/mcp|server/i);
  });

  test('what it says of the hosted service holds: no command reaches it, only the tools of the server', () => {
    expect(page.replace(/\s+/g, ' ')).toContain('**Nothing is sent to AgentryPoint.**');
    expect(here.flat).toContain('send nothing to AgentryPoint');
    const sources = (folder: string): string[] =>
      readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        const path = join(folder, entry.name);
        if (entry.isDirectory()) return /^(?:node_modules|dist)$/.test(entry.name) ? [] : sources(path);
        return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : [];
      });
    const naming = (pattern: RegExp): string[] =>
      sources(join(ROOT, 'packages'))
        .filter((file) => pattern.test(readFileSync(file, 'utf8')))
        .map((file) => relative(ROOT, file).replaceAll('\\', '/'))
        .sort();
    // One file names the address of the hosted service, and one command brings that file in: `mcp`.
    expect(naming(/app\.agentrypoint\.com/)).toEqual(['packages/cli/src/mcp/hosted.ts']);
    expect(naming(/from '[^']*\/hosted\.ts'/)).toEqual(['packages/cli/src/commands/mcp.ts']);
    // The other files that name the website write its address into a report or a header. None calls it.
    const others = naming(/agentrypoint\.com/).filter((file) => file !== 'packages/cli/src/mcp/hosted.ts');
    expect(others.length).toBeGreaterThan(0);
    for (const file of others) expect(read(file), file).not.toMatch(/\bfetch\(/);
  });

  test('the rest of its skill is the skill as given out, word for word, but for what speaks of the server', () => {
    expect(here.meta.name).toBe(given.meta.name);
    expect(here.meta.description).toBe(given.meta.description);
    // All but the version, which the folder keeps from the release it was given to a directory at.
    const { version: _its, ...rest } = here.meta.metadata as Record<string, string>;
    const { version: _given, ...same } = given.meta.metadata as Record<string, string>;
    expect(rest).toEqual(same);
    // What comes before the first section: the heading and what the engine is.
    expect(here.body.slice(0, here.body.indexOf('\n## '))).toBe(
      given.body.slice(0, given.body.indexOf('\n## ')),
    );
    for (const heading of [
      '## Writing a journey that tests what was meant',
      '## Reading a result',
      '## Where to read more',
    ]) {
      expect(section(given.body, heading), heading).not.toBe('');
      expect(section(here.body, heading), heading).toBe(section(given.body, heading));
    }
    // A section in its parts, and the first words of each part that is not the given skill's.
    const changed = (heading: string, split: RegExp): string[] => {
      const ours = section(here.body, heading).split(split);
      const theirs = section(given.body, heading).split(split);
      expect(ours.length, heading).toBe(theirs.length);
      return ours.filter((part, index) => part !== theirs[index]).map((part) => part.slice(0, 26));
    };
    // The steps name a command where the given skill names a tool. The line that installs Chromium is
    // shown to the user, and not run.
    expect(changed('## The steps', /\n(?=\d+\. )/)).toEqual([
      '2. **Check the machine.** ',
      '3. **Show the demo, if the',
      '4. **Write the journey fil',
      '5. **Check the file.** `va',
    ]);
    // Two rules spoke of the tools.
    expect(changed('## Rules', /\n(?=- \*\*)/)).toEqual([
      '- **Do not place a test or',
      '- **Keep the journey file ',
    ]);
    // Waiting for a check: what the given skill says of commands, and its words on the evidence.
    const [ours, theirs] = [
      section(here.body, '## A check takes minutes'),
      section(given.body, '## A check takes minutes'),
    ];
    const withCommands = /\n- \*\*With commands\.\*\* ([\s\S]*?)\n\n/.exec(theirs)?.[1] ?? '';
    expect(withCommands).not.toBe('');
    expect(ours.replace(/\s+/g, ' ')).toContain(withCommands.replace(/\s+/g, ' '));
    const evidence = '\nA check writes its evidence';
    expect(theirs).toContain(evidence);
    expect(ours.slice(ours.indexOf(evidence))).toBe(theirs.slice(theirs.indexOf(evidence)));
    expect(ours).not.toContain('With the tools');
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
