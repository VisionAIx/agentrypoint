import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { chromiumInstallCommand } from './browser.ts';

test('the install command names the Playwright version this package depends on', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies: Record<string, string>;
  };
  expect(chromiumInstallCommand()).toBe(
    `npx playwright@${manifest.dependencies.playwright} install chromium`,
  );
});
