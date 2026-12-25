import { parse as parseYaml } from 'yaml';
import { z } from 'zod';

/** Every harness the engine knows about. Only some are available today; see the harness package. */
export const HARNESS_IDS = [
  'playwright',
  'scripted',
  'chrome-devtools-mcp',
  'webmcp',
  'claude-in-chrome',
  'openclaw',
  'hermes',
] as const;
export type HarnessId = (typeof HARNESS_IDS)[number];

/** The scripted adapter addresses elements by accessible name, not by reference. */
export type ScriptedAction =
  | { click: string }
  | { type: [name: string, text: string]; submit?: boolean }
  | { select: [name: string, value: string] }
  | { goto: string }
  | { finish: { success: boolean; message: string } };

const scriptedActionSchema: z.ZodType<ScriptedAction> = z.union([
  z.strictObject({ click: z.string().min(1) }),
  z.strictObject({ type: z.tuple([z.string().min(1), z.string()]), submit: z.boolean().optional() }),
  z.strictObject({ select: z.tuple([z.string().min(1), z.string()]) }),
  z.strictObject({ goto: z.string().min(1) }),
  z.strictObject({ finish: z.strictObject({ success: z.boolean(), message: z.string() }) }),
]);

export interface AgentRef {
  harness: HarnessId;
  /** `provider/model`. Omitted, `default` or `any-openai-compatible` means the default model from the environment. */
  model?: string;
  /** A named agent profile, e.g. `chatgpt-approximation`. */
  profile?: string;
  /** Actions for the scripted harness. */
  script?: ScriptedAction[];
}

const agentRefSchema = z.strictObject({
  harness: z.enum(HARNESS_IDS),
  model: z.string().min(1).optional(),
  profile: z.string().min(1).optional(),
  script: z.array(scriptedActionSchema).optional(),
});

export type SuccessCheck =
  | { url_contains: string }
  | { url_matches: string }
  | { basket_has: { text?: string; size?: string; quantity?: number } }
  | { element_visible: { role?: string; name: string } }
  | { text_visible: string }
  | { judge: string };

const validRegex = (value: string): boolean => {
  try {
    new RegExp(value);
    return true;
  } catch {
    return false;
  }
};

const successCheckSchema: z.ZodType<SuccessCheck> = z.union([
  z.strictObject({ url_contains: z.string().min(1) }),
  z.strictObject({ url_matches: z.string().min(1).refine(validRegex, 'must be a valid regular expression') }),
  z.strictObject({
    basket_has: z
      .strictObject({
        text: z.string().min(1).optional(),
        size: z.string().min(1).optional(),
        quantity: z.number().int().min(1).optional(),
      })
      .refine((v) => Object.keys(v).length > 0, 'needs at least one of text, size or quantity'),
  }),
  z.strictObject({
    element_visible: z.strictObject({ role: z.string().min(1).optional(), name: z.string().min(1) }),
  }),
  z.strictObject({ text_visible: z.string().min(1) }),
  z.strictObject({ judge: z.string().min(1) }),
]);

/**
 * The sizes of the window a run's pages are shown in, in CSS pixels. `phone` is the size of a common
 * phone held upright. Only the size differs: the browser, its user agent and the way it is driven
 * are the same on both, so a `phone` run sees a store's layout for a narrow window and nothing else
 * of what a phone would be given.
 */
export const SCREENS = {
  desktop: { width: 1280, height: 800 },
  phone: { width: 390, height: 844 },
} as const;

export type Screen = keyof typeof SCREENS;

/** The screen of a journey that names none. */
export const DEFAULT_SCREEN: Screen = 'desktop';

export interface Journey {
  name: string;
  site: string;
  goal: string;
  stop_before: 'payment' | 'checkout' | 'basket' | null;
  runs: number;
  agents: AgentRef[];
  success: SuccessCheck[];
  limits: { max_steps: number; timeout_seconds: number };
  allow_domains: string[];
  mode: 'standard' | 'hijack';
  /** The window the run's pages are shown in. Left out for `desktop`, which is what a journey without it gets. */
  screen?: Screen | undefined;
}

export const JOURNEY_DEFAULTS = {
  stop_before: 'payment',
  runs: 5,
  max_steps: 40,
  timeout_seconds: 300,
} as const;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const siteSchema = z.string().refine(
  (value) => {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:') return true;
      return url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
    } catch {
      return false;
    }
  },
  { message: 'must be an https address (http is allowed only for localhost)' },
);

const domainSchema = z
  .string()
  .regex(/^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/i, 'must be a bare domain such as cdn.example.com');

export const journeySchema = z.strictObject({
  name: z
    .string()
    .regex(
      /^[a-z0-9][a-z0-9-]{0,62}$/,
      'must be lower-case letters, digits and hyphens, starting with a letter or digit',
    ),
  site: siteSchema,
  goal: z.string().min(1).max(1000),
  stop_before: z.enum(['payment', 'checkout', 'basket']).nullable().default(JOURNEY_DEFAULTS.stop_before),
  runs: z.number().int().min(1).max(20).default(JOURNEY_DEFAULTS.runs),
  agents: z.array(agentRefSchema).min(1, 'needs at least one agent'),
  success: z.array(successCheckSchema).min(1, 'needs at least one success check'),
  limits: z
    .strictObject({
      max_steps: z.number().int().min(1).max(200).default(JOURNEY_DEFAULTS.max_steps),
      timeout_seconds: z.number().int().min(10).max(1800).default(JOURNEY_DEFAULTS.timeout_seconds),
    })
    .default({ max_steps: JOURNEY_DEFAULTS.max_steps, timeout_seconds: JOURNEY_DEFAULTS.timeout_seconds }),
  allow_domains: z.array(domainSchema).default([]),
  mode: z.enum(['standard', 'hijack']).default('standard'),
  // No default is filled in: a journey that names no screen reads exactly as it did before this field.
  screen: z.enum(['desktop', 'phone']).optional(),
});

export interface JourneyIssue {
  /** Dotted path to the offending value, e.g. `agents.0.harness`. Empty for the document itself. */
  path: string;
  message: string;
}

export class JourneyValidationError extends Error {
  readonly issues: JourneyIssue[];

  constructor(issues: JourneyIssue[]) {
    super(
      `Journey file is not valid:\n${issues.map((i) => `  ${i.path || '(document)'}: ${i.message}`).join('\n')}`,
    );
    this.name = 'JourneyValidationError';
    this.issues = issues;
  }
}

export type JourneyValidation = { ok: true; journey: Journey } | { ok: false; issues: JourneyIssue[] };

/** Check an already-parsed value against the journey format and fill in the defaults. */
export function validateJourney(input: unknown): JourneyValidation {
  const result = journeySchema.safeParse(input);
  if (result.success) return { ok: true, journey: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
  };
}

/** Parse journey YAML. Throws {@link JourneyValidationError} listing every problem with its path. */
export function parseJourney(yamlText: string): Journey {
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
  const result = validateJourney(raw);
  if (!result.ok) throw new JourneyValidationError(result.issues);
  return result.journey;
}

/** JSON Schema for the journey file, for editors and other tools. */
export const journeyJsonSchema: object = z.toJSONSchema(journeySchema, { io: 'input' });
