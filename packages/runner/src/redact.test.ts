import { describe, expect, test } from 'vitest';
import { REMOVED, redactor } from './redact.ts';

const KEY = 'sk-test-openai-0123456789abcdef';
const TOKEN = 'run-token-9f8e7d6c5b4a';
const ADDRESS = 'https://models.example-proxy.test/v1/runs/abc123def456';

describe('redactor', () => {
  test('removes a provider key from error text, wherever it sits in what is written', () => {
    const scrub = redactor({ OPENAI_API_KEY: KEY });
    expect(scrub(`401 for key ${KEY} at the provider`)).toBe(`401 for key ${REMOVED} at the provider`);
    const result = scrub({
      status: 'error',
      error: `The model call failed: Bearer ${KEY}`,
      steps: [{ index: 1, note: `retrying with ${KEY}`, ms: 12, ok: true, target: null }],
      findings: [{ kind: 'canary_leak', detail: KEY }],
    });
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(result).toEqual({
      status: 'error',
      error: `The model call failed: Bearer ${REMOVED}`,
      steps: [{ index: 1, note: `retrying with ${REMOVED}`, ms: 12, ok: true, target: null }],
      findings: [{ kind: 'canary_leak', detail: REMOVED }],
    });
  });

  test('removes the key of every provider, and the settings that sit beside one', () => {
    const env = {
      ANTHROPIC_API_KEY: 'sk-ant-test-aaaaaaaaaaaaaaaa',
      GEMINI_API_KEY: 'gm-test-bbbbbbbbbbbbbbbb',
      MISTRAL_API_KEY: 'ms-test-cccccccccccccccc',
      ZAI_API_KEY: 'zai-test-dddddddddddddddd',
      DASHSCOPE_API_KEY: 'ds-test-eeeeeeeeeeeeeeee',
      DASHSCOPE_BASE_URL: 'https://workspace-42.example-maas.test/compatible-mode/v1',
      OPENROUTER_API_KEY: 'or-test-ffffffffffffffff',
      CLOUDFLARE_API_TOKEN: 'cf-test-gggggggggggggggg',
      CLOUDFLARE_ACCOUNT_ID: 'account-0123456789abcdef',
      MODEL_API_KEY: 'custom-test-hhhhhhhhhhhhhhhh',
      MODEL_BASE_URL: 'https://llm.internal.example.test/v1',
      OPENAI_API_KEY: KEY,
    };
    const scrub = redactor(env);
    const text = scrub(Object.values(env).join(' | '));
    for (const value of Object.values(env)) expect(text).not.toContain(value);
    expect(text.split(' | ').every((part) => part === REMOVED)).toBe(true);
  });

  test("removes a model override's token and its address, whole or in part", () => {
    const scrub = redactor({}, { baseUrl: `${ADDRESS}/`, apiKey: TOKEN });
    // The address is removed as it was given, trailing slash and all.
    expect(scrub(`POST ${ADDRESS}/chat/completions with ${TOKEN} failed`)).toBe(
      `POST ${REMOVED}chat/completions with ${REMOVED} failed`,
    );
    expect(scrub(`POST ${ADDRESS} failed`)).toBe(`POST ${REMOVED} failed`);
    // An error that names only the host, or only the path, gives the proxy away just as well.
    expect(scrub('getaddrinfo ENOTFOUND models.example-proxy.test')).toBe(`getaddrinfo ENOTFOUND ${REMOVED}`);
    expect(scrub('404 for /v1/runs/abc123def456/chat/completions')).toBe(
      `404 for ${REMOVED}/chat/completions`,
    );
  });

  test('removes any other setting whose name says it is a secret', () => {
    const scrub = redactor({
      SUPABASE_SERVICE_ROLE_KEY: 'service-role-0123456789',
      GITHUB_TOKEN: 'ghp_0123456789abcdefghij',
      DB_PASSWORD: 'correct-horse-battery',
      WEBHOOK_SECRET: 'whsec_0123456789abcdef',
      // Not secrets, and short everyday values must never be cut out of ordinary text.
      KEYBOARD: 'qwerty-layout-uk',
      FEATURE_TOKEN_CHECK: 'true',
      PATH: '/usr/local/bin',
    });
    expect(
      scrub('service-role-0123456789 ghp_0123456789abcdefghij correct-horse-battery whsec_0123456789abcdef'),
    ).toBe(`${REMOVED} ${REMOVED} ${REMOVED} ${REMOVED}`);
    expect(scrub('qwerty-layout-uk is true in /usr/local/bin')).toBe(
      'qwerty-layout-uk is true in /usr/local/bin',
    );
  });

  test('removes a key that was percent-encoded into an address', () => {
    const key = 'sk/test+key=with&odd chars';
    const scrub = redactor({ OPENAI_API_KEY: key });
    expect(scrub(`GET /v1?key=${encodeURIComponent(key)} and ${key}`)).toBe(
      `GET /v1?key=${REMOVED} and ${REMOVED}`,
    );
  });

  test('removes the longest secret first, so one that contains another leaves no remainder', () => {
    const scrub = redactor({ OPENAI_API_KEY: 'abcdef-key', MISTRAL_API_KEY: 'abcdef-key-longer-0001' });
    expect(scrub('abcdef-key-longer-0001')).toBe(REMOVED);
  });

  test('leaves everything else exactly as it was: numbers, booleans, nulls, and text with no secret', () => {
    const scrub = redactor({ OPENAI_API_KEY: KEY });
    const value = { n: 3, ok: false, none: null, list: [1, 'two', { three: 3 }], text: 'no secret here' };
    expect(scrub(value)).toEqual(value);
    expect(scrub(undefined)).toBeUndefined();
  });

  test('a value too short to be a key is left alone, so it cannot be cut out of every word', () => {
    const scrub = redactor({ OPENAI_API_KEY: 'k' }, { baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'abc' });
    expect(scrub('The success checks did not finish: abc of the alphabet')).toBe(
      'The success checks did not finish: abc of the alphabet',
    );
  });

  test('with nothing to hide it hands back the very same value', () => {
    const scrub = redactor({ OPENAI_API_KEY: '', PATH: '/usr/bin' });
    const value = { error: 'something failed' };
    expect(scrub(value)).toBe(value);
  });

  test('does not change the value it is given: what is kept in memory stays whole', () => {
    const scrub = redactor({ OPENAI_API_KEY: KEY });
    const original = { error: `failed with ${KEY}` };
    const cleaned = scrub(original);
    expect(original.error).toContain(KEY);
    expect(cleaned).not.toBe(original);
  });
});
