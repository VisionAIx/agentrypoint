/**
 * The documents are checked against the code they describe, so that a cause, a provider, a fault or
 * an option cannot be added or renamed without the documents saying so.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXPECTED_CAUSE, FAULT_IDS, FAULTS } from '@agentrypoint/demo-store';
import { ACTION_TOOLS, AGENT_PROFILES, PLANNED_HARNESSES } from '@agentrypoint/harness';
import { PROVIDERS } from '@agentrypoint/models';
import { FAILURE_CAUSES, HARNESS_IDS, JOURNEY_DEFAULTS, parseJourney, USER_AGENT } from '@agentrypoint/spec';
import { describe, expect, test } from 'vitest';
import type { CliIo } from './io.ts';
import { main } from './main.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DOCS = join(ROOT, 'docs');
const read = (path: string): string => readFileSync(path, 'utf8');
/** A document as written. Used where the layout matters, as it does in a YAML example. */
const raw = (name: string): string => read(join(DOCS, name));
/** A document with runs of spaces closed up, so a table reads the same however its columns are padded. */
const doc = (name: string): string => raw(name).replace(/[ \t]+/g, ' ');

const NAMES = [
  'quickstart.md',
  'journey-format.md',
  'agents-and-models.md',
  'failure-causes.md',
  'security.md',
  'cli.md',
];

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
    const pages = [...NAMES.map((name) => join(DOCS, name)), join(ROOT, 'README.md')];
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

    // Every other example is a fragment of one. Each is checked by putting it into a whole file.
    const base = 'name: example\nsite: https://your-store.example\ngoal: Do the thing.\n';
    const agents = 'agents:\n  - harness: scripted\n    script:\n      - click: Home\n';
    const success = 'success:\n  - url_contains: /cart\n';
    const fragments = [...text.matchAll(/```yaml\n([\s\S]*?)```/g)].slice(1).map((match) => match[1] ?? '');
    expect(fragments.length).toBeGreaterThanOrEqual(4);
    for (const fragment of fragments) {
      const whole =
        base +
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

  test('command reference: every command, every option and every demo fault is listed', async () => {
    const text = doc('cli.md');
    for (const command of ['init', 'validate', 'run', 'report', 'doctor']) {
      expect(text).toContain(`## ${command}`);
      const options = [...(await help([command, '--help'])).matchAll(/^ {2}(--[a-z-]+)/gm)].map(
        (match) => match[1] ?? '',
      );
      for (const option of options) expect(text, `${command} ${option}`).toContain(`\`${option}`);
    }
    for (const fault of FAULT_IDS) {
      expect(text, fault).toContain(`| \`${fault}\` | ${FAULTS[fault].breaks.split('.')[0]}`);
    }
    for (const name of ['AGENTRYPOINT_MODEL', 'AGENTRYPOINT_STEP_TIMEOUT_SECONDS']) {
      expect(text).toContain(`\`${name}\``);
    }
  });

  test('security model: the user-agent and every finding the harness can record are named', () => {
    const text = doc('security.md');
    expect(text).toContain(USER_AGENT);
    for (const finding of [
      'offsite_navigation_blocked',
      'private_address_blocked',
      'payment_blocked',
      'canary_leak',
      'instruction_followed',
    ]) {
      expect(text, finding).toContain(`\`${finding}\``);
    }
  });

  test('nothing in the documents reads as a measured result or names a customer', () => {
    for (const name of [...NAMES, '../README.md']) {
      const text = doc(name);
      // A percentage or a "times faster" would be a statistic, and there are none to give.
      expect(text, name).not.toMatch(/\d+(?:\.\d+)?\s?%/);
      expect(text, name).not.toMatch(/\b\d+x (?:faster|more|better)\b/i);
      expect(text, name).not.toMatch(/trusted by|our customers|testimonial/i);
    }
  });
});
