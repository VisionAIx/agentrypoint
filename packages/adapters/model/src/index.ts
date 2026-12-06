import type { ModelClient } from '@agentrypoint/spec';

export type { ModelClient, ModelMessage, ModelRequest, ModelResponse, ToolDef } from '@agentrypoint/spec';

export type Env = Record<string, string | undefined>;

export interface ProviderPreset {
  id: string;
  label: string;
  kind: 'openai-compatible' | 'anthropic';
  /** Null when the address comes from the environment (custom, Ollama) or is built per account (Workers AI). */
  baseUrl: string | null;
  /** The environment name that holds this provider's key. Null when no key is needed. */
  keyEnv: string | null;
  extraEnv?: string[];
  /** The provider documentation page the base address was confirmed from. */
  docsUrl: string;
}

/** Raised when a provider rejects the key. Names the environment variable, never its value. */
export class ModelAuthError extends Error {
  readonly keyEnv: string | null;

  constructor(provider: string, keyEnv: string | null) {
    super(`The ${provider} provider rejected the key${keyEnv ? ` in ${keyEnv}` : ''}.`);
    this.name = 'ModelAuthError';
    this.keyEnv = keyEnv;
  }
}

export const PROVIDERS: Record<string, ProviderPreset> = {};

export function listProviders(_env: Env): { id: string; label: string; configured: boolean }[] {
  throw new Error('not implemented');
}

/** `ref` is `provider/model`. `override` is how the cloud points every call at its model proxy. */
export function createModelClient(
  _ref: string,
  _env: Env,
  _override?: { baseUrl: string; apiKey: string },
): ModelClient {
  throw new Error('not implemented');
}
