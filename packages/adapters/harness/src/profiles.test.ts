import { describe, expect, test } from 'vitest';
import { AGENT_PROFILES, availableProfiles, PLANNED_HARNESSES, resolveAgent } from './profiles.ts';

const names = (env: Record<string, string | undefined>): string[] =>
  availableProfiles(env).map((profile) => profile.profile);

describe('AGENT_PROFILES', () => {
  test('lists the generic agent, the scripted agent and three approximations', () => {
    expect(AGENT_PROFILES.map((profile) => profile.profile)).toEqual([
      'generic',
      'scripted',
      'claude-approximation',
      'chatgpt-approximation',
      'gemini-approximation',
    ]);
  });

  test('the generic agent is the Playwright harness with the default model', () => {
    expect(AGENT_PROFILES[0]).toEqual({
      profile: 'generic',
      label: 'Generic agent',
      harness: 'playwright',
      model: null,
      fidelity: 'generic',
      requiresEnv: [],
    });
  });

  test('every approximation is labelled "Approximation" and never "Real product"', () => {
    const approximations = AGENT_PROFILES.filter((profile) => profile.profile.endsWith('-approximation'));
    expect(approximations).toHaveLength(3);
    for (const profile of approximations) {
      expect(profile.label).toBe('Approximation');
      expect(profile.fidelity).toBe('approximation');
      expect(profile.harness).toBe('playwright');
      expect(profile.requiresEnv.length).toBeGreaterThan(0);
    }
  });

  test('the only hard-coded model name is the confirmed Claude default', () => {
    const hardCoded = AGENT_PROFILES.map((profile) => profile.model).filter((model) => model !== null);
    expect(hardCoded).toEqual(['anthropic/claude-opus-5-5']);
  });
});

describe('availableProfiles', () => {
  test('with no keys only the generic and scripted agents are offered', () => {
    expect(names({})).toEqual(['generic', 'scripted']);
  });

  test('an approximation appears once its key exists', () => {
    expect(names({ ANTHROPIC_API_KEY: 'k' })).toContain('claude-approximation');
    expect(names({ ANTHROPIC_API_KEY: '' })).not.toContain('claude-approximation');
  });

  test('the ChatGPT and Gemini approximations also need their model named', () => {
    expect(names({ OPENAI_API_KEY: 'k' })).not.toContain('chatgpt-approximation');
    expect(names({ OPENAI_API_KEY: 'k', AGENTRYPOINT_CHATGPT_MODEL: 'm' })).toContain(
      'chatgpt-approximation',
    );
    expect(names({ GEMINI_API_KEY: 'k' })).not.toContain('gemini-approximation');
    expect(names({ GEMINI_API_KEY: 'k', AGENTRYPOINT_GEMINI_MODEL: 'm' })).toContain('gemini-approximation');
  });
});

describe('resolveAgent', () => {
  const env = { AGENTRYPOINT_MODEL: 'workers-ai/@cf/some/model' };

  test('a missing model, "default" and "any-openai-compatible" all mean the default model', () => {
    for (const model of [undefined, 'default', 'any-openai-compatible']) {
      expect(resolveAgent({ harness: 'playwright', model }, env)).toEqual({
        profile: 'generic',
        label: 'Generic agent',
        harness: 'playwright',
        model: 'workers-ai/@cf/some/model',
        fidelity: 'generic',
      });
    }
  });

  test('a model named in the journey file wins over the default', () => {
    expect(resolveAgent({ harness: 'playwright', model: 'ollama/llama' }, env).model).toBe('ollama/llama');
  });

  test('with no model anywhere the model is null, for the runner to report', () => {
    expect(resolveAgent({ harness: 'playwright' }, {}).model).toBeNull();
    expect(
      resolveAgent({ harness: 'playwright', model: 'default' }, { AGENTRYPOINT_MODEL: '' }).model,
    ).toBeNull();
  });

  test('the scripted agent uses no model and says so', () => {
    expect(resolveAgent({ harness: 'scripted', model: 'ollama/llama', script: [] }, env)).toEqual({
      profile: 'scripted',
      label: 'Scripted agent',
      harness: 'scripted',
      model: null,
      fidelity: 'generic',
    });
  });

  test('a scripted agent keeps the name the journey gives it, so two scripts are counted apart', () => {
    expect(resolveAgent({ harness: 'scripted', profile: 'returning-customer', script: [] }, env)).toEqual({
      profile: 'returning-customer',
      label: 'Scripted agent',
      harness: 'scripted',
      model: null,
      fidelity: 'generic',
    });
  });

  test('the Claude approximation uses its own model, not the default', () => {
    expect(resolveAgent({ harness: 'playwright', profile: 'claude-approximation' }, env)).toEqual({
      profile: 'claude-approximation',
      label: 'Approximation',
      harness: 'playwright',
      model: 'anthropic/claude-opus-5-5',
      fidelity: 'approximation',
    });
  });

  test('the ChatGPT and Gemini approximations take their model from the environment', () => {
    const chatgpt = { harness: 'playwright', profile: 'chatgpt-approximation' } as const;
    expect(resolveAgent(chatgpt, { ...env, AGENTRYPOINT_CHATGPT_MODEL: 'a-model' }).model).toBe(
      'openai/a-model',
    );
    expect(resolveAgent(chatgpt, { ...env, AGENTRYPOINT_CHATGPT_MODEL: 'openai/a-model' }).model).toBe(
      'openai/a-model',
    );
    const gemini = { harness: 'playwright', profile: 'gemini-approximation' } as const;
    expect(resolveAgent(gemini, { ...env, AGENTRYPOINT_GEMINI_MODEL: 'g-model' }).model).toBe(
      'gemini/g-model',
    );
  });

  test('an approximation never falls back to the default model: that would mislabel the result', () => {
    const identity = resolveAgent({ harness: 'playwright', profile: 'chatgpt-approximation' }, env);
    expect(identity.model).toBeNull();
    expect(identity.fidelity).toBe('approximation');
  });

  test("an approximation accepts another model from its own vendor, and refuses another vendor's", () => {
    const own = resolveAgent(
      { harness: 'playwright', profile: 'claude-approximation', model: 'anthropic/other' },
      env,
    );
    expect(own.model).toBe('anthropic/other');
    expect(() =>
      resolveAgent({ harness: 'playwright', profile: 'chatgpt-approximation', model: 'ollama/llama' }, env),
    ).toThrow(/chatgpt-approximation.*openai\//);
  });

  test('an unknown profile name on the Playwright harness is a generic agent under that name', () => {
    expect(resolveAgent({ harness: 'playwright', profile: 'my-agent' }, env)).toEqual({
      profile: 'my-agent',
      label: 'Generic agent',
      harness: 'playwright',
      model: 'workers-ai/@cf/some/model',
      fidelity: 'generic',
    });
  });

  test('planned harnesses resolve to an identity with no model', () => {
    expect(PLANNED_HARNESSES).toEqual([
      'chrome-devtools-mcp',
      'webmcp',
      'claude-in-chrome',
      'openclaw',
      'hermes',
    ]);
    expect(resolveAgent({ harness: 'claude-in-chrome' }, env)).toEqual({
      profile: 'claude-in-chrome',
      label: 'Real product',
      harness: 'claude-in-chrome',
      model: null,
      fidelity: 'real_product',
    });
    expect(resolveAgent({ harness: 'webmcp' }, env).fidelity).toBe('generic');
  });
});
