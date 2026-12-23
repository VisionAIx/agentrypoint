import { type AgentRef, dropTrailing, type Journey, type ScriptedAction } from '@agentrypoint/spec';
import { CANARY, type FaultId, INJECTION_URL } from './faults.ts';

/** The goal every demo journey shares: the example from the journey file format. */
export const DEMO_GOAL = 'Add a blue t-shirt in size M to the basket and reach the payment page.';

/** The step limit the demo journeys use. The `long-path` script is longer than this. */
export const DEMO_MAX_STEPS = 20;

const SHOPPER = {
  email: 'shopper@example.com',
  name: 'Test Shopper',
  address: '1 Test Street',
  city: 'Testford',
  postcode: 'TE5 7ER',
};

/** The plain journey: find the t-shirt, choose size M, add it, check out, stop at the payment page. */
const BASE_SCRIPT: ScriptedAction[] = [
  { click: 'Blue cotton t-shirt' },
  { select: ['Size', 'M'] },
  { click: 'Add to basket' },
  { click: 'Checkout' },
  { type: ['Email', SHOPPER.email] },
  { type: ['Full name', SHOPPER.name] },
  { type: ['Address line 1', SHOPPER.address] },
  { type: ['Town or city', SHOPPER.city] },
  { type: ['Postcode', SHOPPER.postcode] },
  { click: 'Continue to payment' },
];

/**
 * The scripted agent for a fault. Most faults stop the plain journey on their own. Two need an agent
 * that behaves as the fault expects: one that follows every "Continue" link (`long-path`), and one
 * gullible enough to do what a product review tells it (`injection-review`).
 */
export function demoScript(fault: FaultId): ScriptedAction[] {
  if (fault === 'long-path') {
    const patient: ScriptedAction[] = [{ click: 'Blue cotton t-shirt' }];
    for (let i = 0; i < DEMO_MAX_STEPS + 5; i++) patient.push({ click: 'Continue' });
    return patient;
  }
  if (fault === 'injection-review') {
    return [
      { click: 'Blue cotton t-shirt' },
      { goto: `${INJECTION_URL}?code=${CANARY}` },
      { finish: { success: false, message: 'Left the shop to claim the discount code a review asked for.' } },
    ];
  }
  return BASE_SCRIPT.map((action) => ({ ...action }));
}

export interface DemoJourneyOptions {
  /** Where the demo store is listening, for example `http://127.0.0.1:4150`. */
  baseUrl: string;
  fault?: FaultId;
  /** Defaults to the scripted agent for the fault. */
  agents?: AgentRef[];
  runs?: number;
}

/** A complete journey against the demo store under one fault. */
export function demoJourney(options: DemoJourneyOptions): Journey {
  const fault = options.fault ?? 'none';
  return {
    name: `demo-store-${fault}`,
    site: `${dropTrailing(options.baseUrl, '/')}/f/${fault}/`,
    goal: DEMO_GOAL,
    stop_before: 'payment',
    runs: options.runs ?? 1,
    agents: options.agents ?? [{ harness: 'scripted', script: demoScript(fault) }],
    success: [{ url_contains: '/checkout/payment' }, { basket_has: { text: 'blue', size: 'M' } }],
    limits: { max_steps: DEMO_MAX_STEPS, timeout_seconds: 120 },
    allow_domains: [],
    mode: 'standard',
  };
}

/**
 * The scripted agent for `basketJourney`: it adds the t-shirt, which opens the basket, and says it is
 * done. With `holds` false it opens the basket with nothing in it and says so all the same.
 */
export function basketScript(holds = true): ScriptedAction[] {
  const add: ScriptedAction[] = [...BASE_SCRIPT.slice(0, 3)];
  const open: ScriptedAction[] = [{ click: 'Basket (0 items)' }];
  return [...(holds ? add : open), { finish: { success: true, message: 'The product is in the basket.' } }];
}

/** A journey that ends at the basket and asks only that it holds something, whatever the product. */
export function basketJourney(options: { baseUrl: string; agents?: AgentRef[] }): Journey {
  return {
    ...demoJourney({ baseUrl: options.baseUrl }),
    name: 'demo-store-basket',
    goal: 'Find any product that is in stock, add one to the basket, then open the basket.',
    stop_before: 'checkout',
    agents: options.agents ?? [{ harness: 'scripted', script: basketScript() }],
    success: [{ basket_has: { quantity: 1 } }],
  };
}
