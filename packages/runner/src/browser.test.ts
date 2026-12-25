import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { chromiumInstallCommand, screenSizes, VIDEO_SIZE, VIEWPORT } from './browser.ts';

test('the install command names the Playwright version this package depends on', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies: Record<string, string>;
  };
  expect(chromiumInstallCommand()).toBe(
    `npx playwright@${manifest.dependencies.playwright} install chromium`,
  );
});

test('a desktop run is shown and recorded as it always was', () => {
  expect(VIEWPORT).toEqual({ width: 1280, height: 800 });
  expect(screenSizes('desktop')).toEqual({ viewport: { width: 1280, height: 800 }, video: VIDEO_SIZE });
});

test('a phone run is shown in a phone-sized window and recorded at that size', () => {
  expect(screenSizes('phone')).toEqual({
    viewport: { width: 390, height: 844 },
    video: { width: 390, height: 844 },
  });
});

test('the sizes handed out are copies: changing one changes nothing for the next run', () => {
  screenSizes('phone').viewport.width = 1;
  screenSizes('desktop').video.width = 1;
  expect(screenSizes('phone').viewport.width).toBe(390);
  expect(VIDEO_SIZE.width).toBe(960);
});
