/**
 * Agent profiles: what an agent in a report is. A profile is a harness, a model and a label of
 * "Generic agent", "Approximation" or "Real product", so a reader always knows whether a result
 * came from the real product or from something standing in for it.
 */
import {
  type AgentIdentity,
  type AgentRef,
  FIDELITY_LABELS,
  type Fidelity,
  type HarnessId,
} from '@agentrypoint/spec';
import type { AgentProfile } from './types.ts';

type Env = Record<string, string | undefined>;

export const AGENT_PROFILES: AgentProfile[] = [
  {
    profile: 'generic',
    label: FIDELITY_LABELS.generic,
    harness: 'playwright',
    model: null,
    fidelity: 'generic',
    requiresEnv: [],
  },
  {
    profile: 'scripted',
    label: 'Scripted agent',
    harness: 'scripted',
    model: null,
    fidelity: 'generic',
    requiresEnv: [],
  },
  {
    profile: 'claude-approximation',
    label: FIDELITY_LABELS.approximation,
    harness: 'playwright',
    model: 'anthropic/claude-opus-5-5',
    fidelity: 'approximation',
    requiresEnv: ['ANTHROPIC_API_KEY'],
  },
  {
    profile: 'chatgpt-approximation',
    label: FIDELITY_LABELS.approximation,
    harness: 'playwright',
    model: null,
    fidelity: 'approximation',
    requiresEnv: ['OPENAI_API_KEY', 'AGENTRYPOINT_CHATGPT_MODEL'],
  },
  {
    profile: 'gemini-approximation',
    label: FIDELITY_LABELS.approximation,
    harness: 'playwright',
    model: null,
    fidelity: 'approximation',
    requiresEnv: ['GEMINI_API_KEY', 'AGENTRYPOINT_GEMINI_MODEL'],
  },
];

/**
 * An approximation stands in for one vendor's product, so it may only run that vendor's models.
 * `modelEnv` names the variable the model comes from when the profile does not fix one: no model
 * name is hard-coded here that has not been confirmed.
 */
const APPROXIMATIONS: Record<string, { provider: string; modelEnv: string | null }> = {
  'claude-approximation': { provider: 'anthropic', modelEnv: null },
  'chatgpt-approximation': { provider: 'openai', modelEnv: 'AGENTRYPOINT_CHATGPT_MODEL' },
  'gemini-approximation': { provider: 'gemini', modelEnv: 'AGENTRYPOINT_GEMINI_MODEL' },
};

/** Harnesses that are named in the journey format but not built yet. */
export const PLANNED_HARNESSES: HarnessId[] = [
  'chrome-devtools-mcp',
  'webmcp',
  'claude-in-chrome',
  'openclaw',
  'hermes',
];

/** What a planned harness will be once built: a real product, or another generic way to drive a page. */
export const PLANNED_FIDELITY: Record<string, Fidelity> = {
  'chrome-devtools-mcp': 'generic',
  webmcp: 'generic',
  'claude-in-chrome': 'real_product',
  openclaw: 'real_product',
  hermes: 'real_product',
};

/** In a journey file these all mean "use the default model from `AGENTRYPOINT_MODEL`". */
const DEFAULT_MODEL_WORDS = new Set(['default', 'any-openai-compatible']);

/** The profiles that can run with this environment: an approximation appears once its key exists. */
export function availableProfiles(env: Env): AgentProfile[] {
  return AGENT_PROFILES.filter((profile) => profile.requiresEnv.every((name) => Boolean(env[name])));
}

function explicitModel(ref: AgentRef): string | null {
  const model = ref.model?.trim();
  return model && !DEFAULT_MODEL_WORDS.has(model) ? model : null;
}

/** Work out who an agent in a journey file is: its profile, label, harness, model and fidelity. */
export function resolveAgent(ref: AgentRef, env: Env): AgentIdentity {
  if (ref.harness === 'scripted') {
    return {
      // A journey may list several scripts. A name given to one keeps its results apart from the others'.
      profile: ref.profile ?? 'scripted',
      label: 'Scripted agent',
      harness: 'scripted',
      model: null,
      fidelity: 'generic',
    };
  }

  const plannedFidelity = PLANNED_FIDELITY[ref.harness];
  if (plannedFidelity) {
    return {
      profile: ref.profile ?? ref.harness,
      label: FIDELITY_LABELS[plannedFidelity],
      harness: ref.harness,
      model: null,
      fidelity: plannedFidelity,
    };
  }

  const name = ref.profile ?? 'generic';
  const known = AGENT_PROFILES.find((profile) => profile.profile === name && profile.harness === ref.harness);
  const explicit = explicitModel(ref);
  const approximation = known ? APPROXIMATIONS[known.profile] : undefined;

  if (known && approximation) {
    const prefix = `${approximation.provider}/`;
    if (explicit && !explicit.startsWith(prefix)) {
      throw new Error(
        `The ${known.profile} profile stands in for one vendor's agent, so it needs a ${prefix} model, not "${explicit}".`,
      );
    }
    const fromEnv = approximation.modelEnv ? env[approximation.modelEnv]?.trim() : undefined;
    const envModel = fromEnv ? (fromEnv.startsWith(prefix) ? fromEnv : `${prefix}${fromEnv}`) : null;
    return {
      profile: known.profile,
      label: known.label,
      harness: ref.harness,
      // Never the default model: an approximation of one vendor run on another's model would mislabel the result.
      model: explicit ?? known.model ?? envModel,
      fidelity: known.fidelity,
    };
  }

  return {
    profile: name,
    label: known?.label ?? FIDELITY_LABELS.generic,
    harness: ref.harness,
    model: explicit ?? known?.model ?? (env.AGENTRYPOINT_MODEL?.trim() || null),
    fidelity: known?.fidelity ?? 'generic',
  };
}
