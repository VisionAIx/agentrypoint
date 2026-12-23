/**
 * The file `agentrypoint sandbox` reads: a journey that stops at the payment page, and beside it what
 * the order should come to. It names no card and no person. Both are fixed in the engine, and a key
 * that is not known here is refused, so no file can bring its own.
 *
 * `expect` must be there, empty or not. It is what tells the two kinds of file apart: no file that was
 * written for `run` can place an order, and `run` does not know the field and refuses this file.
 */
import { type Journey, type JourneyIssue, JourneyValidationError, validateJourney } from '@agentrypoint/spec';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

const amount = z.number().min(0).max(1_000_000_000);

export const expectationsSchema = z.strictObject({
  /** The discount code the order should have been placed with. */
  discount_code: z.string().min(1).max(100).optional(),
  subtotal: amount.optional(),
  /** What the discount took off, as a positive amount. */
  discount: amount.optional(),
  shipping: amount.optional(),
  tax: amount.optional(),
  total: amount.optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, 'must be a three-letter code such as GBP')
    .optional(),
  /** What the order did to the stock of everything in it, together: -1 for one item sold. */
  stock_change: z.number().int().min(-10_000).max(10_000).optional(),
  /** The webhooks the store should have delivered for the order. */
  webhooks: z.array(z.string().min(1).max(100)).min(1).max(20).optional(),
});

export type Expectations = z.infer<typeof expectationsSchema>;

export interface SandboxFile {
  journey: Journey;
  expect: Expectations;
}

/** Marks that are not seen, and could part an address where nobody sees it. */
const UNSEEN = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
/** Another way to write the sign: in an address on the web, or to keep it from being read. */
const WRITTEN_AT = /%40|\s*[([{]\s*at\s*[)\]}]\s*/gi;
/** A plain address at example.com, the domain that is kept for examples, with nothing joined to it. */
const EXAMPLE =
  /(?<![^\s"'<>()[\]{},;:=/?&])[a-z0-9._%+-]+@example\.com(?![\p{L}\p{N}@_-]|[.\u3002\uff61][\p{L}\p{N}])/giu;
/** What is then left of an address: the sign with something on both sides, or a domain after it. */
const ADDRESS = /[^\s/]@\S|\S\s+@\s*[^\s@]+\.\p{L}{2}/u;

/**
 * True when a text names somebody: it has an email address, however it is written, that is not a plain
 * one at example.com. What is allowed is looked for, and all else that has the sign is refused.
 */
function namesSomebody(text: string): boolean {
  const plain = text.normalize('NFKC').replace(UNSEEN, '').replace(WRITTEN_AT, '@');
  return ADDRESS.test(plain.replace(EXAMPLE, ' '));
}

/** Every text in a value, with the path to it. */
function textsIn(value: unknown, path: string): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, one]) => textsIn(one, `${path}.${key}`));
}

const MISSING = 'is missing: a sandbox file has it, empty or not, and a journey file for run does not';
const MADE_UP = 'must use an address at example.com: a test order is from a made-up shopper';

/** Read a sandbox file. Throws {@link JourneyValidationError} listing every problem with its path. */
export function parseSandboxFile(yamlText: string): SandboxFile {
  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (error) {
    throw new JourneyValidationError([
      { path: '', message: `not valid YAML: ${error instanceof Error ? error.message : String(error)}` },
    ]);
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new JourneyValidationError([{ path: '', message: 'must be a YAML mapping of journey fields' }]);
  }
  const { expect, ...rest } = raw as Record<string, unknown>;
  const issues: JourneyIssue[] = [];
  if (!Object.hasOwn(raw, 'expect')) issues.push({ path: 'expect', message: MISSING });
  const journey = validateJourney(rest);
  if (!journey.ok) issues.push(...journey.issues);
  else {
    if (journey.journey.stop_before !== 'payment') {
      issues.push({ path: 'stop_before', message: 'must be payment: the agent stops at the payment page' });
    }
    if (journey.journey.mode !== 'standard') issues.push({ path: 'mode', message: 'must be standard' });
    const { goal, agents, success } = journey.journey;
    const texts = [
      ...textsIn(goal, 'goal'),
      ...agents.flatMap(({ script }, index) => textsIn(script ?? null, `agents.${index}.script`)),
      ...textsIn(success, 'success'),
    ];
    for (const { path, text } of texts) if (namesSomebody(text)) issues.push({ path, message: MADE_UP });
  }
  const expected = expectationsSchema.safeParse(expect ?? {});
  if (!expected.success) {
    for (const issue of expected.error.issues) {
      issues.push({ path: ['expect', ...issue.path].join('.'), message: issue.message });
    }
  }
  if (!journey.ok || !expected.success || issues.length > 0) throw new JourneyValidationError(issues);
  return { journey: journey.journey, expect: expected.data };
}
