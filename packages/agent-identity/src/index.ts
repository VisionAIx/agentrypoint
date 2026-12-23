/**
 * Which agent sent a request, and signing an agent's own requests.
 *
 * Web Bot Auth (draft-ietf-webbotauth-httpsig-protocol) puts an HTTP Message Signature (RFC 9421)
 * on a request, by a key that the agent publishes at an address of its own. This package checks such
 * a signature, makes one, and holds a small policy: what a shop lets each kind of sender do.
 *
 * Web standards only and no dependencies: it runs on Node, on Cloudflare Workers and in a browser.
 * It opens no connection by itself. The caller passes in how the keys are fetched.
 */

export { classifyAction } from './action.ts';
export { AGENT_TOKENS } from './agents.ts';
export { DIRECTORY_PATH, DIRECTORY_TYPE, type DirectoryLimits, fetchDirectory } from './directory.ts';
export { identifyRequest } from './identify.ts';
export { thumbprint } from './keys.ts';
export { type SignedMessage, verifySignature } from './message.ts';
export { DEFAULT_POLICY, decide, parsePolicy } from './policy.ts';
export {
  createSigner,
  type DirectoryAnswer,
  type DirectoryOptions,
  type Signer,
  type SignerOptions,
  signDirectory,
} from './sign.ts';
export {
  ACTIONS,
  type Action,
  DECISIONS,
  type Decision,
  type HeadersInput,
  IDENTITY_REASONS,
  IDENTITY_STATUSES,
  type IdentifyOptions,
  type Identity,
  type IdentityReason,
  type IdentityStatus,
  type IncomingRequest,
  type Jwk,
  type KeyDirectory,
  type Policy,
  type PublicJwk,
} from './types.ts';
