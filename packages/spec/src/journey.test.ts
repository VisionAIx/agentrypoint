import { describe, expect, test } from 'vitest';
import {
  DEFAULT_SCREEN,
  JourneyValidationError,
  journeyJsonSchema,
  parseJourney,
  SCREENS,
  validateJourney,
} from './journey.ts';

/** A whole journey file, as somebody might write it. */
const WHOLE_JOURNEY = `
name: buy-a-blue-tshirt
site: https://example-store.com
goal: Add a blue t-shirt in size M to the basket and reach the payment page.
stop_before: payment
runs: 5
agents:
  - harness: playwright
    model: any-openai-compatible
success:
  - url_contains: /checkout
  - basket_has: { text: "blue", size: "M" }
limits:
  max_steps: 40
  timeout_seconds: 300
`;

const MINIMAL = {
  name: 'find-a-product',
  site: 'https://shop.example',
  goal: 'Find any product and add it to the basket.',
  agents: [{ harness: 'playwright' }],
  success: [{ url_contains: '/cart' }],
};

function issuePaths(input: unknown): string[] {
  const result = validateJourney(input);
  if (result.ok) throw new Error('expected the journey to be rejected');
  return result.issues.map((issue) => issue.path);
}

describe('parseJourney', () => {
  test('parses a whole journey', () => {
    const journey = parseJourney(WHOLE_JOURNEY);
    expect(journey.name).toBe('buy-a-blue-tshirt');
    expect(journey.runs).toBe(5);
    expect(journey.stop_before).toBe('payment');
    expect(journey.agents).toEqual([{ harness: 'playwright', model: 'any-openai-compatible' }]);
    expect(journey.success).toEqual([
      { url_contains: '/checkout' },
      { basket_has: { text: 'blue', size: 'M' } },
    ]);
    expect(journey.limits).toEqual({ max_steps: 40, timeout_seconds: 300 });
    // defaults the example does not state
    expect(journey.allow_domains).toEqual([]);
    expect(journey.mode).toBe('standard');
  });

  test('throws one error listing every problem with its path', () => {
    const bad = WHOLE_JOURNEY.replace('runs: 5', 'runs: 0').replace(
      'harness: playwright',
      'harness: telepathy',
    );
    let caught: unknown;
    try {
      parseJourney(bad);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(JourneyValidationError);
    const paths = (caught as JourneyValidationError).issues.map((i) => i.path);
    expect(paths).toContain('runs');
    expect(paths).toContain('agents.0.harness');
    expect((caught as Error).message).toContain('agents.0.harness');
  });

  test('rejects text that is not YAML, and YAML that is not a mapping', () => {
    expect(() => parseJourney('name: [unclosed')).toThrow(JourneyValidationError);
    expect(() => parseJourney('- just\n- a list')).toThrow(/mapping/);
    expect(() => parseJourney('')).toThrow(JourneyValidationError);
  });
});

describe('validateJourney', () => {
  test('applies the defaults to a minimal journey', () => {
    const result = validateJourney(MINIMAL);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.journey.runs).toBe(5);
    expect(result.journey.stop_before).toBe('payment');
    expect(result.journey.limits).toEqual({ max_steps: 40, timeout_seconds: 300 });
    expect(result.journey.allow_domains).toEqual([]);
    expect(result.journey.mode).toBe('standard');
  });

  test('fills in a missing limit without discarding the one that was given', () => {
    const result = validateJourney({ ...MINIMAL, limits: { max_steps: 12 } });
    expect(result.ok && result.journey.limits).toEqual({ max_steps: 12, timeout_seconds: 300 });
  });

  test('accepts stop_before: null, meaning the run may go all the way', () => {
    const result = validateJourney({ ...MINIMAL, stop_before: null });
    expect(result.ok && result.journey.stop_before).toBeNull();
  });

  test.each([
    ['runs: 0', { runs: 0 }, 'runs'],
    ['runs: 21', { runs: 21 }, 'runs'],
    ['runs: 2.5', { runs: 2.5 }, 'runs'],
    ['a site that is not an address', { site: 'my shop' }, 'site'],
    ['a plain http site', { site: 'http://shop.example' }, 'site'],
    ['an ftp site', { site: 'ftp://shop.example' }, 'site'],
    ['an empty success list', { success: [] }, 'success'],
    ['an empty agents list', { agents: [] }, 'agents'],
    ['an unknown harness', { agents: [{ harness: 'telepathy' }] }, 'agents.0.harness'],
    ['an upper-case name', { name: 'Buy Shirt' }, 'name'],
    ['an empty goal', { goal: '' }, 'goal'],
    ['a step limit of 0', { limits: { max_steps: 0 } }, 'limits.max_steps'],
    ['a timeout under ten seconds', { limits: { timeout_seconds: 5 } }, 'limits.timeout_seconds'],
    [
      'an allow_domains entry with a scheme',
      { allow_domains: ['https://cdn.example.com'] },
      'allow_domains.0',
    ],
    ['an unknown mode', { mode: 'chaos' }, 'mode'],
  ])('rejects %s', (_label, override, expectedPath) => {
    expect(issuePaths({ ...MINIMAL, ...override })).toContain(expectedPath);
  });

  test('rejects an unknown top-level field instead of ignoring a typo', () => {
    const result = validateJourney({ ...MINIMAL, stop_befor: 'payment' });
    expect(result.ok).toBe(false);
  });

  test('rejects a success check it does not know, an empty basket_has, and a broken pattern', () => {
    expect(validateJourney({ ...MINIMAL, success: [{ vibes: 'good' }] }).ok).toBe(false);
    expect(validateJourney({ ...MINIMAL, success: [{ basket_has: {} }] }).ok).toBe(false);
    expect(validateJourney({ ...MINIMAL, success: [{ url_matches: '([' }] }).ok).toBe(false);
  });

  test('allows http for a store on this machine, which the self-test needs', () => {
    expect(validateJourney({ ...MINIMAL, site: 'http://localhost:4010/f/none/' }).ok).toBe(true);
    expect(validateJourney({ ...MINIMAL, site: 'http://127.0.0.1:4010' }).ok).toBe(true);
  });

  test('accepts every kind of success check and a scripted agent', () => {
    const result = validateJourney({
      ...MINIMAL,
      agents: [
        {
          harness: 'scripted',
          script: [
            { goto: '/products/tee' },
            { select: ['Size', 'M'] },
            { click: 'Add to basket' },
            { type: ['Search', 'blue'], submit: true },
            { finish: { success: true, message: 'Reached the basket' } },
          ],
        },
      ],
      success: [
        { url_contains: '/cart' },
        { url_matches: '^https://.*/cart$' },
        { basket_has: { text: 'blue', size: 'M', quantity: 1 } },
        { element_visible: { role: 'button', name: 'Checkout' } },
        { text_visible: 'Your basket' },
        { judge: 'The basket shows one blue t-shirt.' },
      ],
    });
    expect(result.ok).toBe(true);
  });
});

test('exports a JSON Schema that names the required fields', () => {
  const schema = journeyJsonSchema as { type?: string; required?: string[] };
  expect(schema.type).toBe('object');
  expect(schema.required).toEqual(expect.arrayContaining(['name', 'site', 'goal', 'agents', 'success']));
  expect(schema.required).not.toContain('runs');
});

describe('screen', () => {
  test('a journey that names no screen has none: it reads exactly as it did before the field', () => {
    const result = validateJourney(MINIMAL);
    if (!result.ok) throw new Error('expected the journey to be accepted');
    expect('screen' in result.journey).toBe(false);
    expect(DEFAULT_SCREEN).toBe('desktop');
  });

  test('takes desktop or phone, and nothing else', () => {
    for (const screen of ['desktop', 'phone'] as const) {
      const result = validateJourney({ ...MINIMAL, screen });
      if (!result.ok) throw new Error(`expected screen: ${screen} to be accepted`);
      expect(result.journey.screen).toBe(screen);
    }
    for (const screen of ['tablet', 'Phone', '', 390, null, { width: 390 }]) {
      expect(issuePaths({ ...MINIMAL, screen })).toEqual(['screen']);
    }
  });

  test('is read from a journey file', () => {
    expect(parseJourney(`${WHOLE_JOURNEY}screen: phone\n`).screen).toBe('phone');
  });

  test('the two windows are the sizes the documentation gives', () => {
    expect(SCREENS).toEqual({
      desktop: { width: 1280, height: 800 },
      phone: { width: 390, height: 844 },
    });
  });

  test('is in the published schema', () => {
    const schema = journeyJsonSchema as {
      properties: Record<string, { enum?: string[] }>;
      required: string[];
    };
    expect(schema.properties.screen?.enum).toEqual(['desktop', 'phone']);
    expect(schema.required).not.toContain('screen');
  });
});
