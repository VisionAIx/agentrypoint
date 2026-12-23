/** The shapes and the fixed lists. Nothing here does anything. */

/**
 * What can be said of who sent a request:
 *
 *  - `verified`: it carries a valid Web Bot Auth signature, by a key that the agent's own address
 *    publishes. Whoever holds that key sent it. It says nothing of how the sender behaves.
 *  - `likely_agent`: its user-agent names a known agent. Anyone can send that name.
 *  - `unverified`: neither, or a signature that could not be shown to be good.
 */
export const IDENTITY_STATUSES = ['verified', 'likely_agent', 'unverified'] as const;
export type IdentityStatus = (typeof IDENTITY_STATUSES)[number];

/**
 * Why. The first belongs to `verified`, the second to `likely_agent` and the rest to `unverified`.
 *
 *  - `signature_valid`: everything checked out.
 *  - `name_only`: the user-agent names a known agent, and there is no signature.
 *  - `no_signature`: no signature, and no known name.
 *  - `malformed`: the signature's headers could not be read, or do not belong together.
 *  - `wrong_tag`: none of the signatures is marked `web-bot-auth`.
 *  - `wrong_algorithm`: a signature that says it is not Ed25519.
 *  - `missing_parameter`: `created`, `expires` or `keyid` is not there.
 *  - `site_not_covered`: neither `@authority` nor `@target-uri` is signed, so it would fit any site.
 *  - `agent_not_covered`: the request names no `Signature-Agent` for the signature, or it is not signed.
 *  - `bad_agent_address`: the `Signature-Agent` is not a plain `https` address.
 *  - `unsupported_component`: it signs a part of the request this package does not read.
 *  - `missing_component`: it signs a header the request does not have.
 *  - `not_yet_valid`: `created` is more than 60 seconds ahead.
 *  - `expired`: `expires` has passed.
 *  - `too_long`: valid for more than 24 hours.
 *  - `no_directory`: the agent's address gave no usable list of keys.
 *  - `unknown_key`: the list does not hold the key the signature names.
 *  - `key_out_of_date`: it does, and the list says the key is not in use now.
 *  - `signature_invalid`: the signature does not match the request.
 */
export const IDENTITY_REASONS = [
  'signature_valid',
  'name_only',
  'no_signature',
  'malformed',
  'wrong_tag',
  'wrong_algorithm',
  'missing_parameter',
  'site_not_covered',
  'agent_not_covered',
  'bad_agent_address',
  'unsupported_component',
  'missing_component',
  'not_yet_valid',
  'expired',
  'too_long',
  'no_directory',
  'unknown_key',
  'key_out_of_date',
  'signature_invalid',
] as const;
export type IdentityReason = (typeof IDENTITY_REASONS)[number];

export interface Identity {
  status: IdentityStatus;
  /**
   * `verified`: the address that publishes the key, such as `https://agent.example`. `likely_agent`:
   * the name found in the user-agent, such as `ChatGPT-User`. `unverified`: null, because what a
   * request claims and cannot show is not repeated here.
   */
  agent: string | null;
  /** The key's RFC 7638 thumbprint, when the request is verified. Otherwise null. */
  key_id: string | null;
  reason: IdentityReason;
}

/**
 * A JSON Web Key, as text from outside gives it: any field can be missing or be something else. What
 * `crypto.subtle.exportKey('jwk', key)` gives is one.
 */
export interface Jwk {
  kty?: unknown;
  crv?: unknown;
  x?: unknown;
  d?: unknown;
  kid?: unknown;
  use?: unknown;
  nbf?: unknown;
  exp?: unknown;
  alg?: unknown;
  key_ops?: unknown;
  ext?: unknown;
}

/** An Ed25519 public key, as a key directory lists it. */
export interface PublicJwk {
  kty: 'OKP';
  crv: 'Ed25519';
  /** The key's RFC 7638 thumbprint. */
  kid: string;
  x: string;
  use: 'sig';
  [member: string]: unknown;
}

/** Headers in any of the usual forms: a `Headers`, a plain object (Node's included), or pairs. */
export type HeadersInput =
  | { forEach(callback: (value: string, name: string) => void): void }
  | Iterable<readonly [string, string]>
  | Readonly<Record<string, string | readonly string[] | undefined>>;

export interface IncomingRequest {
  method: string;
  /** The whole address the client asked for. Behind a proxy, the public one and not the inner one. */
  url: string;
  headers: HeadersInput;
}

/** Gives the keys an agent's address publishes, or null when they could not be read. */
export type KeyDirectory = (agentUrl: string) => Promise<readonly Jwk[] | null>;

export interface IdentifyOptions {
  directory: KeyDirectory;
  /** Milliseconds since 1970, as `Date.now()` gives. For tests. */
  now?: number;
}

/** What a request sets out to do, as far as its method and its address say. */
export const ACTIONS = ['discovery', 'basket', 'account', 'checkout', 'other'] as const;
export type Action = (typeof ACTIONS)[number];

export const DECISIONS = ['allow', 'ask', 'deny'] as const;
export type Decision = (typeof DECISIONS)[number];

/** For each kind of sender, what each kind of action gets. */
export type Policy = Record<IdentityStatus, Record<Action, Decision>>;
