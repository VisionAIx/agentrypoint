export type Env = Record<string, string | undefined>;

export interface ProviderPreset {
  id: string;
  label: string;
  kind: 'openai-compatible' | 'anthropic';
  /** Null when the address comes from the environment (custom, Ollama, Qwen) or is built per account (Workers AI). */
  baseUrl: string | null;
  /** The environment name that holds this provider's key. Null when no key is needed. */
  keyEnv: string | null;
  extraEnv?: string[];
  /** The provider documentation page the base address was confirmed from. */
  docsUrl: string;
}

/**
 * Raised when a provider refuses a call: a 401 rejects the key, and a 403 refuses the request, which
 * the key's permissions or the account's plan can cause (Workers AI answers 403 for a model the plan
 * does not include). Names the environment variable, never its value, and repeats nothing the provider
 * said: the reply's body is discarded.
 */
export class ModelAuthError extends Error {
  readonly keyEnv: string | null;
  readonly status: 401 | 403;

  constructor(provider: string, keyEnv: string | null, status: 401 | 403 = 401) {
    const key = `the key${keyEnv ? ` in ${keyEnv}` : ''}`;
    super(
      status === 403
        ? `The ${provider} provider refused the request (HTTP 403): ${key} may lack permission for this model, or the account's plan may not include it.`
        : `The ${provider} provider rejected ${key}.`,
    );
    this.name = 'ModelAuthError';
    this.keyEnv = keyEnv;
    this.status = status;
  }
}

/** Raised for every other failed call. The message carries the provider and status, never a header or key. */
export class ModelRequestError extends Error {
  readonly provider: string;
  readonly status: number | null;

  constructor(provider: string, status: number | null, detail?: string) {
    super(
      status === null
        ? `The ${provider} request failed${detail ? `: ${detail}` : ''}.`
        : `The ${provider} request failed with status ${status}.`,
    );
    this.name = 'ModelRequestError';
    this.provider = provider;
    this.status = status;
  }
}

/**
 * Base addresses were checked against each provider's own documentation (page in `docsUrl`) on 2026-12-06.
 *
 * Qwen: Alibaba's current documentation gives a per-workspace address
 * (`https://{WorkspaceId}.<region>.maas.aliyuncs.com/compatible-mode/v1`) and says the older
 * `dashscope-intl.aliyuncs.com` address is being migrated away from, so there is no single address to
 * hard-code. It is read from `DASHSCOPE_BASE_URL`.
 */
export const PROVIDERS: Record<string, ProviderPreset> = {
  openai: {
    id: 'openai',
    label: 'OpenAI',
    kind: 'openai-compatible',
    baseUrl: 'https://api.openai.com/v1',
    keyEnv: 'OPENAI_API_KEY',
    docsUrl:
      'https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create',
  },
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    kind: 'openai-compatible',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyEnv: 'GEMINI_API_KEY',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/openai',
  },
  mistral: {
    id: 'mistral',
    label: 'Mistral',
    kind: 'openai-compatible',
    baseUrl: 'https://api.mistral.ai/v1',
    keyEnv: 'MISTRAL_API_KEY',
    docsUrl: 'https://docs.mistral.ai/api/endpoint/chat',
  },
  glm: {
    id: 'glm',
    label: 'GLM (Z.ai)',
    kind: 'openai-compatible',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    keyEnv: 'ZAI_API_KEY',
    docsUrl: 'https://docs.z.ai/guides/develop/http/introduction',
  },
  qwen: {
    id: 'qwen',
    label: 'Qwen (Alibaba Model Studio)',
    kind: 'openai-compatible',
    baseUrl: null,
    keyEnv: 'DASHSCOPE_API_KEY',
    extraEnv: ['DASHSCOPE_BASE_URL'],
    docsUrl: 'https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope',
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyEnv: 'OPENROUTER_API_KEY',
    docsUrl: 'https://openrouter.ai/docs/quickstart',
  },
  'workers-ai': {
    id: 'workers-ai',
    label: 'Cloudflare Workers AI',
    kind: 'openai-compatible',
    baseUrl: null,
    keyEnv: 'CLOUDFLARE_API_TOKEN',
    extraEnv: ['CLOUDFLARE_ACCOUNT_ID'],
    docsUrl: 'https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/',
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama (local)',
    kind: 'openai-compatible',
    baseUrl: null,
    keyEnv: null,
    extraEnv: ['OLLAMA_BASE_URL'],
    docsUrl: 'https://docs.ollama.com/api/openai-compatibility',
  },
  custom: {
    id: 'custom',
    label: 'Custom OpenAI-compatible endpoint',
    kind: 'openai-compatible',
    baseUrl: null,
    keyEnv: 'MODEL_API_KEY',
    extraEnv: ['MODEL_BASE_URL'],
    docsUrl: 'https://platform.openai.com/docs/api-reference/chat',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    kind: 'anthropic',
    baseUrl: null,
    keyEnv: 'ANTHROPIC_API_KEY',
    docsUrl: 'https://platform.claude.com/docs/en/api/overview',
  },
};

/** The key is optional for a custom endpoint: many local servers take none. */
function keyRequired(preset: ProviderPreset): boolean {
  return preset.keyEnv !== null && preset.id !== 'custom';
}

export function listProviders(env: Env): { id: string; label: string; configured: boolean }[] {
  return Object.values(PROVIDERS).map((p) => {
    const keyOk = !keyRequired(p) || Boolean(p.keyEnv && env[p.keyEnv]);
    const extraOk = (p.extraEnv ?? []).every((name) => Boolean(env[name]));
    return { id: p.id, label: p.label, configured: keyOk && extraOk };
  });
}

export interface Endpoint {
  baseUrl: string;
  apiKey: string | null;
  /** Env name to cite in an auth error. Null when the key came from an override, not the environment. */
  keyEnv: string | null;
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

/** Work out where a call goes and which key it carries. Throws, naming the missing variable, if one is absent. */
export function resolveEndpoint(
  preset: ProviderPreset,
  env: Env,
  override?: { baseUrl: string; apiKey: string },
): Endpoint {
  if (override) return { baseUrl: trimSlash(override.baseUrl), apiKey: override.apiKey, keyEnv: null };

  const need = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`${preset.label} needs ${name} to be set.`);
    return value;
  };

  let baseUrl: string;
  switch (preset.id) {
    case 'workers-ai':
      baseUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(need('CLOUDFLARE_ACCOUNT_ID'))}/ai/v1`;
      break;
    case 'ollama':
      baseUrl = need('OLLAMA_BASE_URL');
      break;
    case 'custom':
      baseUrl = need('MODEL_BASE_URL');
      break;
    case 'qwen':
      baseUrl = need('DASHSCOPE_BASE_URL');
      break;
    default:
      baseUrl = preset.baseUrl ?? '';
  }

  let apiKey: string | null = null;
  if (preset.keyEnv) apiKey = keyRequired(preset) ? need(preset.keyEnv) : (env[preset.keyEnv] ?? null);
  return { baseUrl: trimSlash(baseUrl), apiKey, keyEnv: preset.keyEnv };
}
