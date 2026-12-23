import type { ModelClient } from '@agentrypoint/spec';
import { createAnthropicClient, DEFAULT_ANTHROPIC_MODEL } from './anthropic.ts';
import { createOpenAiClient, DEFAULT_TUNING, type Tuning } from './openai.ts';
import { PROVIDERS, resolveEndpoint } from './providers.ts';

export type { ModelClient, ModelMessage, ModelRequest, ModelResponse, ToolDef } from '@agentrypoint/spec';
export { DEFAULT_ANTHROPIC_MODEL } from './anthropic.ts';
export { type Tuning, toolsNeedReasoningOff } from './openai.ts';
export {
  type Endpoint,
  type Env,
  listProviders,
  ModelAuthError,
  ModelRequestError,
  PROVIDERS,
  type ProviderPreset,
  resolveEndpoint,
} from './providers.ts';
export { looksLikeDecline, toolCallFromText } from './reply.ts';

/** Split `provider/model` at the first slash only: model ids may contain slashes (`workers-ai/@cf/zai-org/glm-5.3`). */
export function parseRef(ref: string): { provider: string; model: string } {
  const slash = ref.indexOf('/');
  return slash === -1
    ? { provider: ref, model: '' }
    : { provider: ref.slice(0, slash), model: ref.slice(slash + 1) };
}

/** Like `createModelClient`, with the timeout and retry wait adjustable (tests use short ones). */
export function createModelClientWithTuning(
  ref: string,
  env: Record<string, string | undefined>,
  override: { baseUrl: string; apiKey: string } | undefined,
  tuning: Tuning,
): ModelClient {
  const { provider, model } = parseRef(ref);
  const preset = PROVIDERS[provider];
  if (!preset) {
    throw new Error(
      `Unknown model provider "${provider}". Known providers: ${Object.keys(PROVIDERS).join(', ')}.`,
    );
  }
  const endpoint = resolveEndpoint(preset, env, override);
  if (preset.kind === 'anthropic') {
    return createAnthropicClient(
      ref,
      model || DEFAULT_ANTHROPIC_MODEL,
      endpoint,
      override !== undefined,
      tuning,
    );
  }
  if (model === '') throw new Error(`Model reference "${ref}" needs a model name after "${provider}/".`);
  return createOpenAiClient(ref, provider, model, endpoint, tuning);
}

/** `ref` is `provider/model`. `override` sends every call to another address, such as a model proxy. */
export function createModelClient(
  ref: string,
  env: Record<string, string | undefined>,
  override?: { baseUrl: string; apiKey: string },
): ModelClient {
  return createModelClientWithTuning(ref, env, override, DEFAULT_TUNING);
}
