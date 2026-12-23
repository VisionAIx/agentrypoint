/**
 * What a shop lets each kind of sender do. It only gives an answer: the caller's own server is what
 * lets a request through, asks a person, or refuses.
 *
 * `unverified` is everyone who proves nothing, so it is also every person with an ordinary browser.
 * A policy is for deciding about agents. It is not a rule to put in front of all of a shop's visitors.
 */
import {
  ACTIONS,
  type Action,
  DECISIONS,
  type Decision,
  IDENTITY_STATUSES,
  type IdentityStatus,
  type Policy,
} from './types.ts';

/**
 * The starting policy: anyone may read and fill a basket, a change to an account needs a person's
 * approval, and a checkout is refused unless the sender proves who it is. Then it is asked about too:
 * a signature says who sent a request, not that the customer wanted it.
 */
export const DEFAULT_POLICY: Policy = {
  verified: { discovery: 'allow', basket: 'allow', account: 'ask', checkout: 'ask', other: 'allow' },
  likely_agent: { discovery: 'allow', basket: 'allow', account: 'ask', checkout: 'deny', other: 'allow' },
  unverified: { discovery: 'allow', basket: 'allow', account: 'ask', checkout: 'deny', other: 'allow' },
};

/** The value under a key of the object's own, and undefined for anything else. */
const own = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;

const isDecision = (value: unknown): value is Decision => (DECISIONS as readonly unknown[]).includes(value);

/** What the policy says. Where it says nothing that can be used, the answer is a refusal. */
export function decide(policy: Policy, status: IdentityStatus, action: Action): Decision {
  const decision = own(own(policy, status), action);
  return isDecision(decision) ? decision : 'deny';
}

/** Whether the object has exactly these keys. */
const hasOnly = (value: unknown, keys: readonly string[]): boolean =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

/**
 * A policy from text that was saved or pasted, once parsed as JSON. Null unless it is whole and
 * right: a rule that is missing, misspelt or not known is not passed over in silence.
 */
export function parsePolicy(value: unknown): Policy | null {
  if (!hasOnly(value, IDENTITY_STATUSES)) return null;
  const policy = structuredClone(DEFAULT_POLICY);
  for (const status of IDENTITY_STATUSES) {
    const rules = own(value, status);
    if (!hasOnly(rules, ACTIONS)) return null;
    for (const action of ACTIONS) {
      const decision = own(rules, action);
      if (!isDecision(decision)) return null;
      policy[status][action] = decision;
    }
  }
  return policy;
}
