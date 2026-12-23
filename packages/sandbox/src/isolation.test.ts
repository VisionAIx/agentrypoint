/**
 * The way to a payment is one: `agentrypoint sandbox`, through this package, through an entry of the
 * runner that is for this package alone. This reads the source of every package and fails when a second one appears.
 */
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const packages = join(import.meta.dirname, '..', '..');
const sources = globSync('**/src/**/*.ts', { cwd: packages, exclude: ['**/node_modules/**', '**/dist/**'] })
  .map((path) => path.replaceAll('\\', '/'))
  .filter((path) => !path.endsWith('.test.ts'))
  .map((path) => ({ path, text: readFileSync(join(packages, path), 'utf8') }));

const naming = (pattern: RegExp): string[] =>
  sources
    .filter(({ text }) => pattern.test(text))
    .map(({ path }) => path)
    .sort();

test('only the sandbox uses the entry of the runner that has the hook', () => {
  expect(sources.length).toBeGreaterThan(50);
  expect(naming(/@agentrypoint\/runner\/sandbox/)).toEqual(['sandbox/src/run.ts']);
  expect(naming(/runner\/src\//)).toEqual([]);
});

test('in the runner, only that entry gives a run something to do after the judging', () => {
  expect(naming(/from '\.\/after-judged\.ts'/)).toEqual(['runner/src/run.ts', 'runner/src/sandbox.ts']);
  expect(naming(/\brunOnceWithTuning\([^;]*\bafter\b/)).toEqual([
    'runner/src/run.ts',
    'runner/src/sandbox.ts',
  ]);
  expect(naming(/from '\.\/sandbox\.ts'/)).toEqual([]);
});

test('only one command uses the sandbox', () => {
  expect(naming(/from '@agentrypoint\/sandbox'/)).toEqual(['cli/src/commands/sandbox.ts']);
});

test('only the sandbox takes the harness off a page that is still open', () => {
  expect(naming(/\bhandOver\(/)).toEqual(['runner/src/after-judged.ts', 'runner/src/run.ts']);
});
