import { USER_AGENT } from '@agentrypoint/spec';
import { describe, expect, test } from 'vitest';
import { agentUserAgent, type ClientHints, withoutHeadless } from './identity.ts';

const HEADLESS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.8154.6 Safari/537.36';
const HEADED =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.8154.6 Safari/537.36';

describe('agentUserAgent', () => {
  test("is Chromium's own user-agent with the AgentryPoint marker on the end", () => {
    expect(agentUserAgent(HEADED)).toBe(`${HEADED} AgentryPointBot/0.1 (+https://agentrypoint.com/bot)`);
    expect(agentUserAgent(HEADED).endsWith(` ${USER_AGENT}`)).toBe(true);
  });

  test('writes HeadlessChrome as Chrome: the marker announces us, not a test harness no agent uses', () => {
    const result = agentUserAgent(HEADLESS);
    expect(result).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.8154.6 Safari/537.36 AgentryPointBot/0.1 (+https://agentrypoint.com/bot)',
    );
    expect(result).not.toMatch(/headless/i);
  });

  test('changes nothing else about the browser: the same version and platform are announced', () => {
    expect(agentUserAgent(HEADLESS).replace('Chrome/', 'HeadlessChrome/')).toBe(`${HEADLESS} ${USER_AGENT}`);
  });
});

describe('withoutHeadless', () => {
  const own: ClientHints = {
    brands: [
      { brand: 'HeadlessChrome', version: '159' },
      { brand: 'Not/A)Brand', version: '8' },
      { brand: 'Chromium', version: '159' },
    ],
    fullVersionList: [
      { brand: 'HeadlessChrome', version: '159.0.8154.6' },
      { brand: 'Not/A)Brand', version: '8.0.0.0' },
      { brand: 'Chromium', version: '159.0.8154.6' },
    ],
    platform: 'Windows',
    platformVersion: '19.0.0',
    architecture: 'x86',
    model: '',
    mobile: false,
    bitness: '64',
    wow64: false,
  };

  test('drops the headless brand and keeps every other value the browser gave', () => {
    const hints = withoutHeadless(own);
    expect(hints.brands).toEqual([
      { brand: 'Not/A)Brand', version: '8' },
      { brand: 'Chromium', version: '159' },
    ]);
    expect(hints.fullVersionList).toEqual([
      { brand: 'Not/A)Brand', version: '8.0.0.0' },
      { brand: 'Chromium', version: '159.0.8154.6' },
    ]);
    expect({ ...hints, brands: own.brands, fullVersionList: own.fullVersionList }).toEqual(own);
    expect(JSON.stringify(hints)).not.toMatch(/headless/i);
  });

  test('leaves a browser that is not headless as it is', () => {
    const headed = withoutHeadless({
      ...own,
      brands: own.brands.slice(1),
      fullVersionList: own.fullVersionList.slice(1),
    });
    expect(headed.brands).toEqual(own.brands.slice(1));
  });
});
