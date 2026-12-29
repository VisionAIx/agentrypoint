/**
 * The GitHub Action at the top of the repository, `action.yml`, is held to the code here: the
 * version it installs, the options it gives the command, and the rules that keep a tested page's
 * words from doing anything in a build.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REQUEST_BUDGET } from '@agentrypoint/protocols';
import { ENGINE_VERSION } from '@agentrypoint/runner';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';
import type { CliIo } from './io.ts';
import { main } from './main.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const raw = readFileSync(join(ROOT, 'action.yml'), 'utf8');

interface Step {
  id?: string;
  name?: string;
  if?: string;
  uses?: string;
  with?: Record<string, string>;
  shell?: string;
  run?: string;
  env?: Record<string, string>;
  'working-directory'?: string;
}
interface Action {
  name: string;
  description: string;
  inputs: Record<string, { description: string; required?: boolean; default?: string }>;
  outputs: Record<string, { description: string; value: string }>;
  runs: { using: string; steps: Step[] };
}
const action = parse(raw) as Action;
const scripts = action.runs.steps.filter((step) => step.run !== undefined);
/** The line of a script that runs the command with the options gathered for it. */
const RUNS_THE_COMMAND = ['node "$BIN" "$', '{args[@]}"'].join('');

/** The options a command says it takes. */
async function optionsOf(command: string): Promise<string[]> {
  const lines: string[] = [];
  const io: CliIo = {
    cwd: ROOT,
    env: {},
    out: (line) => lines.push(line),
    err: (line) => lines.push(line),
    loadEnvFile: () => undefined,
  };
  await main([command, '--help'], io);
  return [...lines.join('\n').matchAll(/^ {2}(?:-\w, )?(--[a-z-]+)/gm)].map((match) => match[1] ?? '');
}

describe('the GitHub Action', () => {
  test('is a composite action that installs the version of the command this repository is at', () => {
    expect(action.runs.using).toBe('composite');
    expect(action.inputs.version?.default).toBe(ENGINE_VERSION);
    // Node itself is set up at the version the command needs.
    const node = action.runs.steps.find((step) => step.uses?.startsWith('actions/setup-node@'));
    expect(String(node?.with?.['node-version'])).toBe('24');
    // It leaves the caller's own npm cache alone: that action would otherwise save and restore it
    // for a repository whose package.json names npm.
    expect(String(node?.with?.['package-manager-cache'])).toBe('false');
  });

  test('has a description GitHub Marketplace takes: one line of fewer than 125 characters', () => {
    // Found by its release form, which refused a longer one for v0.3.4.
    expect(action.description.length).toBeLessThan(125);
    expect(action.description).not.toContain('\n');
  });

  test('names every action it uses by its commit, the same commit the workflows use', () => {
    const used = [...raw.matchAll(/^\s*(?:- )?uses: (\S+)(.*)$/gm)].map((match) => ({
      action: match[1] ?? '',
      rest: match[2] ?? '',
    }));
    expect(used.length).toBeGreaterThan(0);
    const inWorkflows = new Map<string, string>();
    const folder = join(ROOT, '.github/workflows');
    for (const file of readdirSync(folder)) {
      for (const match of readFileSync(join(folder, file), 'utf8').matchAll(
        /uses: ([\w./-]+)@([0-9a-f]{40})/g,
      )) {
        inWorkflows.set(match[1] ?? '', match[2] ?? '');
      }
    }
    for (const { action: name, rest } of used) {
      expect(name, name).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      expect(rest, name).toMatch(/^ # v\d+\.\d+\.\d+$/);
      const [repository = '', commit] = name.split('@');
      if (inWorkflows.has(repository)) expect(commit, repository).toBe(inWorkflows.get(repository));
    }
  });

  test('never writes an input into a script: each reaches a script as a variable of its own', () => {
    for (const step of scripts) {
      // An expression inside a script is put there before the shell reads it, as code.
      expect(step.run, step.name).not.toContain('${{');
      expect(step.shell, step.name).toBe('bash');
    }
    // Every input is used, and every use of one names an input there is.
    const named = new Set([...raw.matchAll(/inputs\.([a-z-]+)/g)].map((match) => match[1] ?? ''));
    expect([...named].sort()).toEqual(Object.keys(action.inputs).sort());
    // A variable a script reads from an input is one its own step sets.
    for (const step of scripts) {
      for (const match of (step.run ?? '').matchAll(/\$\{?(IN_[A-Z_]+)/g)) {
        expect(Object.keys(step.env ?? {}), `${step.name} reads ${match[1]}`).toContain(match[1]);
      }
    }
  });

  test('keeps the words of a tested page from being read as commands of the build system', () => {
    const running = scripts.filter((step) => (step.run ?? '').includes(RUNS_THE_COMMAND));
    expect(running.map((step) => step.id)).toEqual(['protocols', 'journey']);
    for (const step of running) {
      const script = step.run ?? '';
      // A token nobody can guess stops the commands, and the same token starts them again.
      expect(script, step.id).toMatch(/token="\$\(node -e '[^']*randomBytes\(24\)[^']*'\)"/);
      const stop = script.indexOf('echo "::stop-commands::$token"');
      const run = script.indexOf(RUNS_THE_COMMAND);
      const resume = script.indexOf('echo "::$token::"');
      expect(stop, step.id).toBeGreaterThan(-1);
      expect(run, step.id).toBeGreaterThan(stop);
      expect(resume, step.id).toBeGreaterThan(run);
      // Nothing between the two can end the script early and leave the commands stopped.
      expect(script.slice(stop, resume), step.id).toContain('|| code=$?');
    }
    // The same holds wherever the command is run for what it prints, whatever it is asked to do.
    const printing = scripts.filter((step) => /node "\$BIN" (?!--version)/.test(step.run ?? ''));
    expect(printing.map((step) => step.name)).toHaveLength(3);
    for (const step of printing) {
      const script = step.run ?? '';
      const stop = script.indexOf('echo "::stop-commands::$token"');
      const run = script.indexOf('node "$BIN" ');
      expect(stop, step.name).toBeGreaterThan(-1);
      expect(run, step.name).toBeGreaterThan(stop);
      expect(script.indexOf('echo "::$token::"'), step.name).toBeGreaterThan(run);
    }
    // What is installed is named after the options have ended, so it is never read as one.
    expect(raw).toContain('npm install --ignore-scripts --no-audit --no-fund -- "$');
    // What goes on the job's page is a file the command wrote for that, and nothing else.
    const shown = [...raw.matchAll(/cat "([^"]+)" >> "\$GITHUB_STEP_SUMMARY"/g)].map((match) => match[1]);
    expect(shown).toEqual(['$IN_OUT/protocols/protocols.md', '$IN_OUT/summary.md']);
    // Each is followed by an empty line, so that the next one starts as a heading of its own.
    expect(raw.match(/>> "\$GITHUB_STEP_SUMMARY"\n\s+echo "" >> "\$GITHUB_STEP_SUMMARY"/g)).toHaveLength(2);
  });

  test('gives a value to the command as it was written, on a Windows machine too', () => {
    // The bash that Windows machines have rewrites an argument that starts with a slash into a file
    // path, so a product given as /products/mug would reach the command as a folder on the disk.
    for (const id of ['protocols', 'journey']) {
      const step = action.runs.steps.find((one) => one.id === id);
      expect(String(step?.env?.MSYS_NO_PATHCONV), id).toBe('1');
      expect(step?.env?.MSYS2_ARG_CONV_EXCL, id).toBe('*');
    }
  });

  test('gives each command only options it has', async () => {
    for (const [id, command] of [
      ['protocols', 'protocols'],
      ['journey', 'run'],
    ] as const) {
      const script = action.runs.steps.find((step) => step.id === id)?.run ?? '';
      const given = [...script.matchAll(/(?<![\w-])(--[a-z][a-z-]*)/g)].map((match) => match[1] ?? '');
      expect(given.length, id).toBeGreaterThan(1);
      const real = await optionsOf(command);
      // `--` alone ends the options, so that a value is never read as one.
      for (const option of given) expect(real, `${id} gives ${command} ${option}`).toContain(option);
      expect(script, id).toMatch(/args\+=\(-- "\$IN_[A-Z_]+"\)/);
    }
  });

  test('says what came of it: the result of each check, and of both', () => {
    expect(Object.keys(action.outputs).sort()).toEqual([
      'journey-result',
      'protocols-result',
      'report',
      'result',
    ]);
    for (const [name, output] of Object.entries(action.outputs)) {
      expect(output.value, name).toMatch(/^\$\{\{ steps\.finish\.outputs\.[a-z-]+ \}\}$/);
      expect(output.description.length, name).toBeGreaterThan(20);
    }
    for (const [name, input] of Object.entries(action.inputs)) {
      expect(input.description.length, name).toBeGreaterThan(20);
      expect(input.required ?? false, name).toBe(false);
      expect(typeof input.default, name).toBe('string');
    }
    const finish = action.runs.steps.find((step) => step.id === 'finish');
    expect(finish?.if).toBe('always()');
    expect(finish?.run).toContain('exit 1');
  });
});

/** The repository as a workflow names it: owner and name. */
const REPOSITORY = 'VisionAIx/agentrypoint';
const PAGES = { 'docs/ci.md': 'docs/ci.md', 'README.md': 'README.md' } as const;
const page = (name: keyof typeof PAGES): string =>
  readFileSync(join(ROOT, PAGES[name]), 'utf8').replace(/\r\n/g, '\n');

interface Workflow {
  jobs: Record<string, { steps: Step[] }>;
}

/** The workflows a page shows: every YAML block in it that has jobs. */
function workflowsIn(text: string): Workflow[] {
  return [...text.matchAll(/```yaml\n([\s\S]*?)```/g)]
    .map((match) => parse(match[1] ?? '') as unknown)
    .filter((block): block is Workflow => typeof block === 'object' && block !== null && 'jobs' in block);
}

/** The rows of the table under a heading, as cells, without the two header lines. */
function tableUnder(text: string, heading: string): string[][] {
  const from = text.indexOf(`\n${heading}\n`);
  expect(from, heading).toBeGreaterThan(-1);
  const rest = text.slice(from + heading.length + 2);
  const until = rest.search(/\n#{2,} /);
  return (until === -1 ? rest : rest.slice(0, until))
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .slice(2)
    .map((line) =>
      line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
}

describe('the pages that show the GitHub Action', () => {
  test('name this repository', () => {
    const pack = JSON.parse(readFileSync(join(ROOT, 'packages/cli/package.json'), 'utf8')) as {
      repository: { url: string };
    };
    expect(pack.repository.url).toBe(`git+https://github.com/${REPOSITORY}.git`);
  });

  test('show workflows that use the action at this version, with inputs it has', () => {
    for (const name of Object.keys(PAGES) as (keyof typeof PAGES)[]) {
      const uses = workflowsIn(page(name)).flatMap((workflow) =>
        Object.values(workflow.jobs).flatMap((job) =>
          job.steps.filter((step) => step.uses?.startsWith(`${REPOSITORY}@`)),
        ),
      );
      expect(uses.length, name).toBeGreaterThan(0);
      for (const step of uses) {
        expect(step.uses, name).toBe(`${REPOSITORY}@v${ENGINE_VERSION}`);
        for (const input of Object.keys(step.with ?? {})) {
          expect(Object.keys(action.inputs), `${name} gives ${input}`).toContain(input);
        }
      }
      // No page names the action any other way, in a workflow or in a sentence.
      for (const match of page(name).matchAll(new RegExp(`${REPOSITORY}@(\\S+)`, 'g'))) {
        expect(match[1]?.replace(/[`.,)]+$/, ''), name).toBe(`v${ENGINE_VERSION}`);
      }
    }
  });

  test('list every input and every output, in the order of the action, with its default', () => {
    const guide = page('docs/ci.md');
    expect(tableUnder(guide, '### Inputs').map(([name, value]) => [name, value])).toEqual(
      Object.entries(action.inputs).map(([name, input]) => [
        `\`${name}\``,
        input.default === '' ? '' : `\`${input.default}\``,
      ]),
    );
    expect(tableUnder(guide, '### Outputs').map(([name]) => name)).toEqual(
      Object.keys(action.outputs).map((name) => `\`${name}\``),
    );
    for (const row of [...tableUnder(guide, '### Inputs'), ...tableUnder(guide, '### Outputs')]) {
      expect(row.at(-1)?.length, row[0]).toBeGreaterThan(20);
    }
  });

  test('give, for another build system, this version of the command and the Playwright it runs on', () => {
    const guide = page('docs/ci.md');
    const runner = JSON.parse(readFileSync(join(ROOT, 'packages/runner/package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    const versions = [...guide.matchAll(/npm install agentrypoint@(\d[\d.]*)/g)].map((match) => match[1]);
    expect(versions.length).toBeGreaterThan(1);
    for (const version of versions) expect(version).toBe(ENGINE_VERSION);
    const browsers = [...guide.matchAll(/npx playwright@(\d[\d.]*) install (?:--with-deps )?chromium/g)];
    expect(browsers.length).toBeGreaterThan(1);
    for (const match of browsers) expect(match[1]).toBe(runner.dependencies.playwright);
    // The commands it gives are given the options the action gives them.
    for (const option of ['--out', '--product', '--allow-localhost']) expect(guide, option).toContain(option);
  });

  test('say what the action writes and where', () => {
    const guide = page('docs/ci.md');
    for (const file of ['summary.md', 'junit.xml', 'report.html', 'protocols.md', 'protocols.json']) {
      expect(guide, file).toContain(`\`${file}\``);
    }
    expect(guide).toContain(`The protocol check sends at most ${REQUEST_BUDGET} requests to the store`);
    expect(guide).toContain(`\`${action.inputs.out?.default}\``);
    expect(guide).toContain(`\`${action.inputs['artifact-name']?.default}\``);
  });
});
