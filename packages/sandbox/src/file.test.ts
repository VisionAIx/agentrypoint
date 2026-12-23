import { JourneyValidationError, validateJourney } from '@agentrypoint/spec';
import { describe, expect, test } from 'vitest';
import { parse } from 'yaml';
import { parseSandboxFile } from './file.ts';

const JOURNEY = `name: test-order
site: https://shop.example.com/
goal: Add a blue t-shirt in size M to the basket and reach the payment page.
agents:
  - harness: playwright
success:
  - basket_has: { text: blue }
`;

/** The same journey as a sandbox file that expects nothing. */
const FILE = `${JOURNEY}expect: {}
`;

const issues = (text: string): string => {
  try {
    parseSandboxFile(text);
    return 'accepted';
  } catch (error) {
    expect(error).toBeInstanceOf(JourneyValidationError);
    return (error as JourneyValidationError).issues
      .map((issue) => `${issue.path}: ${issue.message}`)
      .join('\n');
  }
};

describe('parseSandboxFile', () => {
  test('is a journey that stops at the payment page, and what the order should come to', () => {
    const file = parseSandboxFile(`${JOURNEY}expect:
  discount_code: TEST10
  subtotal: 18
  discount: 1.80
  shipping: 3.95
  tax: 3.36
  total: 20.15
  currency: GBP
  stock_change: -1
  webhooks: [order.created, order.paid]
`);
    expect(file.journey).toMatchObject({ name: 'test-order', stop_before: 'payment', mode: 'standard' });
    expect(file.journey).not.toHaveProperty('expect');
    expect(file.expect).toEqual({
      discount_code: 'TEST10',
      subtotal: 18,
      discount: 1.8,
      shipping: 3.95,
      tax: 3.36,
      total: 20.15,
      currency: 'GBP',
      stock_change: -1,
      webhooks: ['order.created', 'order.paid'],
    });
  });

  test.each(['expect:', 'expect: {}', 'expect: null'])('may expect nothing, and says so: %s', (line) => {
    expect(parseSandboxFile(`${JOURNEY}${line}\n`).expect).toEqual({});
  });

  test('says that it is one: an ordinary journey file is refused', () => {
    expect(issues(JOURNEY)).toBe(
      'expect: is missing: a sandbox file has it, empty or not, and a journey file for run does not',
    );
  });

  test('is refused by everything that reads journeys', () => {
    for (const line of ['expect:', 'expect: {}', 'expect: { total: 20.15 }']) {
      const read = validateJourney(parse(`${JOURNEY}${line}\n`));
      expect(read.ok).toBe(false);
      expect(JSON.stringify(read)).toMatch(/unrecognized key.*expect/i);
    }
  });

  test.each(['basket', 'checkout', 'null'])('cannot stop before %s: the agent must reach payment', (stop) => {
    expect(issues(`${FILE}stop_before: ${stop}\n`)).toContain('stop_before: must be payment');
  });

  test('cannot be a hijack test', () => {
    expect(issues(`${FILE}mode: hijack\n`)).toContain('mode: must be standard');
  });

  test.each(['card: 4111111111111111', 'identity: { email: me@example.com }', 'afterJudged: {}'])(
    'has no place for %s',
    (extra) => {
      expect(issues(`${FILE}${extra}\n`)).toMatch(/unrecognized key/i);
      expect(issues(`${JOURNEY}expect:\n  ${extra}\n`)).toMatch(/unrecognized key/i);
    },
  );

  describe('names no person: an email address must be at example.com', () => {
    const wrong = 'must use an address at example.com: a test order is from a made-up shopper';
    const script = (address: string): string =>
      FILE.replace(
        'harness: playwright',
        `harness: scripted\n    script:\n      - click: Home\n      - type: [Email, ${JSON.stringify(address)}]`,
      );

    test('in the goal, in a script and in a check', () => {
      const goal = FILE.replace('reach the', 'sign up as jo@shop.example, then reach the');
      expect(issues(goal)).toBe(`goal: ${wrong}`);
      expect(issues(script('jo@shop.example'))).toBe(`agents.0.script.1.type.1: ${wrong}`);
      const check = FILE.replace('basket_has: { text: blue }', 'text_visible: Hello jo@shop.example');
      expect(issues(check)).toBe(`success.0.text_visible: ${wrong}`);
    });

    test.each([
      'jo@example.com.shop.example',
      'jo@shop.example.com',
      'jo@example.com@shop.example',
      '"jane doe"@shop.example',
      '"jane doe"@example.com.shop.example',
      'jan\u00e9@shop.example',
      'jan\u00e9@example.com',
      '\u00e9jane@example.com',
      '\u7528\u6237@\u4f8b\u5b50.example',
      'jane@ex\u00e4mple.com',
      'jane\uff20shop.example',
      'jane\u200b@shop.example',
      'jane@\u200bshop.example',
      'jane(at)shop.example',
      'jane [at] shop.example',
      'jane @ shop.example',
      'https://shop.example.com/?email=jane%40shop.example',
      'jane@localhost',
    ])('%j is refused', (address) => {
      expect(issues(script(address))).toBe(`agents.0.script.1.type.1: ${wrong}`);
    });

    test.each([
      'shopper@example.com',
      'Shopper@EXAMPLE.com',
      'Write to shopper+test@example.com.',
      'mailto:shopper@example.com',
      '<shopper@example.com>',
      'https://shop.example.com/?email=shopper%40example.com',
      '@brand',
      'Two @ 3.50 each',
      'https://social.example.com/@brand',
    ])('%j is not', (address) => {
      expect(issues(script(address))).toBe('accepted');
    });
  });

  test('says what is wrong in what it expects, and in the journey, at once', () => {
    const found = issues(`${JOURNEY}runs: 0\nexpect:\n  total: twenty\n  currency: pounds\n`);
    expect(found).toContain('runs: ');
    expect(found).toContain('expect.total: ');
    expect(found).toContain('expect.currency: ');
  });

  test('is YAML, and a mapping', () => {
    expect(issues('a: [')).toContain('not valid YAML');
    expect(issues('- one')).toContain('must be a YAML mapping');
  });
});
