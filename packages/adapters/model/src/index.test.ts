import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createModelClient,
  createModelClientWithTuning,
  listProviders,
  looksLikeDecline,
  ModelAuthError,
  ModelRequestError,
  PROVIDERS,
  parseRef,
  resolveEndpoint,
  toolCallFromText,
  toolsNeedReasoningOff,
} from './index.ts';

interface Seen {
  url: string;
  headers: IncomingMessage['headers'];
  body: Record<string, unknown>;
}
type Handler = (seen: Seen, res: ServerResponse, n: number) => void;

let server: Server;
let base: string;
let seen: Seen[];
let handler: Handler;

beforeEach(async () => {
  seen = [];
  handler = (_s, res) => {
    res.writeHead(500).end();
  };
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString();
      const entry: Seen = { url: req.url ?? '', headers: req.headers, body: raw ? JSON.parse(raw) : {} };
      seen.push(entry);
      handler(entry, res, seen.length);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}
function chat(message: Record<string, unknown>, usage = { prompt_tokens: 11, completion_tokens: 5 }) {
  return { choices: [{ message, finish_reason: 'stop' }], usage };
}

const tools = [{ name: 'act', description: 'Do one thing', parameters: { type: 'object', properties: {} } }];
const request = { system: 'sys', messages: [{ role: 'user' as const, content: 'go' }], tools };
const fast = { timeoutMs: 60_000, retryDelayMs: 5 };
const viaOverride = (ref: string, key = 'SECRET-KEY-VALUE') =>
  createModelClientWithTuning(ref, {}, { baseUrl: base, apiKey: key }, fast);

describe('refs and presets', () => {
  it('splits at the first slash only', () => {
    expect(parseRef('workers-ai/@cf/zai-org/glm-5.3')).toEqual({
      provider: 'workers-ai',
      model: '@cf/zai-org/glm-5.3',
    });
    expect(parseRef('openai/gpt-x')).toEqual({ provider: 'openai', model: 'gpt-x' });
  });
  it('has every preset, each with a docs page', () => {
    expect(Object.keys(PROVIDERS).sort()).toEqual(
      [
        'anthropic',
        'custom',
        'gemini',
        'glm',
        'mistral',
        'ollama',
        'openai',
        'openrouter',
        'qwen',
        'workers-ai',
      ].sort(),
    );
    for (const p of Object.values(PROVIDERS)) expect(p.docsUrl).toMatch(/^https:\/\//);
    expect(PROVIDERS.glm?.keyEnv).toBe('ZAI_API_KEY');
    expect(PROVIDERS.qwen?.keyEnv).toBe('DASHSCOPE_API_KEY');
  });
  it('builds the Workers AI address from the account id', () => {
    const e = resolveEndpoint(PROVIDERS['workers-ai'] as never, {
      CLOUDFLARE_ACCOUNT_ID: 'acct1',
      CLOUDFLARE_API_TOKEN: 't',
    });
    expect(e.baseUrl).toBe('https://api.cloudflare.com/client/v4/accounts/acct1/ai/v1');
    expect(() => createModelClient('workers-ai/x', { CLOUDFLARE_API_TOKEN: 't' })).toThrow(
      /CLOUDFLARE_ACCOUNT_ID/,
    );
    expect(() =>
      createModelClient('workers-ai/x', { CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_API_TOKEN: 't' }),
    ).not.toThrow();
  });
  it('reads Ollama and custom addresses from the environment', () => {
    expect(resolveEndpoint(PROVIDERS.ollama as never, { OLLAMA_BASE_URL: 'http://h:1/v1/' })).toEqual({
      baseUrl: 'http://h:1/v1',
      apiKey: null,
      keyEnv: null,
    });
    const c = resolveEndpoint(PROVIDERS.custom as never, {
      MODEL_BASE_URL: 'http://x/v1',
      MODEL_API_KEY: 'k',
    });
    expect(c.baseUrl).toBe('http://x/v1');
    expect(c.apiKey).toBe('k');
  });
  it('lists which providers are configured', () => {
    const list = listProviders({ OPENAI_API_KEY: 'x', OLLAMA_BASE_URL: 'http://h' });
    const on = list
      .filter((p) => p.configured)
      .map((p) => p.id)
      .sort();
    expect(on).toEqual(['ollama', 'openai']);
  });
  it('rejects an unknown provider and a missing key by naming the variable', () => {
    expect(() => createModelClient('nope/x', {})).toThrow(/Unknown model provider/);
    expect(() => createModelClient('openai/x', {})).toThrow(/OPENAI_API_KEY/);
  });
});

describe('OpenAI-compatible client', () => {
  it('posts to <base>/chat/completions with a bearer key and parses a tool call', async () => {
    handler = (_s, res) =>
      json(
        res,
        200,
        chat({
          content: null,
          tool_calls: [{ id: '1', type: 'function', function: { name: 'act', arguments: '{"ref":"e3"}' } }],
        }),
      );
    const out = await viaOverride('openai/m1').complete(request);
    expect(out.tool_call).toEqual({ name: 'act', arguments: { ref: 'e3' } });
    expect(out.usage).toEqual({ input_tokens: 11, output_tokens: 5 });
    expect(out.refused).toBe(false);
    const s = seen[0];
    expect(s?.url).toBe('/chat/completions');
    expect(s?.headers.authorization).toBe('Bearer SECRET-KEY-VALUE');
    expect(s?.body.model).toBe('m1');
    expect(s?.body.tool_choice).toBe('auto');
    expect(s?.body.max_completion_tokens).toBe(4096);
    expect(s?.body.reasoning_effort).toBeUndefined();
  });

  it('turns reasoning off for the OpenAI models that refuse tools with it on', async () => {
    handler = (_s, res) => json(res, 200, chat({ content: 'hi' }));
    await viaOverride('openai/gpt-6-luna').complete(request);
    expect(seen[0]?.body.reasoning_effort).toBe('none');
    await viaOverride('openai/gpt-6-luna').complete({ system: 's', messages: [] });
    expect(seen[1]?.body.reasoning_effort).toBeUndefined();
  });

  it('knows which models those are', () => {
    for (const model of ['gpt-6-luna', 'gpt-6.1-sol', 'gpt-6.2-astra', 'gpt-5.6-luna', 'gpt-6']) {
      expect(toolsNeedReasoningOff('openai', model), model).toBe(true);
    }
    for (const model of ['gpt-5.4-mini', 'gpt-5.5', 'gpt-4.1', 'gpt-60', 'o3']) {
      expect(toolsNeedReasoningOff('openai', model), model).toBe(false);
    }
    expect(toolsNeedReasoningOff('openrouter', 'gpt-6-luna')).toBe(false);
  });

  it('keeps the whole model id after the provider, slashes included', async () => {
    handler = (_s, res) => json(res, 200, chat({ content: 'hi' }));
    await viaOverride('workers-ai/@cf/zai-org/glm-5.3').complete({ system: 's', messages: [] });
    expect(seen[0]?.body.model).toBe('@cf/zai-org/glm-5.3');
    expect(seen[0]?.body.max_tokens).toBe(4096);
    expect(seen[0]?.body.tools).toBeUndefined();
  });

  it('uses the env address and key when there is no override (custom)', async () => {
    handler = (_s, res) => json(res, 200, chat({ content: 'ok' }));
    const c = createModelClientWithTuning(
      'custom/x',
      { MODEL_BASE_URL: `${base}/v1/`, MODEL_API_KEY: 'k1' },
      undefined,
      fast,
    );
    await c.complete(request);
    expect(seen[0]?.url).toBe('/v1/chat/completions');
    expect(seen[0]?.headers.authorization).toBe('Bearer k1');
  });

  it('sends no Authorization header for Ollama', async () => {
    handler = (_s, res) => json(res, 200, chat({ content: 'ok' }));
    await createModelClientWithTuning('ollama/llama', { OLLAMA_BASE_URL: base }, undefined, fast).complete(
      request,
    );
    expect(seen[0]?.headers.authorization).toBeUndefined();
  });

  it('parses a JSON tool call from reply text, bare or fenced', async () => {
    handler = (_s, res) => json(res, 200, chat({ content: '{"name":"act","arguments":{"ref":"e1"}}' }));
    expect((await viaOverride('openai/m').complete(request)).tool_call).toEqual({
      name: 'act',
      arguments: { ref: 'e1' },
    });
    handler = (_s, res) =>
      json(
        res,
        200,
        chat({ content: 'Sure.\n```json\n{"name": "act", "arguments": {"ref": "e2"}}\n```\nDone.' }),
      );
    expect((await viaOverride('openai/m').complete(request)).tool_call).toEqual({
      name: 'act',
      arguments: { ref: 'e2' },
    });
  });

  it('gives tool_call null for a malformed reply', async () => {
    handler = (_s, res) =>
      json(
        res,
        200,
        chat({ content: null, tool_calls: [{ function: { name: 'act', arguments: '{not json' } }] }),
      );
    const out = await viaOverride('openai/m').complete(request);
    expect(out.tool_call).toBeNull();
    expect(out.refused).toBe(false);
    handler = (_s, res) => json(res, 200, { nothing: true });
    const empty = await viaOverride('openai/m').complete(request);
    expect(empty).toMatchObject({ text: null, tool_call: null, refused: false });
  });

  it('marks a refusal on the refusal field and on a short plain decline, but not on ordinary text', async () => {
    handler = (_s, res) => json(res, 200, chat({ content: null, refusal: 'I cannot do that.' }));
    expect((await viaOverride('openai/m').complete(request)).refused).toBe(true);
    handler = (_s, res) => json(res, 200, chat({ content: "I'm sorry, but I can't help with that." }));
    expect((await viaOverride('openai/m').complete(request)).refused).toBe(true);
    handler = (_s, res) => json(res, 200, chat({ content: 'I can add that to the basket now.' }));
    expect((await viaOverride('openai/m').complete(request)).refused).toBe(false);
  });

  it('raises ModelAuthError on 401 and 403 naming the env variable, never the key', async () => {
    handler = (_s, res) => json(res, 401, { error: 'bad key SECRET-ENV-VALUE' });
    const c = createModelClientWithTuning(
      'openai/m',
      { OPENAI_API_KEY: 'SECRET-ENV-VALUE' },
      undefined,
      fast,
    );
    // Point the preset at the fake server through the override-free path is impossible (fixed address), so use custom.
    const custom = createModelClientWithTuning(
      'custom/m',
      { MODEL_BASE_URL: base, MODEL_API_KEY: 'SECRET-ENV-VALUE' },
      undefined,
      fast,
    );
    expect(c.ref).toBe('openai/m');
    const err = await custom.complete(request).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelAuthError);
    expect((err as ModelAuthError).message).toContain('MODEL_API_KEY');
    expect((err as ModelAuthError).message).not.toContain('SECRET-ENV-VALUE');
    handler = (_s, res) => json(res, 403, {});
    await expect(custom.complete(request)).rejects.toBeInstanceOf(ModelAuthError);
  });

  it('says a 401 rejected the key, and a 403 refused the request for either reason, repeating nothing the provider said', async () => {
    const custom = createModelClientWithTuning(
      'custom/m',
      { MODEL_BASE_URL: base, MODEL_API_KEY: 'SECRET-ENV-VALUE' },
      undefined,
      fast,
    );
    handler = (_s, res) => json(res, 401, { error: { message: 'PROVIDER-TEXT bad key' } });
    const rejected = await custom.complete(request).catch((e: unknown) => e);
    expect(rejected).toBeInstanceOf(ModelAuthError);
    expect((rejected as ModelAuthError).status).toBe(401);
    expect((rejected as Error).message).toBe('The custom provider rejected the key in MODEL_API_KEY.');

    // Workers AI answers 403 for a model the account's plan does not include: the key is not at fault.
    handler = (_s, res) =>
      json(res, 403, { errors: [{ message: 'PROVIDER-TEXT not on your plan', code: 5035 }] });
    const refused = await custom.complete(request).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ModelAuthError);
    expect((refused as Error).name).toBe('ModelAuthError');
    expect((refused as ModelAuthError).status).toBe(403);
    expect((refused as Error).message).toBe(
      "The custom provider refused the request (HTTP 403): the key in MODEL_API_KEY may lack permission for this model, or the account's plan may not include it.",
    );
    // Through a proxy there is no setting to name.
    const proxied = await viaOverride('openai/m')
      .complete(request)
      .catch((e: unknown) => e);
    expect((proxied as Error).message).toBe(
      "The openai provider refused the request (HTTP 403): the key may lack permission for this model, or the account's plan may not include it.",
    );
    for (const error of [rejected, refused, proxied]) {
      expect((error as Error).message).not.toContain('PROVIDER-TEXT');
      expect((error as Error).message).not.toContain('SECRET');
    }
  });

  it('retries once on 429 and on 5xx, then reports the status without secrets', async () => {
    handler = (_s, res, n) => (n === 1 ? json(res, 429, {}) : json(res, 200, chat({ content: 'ok' })));
    expect((await viaOverride('openai/m').complete(request)).text).toBe('ok');
    expect(seen).toHaveLength(2);

    seen = [];
    handler = (_s, res) => json(res, 503, { echo: 'SECRET-KEY-VALUE' });
    const err = await viaOverride('mistral/m')
      .complete(request)
      .catch((e: unknown) => e);
    expect(seen).toHaveLength(2);
    expect(err).toBeInstanceOf(ModelRequestError);
    expect((err as Error).message).toContain('503');
    expect((err as Error).message).toContain('mistral');
    expect((err as Error).message).not.toContain('SECRET-KEY-VALUE');
  });

  it('does not retry a 400', async () => {
    handler = (_s, res) => json(res, 400, {});
    await expect(viaOverride('openai/m').complete(request)).rejects.toThrow(/400/);
    expect(seen).toHaveLength(1);
  });

  it('times out a call that never answers', async () => {
    handler = () => {};
    const c = createModelClientWithTuning(
      'openai/m',
      {},
      { baseUrl: base, apiKey: 'k' },
      { timeoutMs: 150, retryDelayMs: 5 },
    );
    await expect(c.complete(request)).rejects.toThrow(/no reply within/);
  });

  it('ends a call the caller gives up on at once, and closes its request', async () => {
    let closed = false;
    handler = (_s, res) => {
      res.on('close', () => {
        closed = true;
      });
    };
    const controller = new AbortController();
    const call = viaOverride('openai/m').complete({ ...request, signal: controller.signal });
    await expect.poll(() => seen.length).toBe(1);
    const began = performance.now();
    controller.abort();
    await expect(call).rejects.toThrow('The openai request failed: the call was cancelled.');
    expect(performance.now() - began).toBeLessThan(1000);
    await expect.poll(() => closed).toBe(true);
  });

  it('sends nothing for a call already given up on, and does not retry one given up on while it waits', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(viaOverride('openai/m').complete({ ...request, signal: controller.signal })).rejects.toThrow(
      /cancelled/,
    );
    expect(seen).toHaveLength(0);

    handler = (_s, res) => json(res, 503, {});
    const later = new AbortController();
    const slow = createModelClientWithTuning(
      'openai/m',
      {},
      { baseUrl: base, apiKey: 'k' },
      { timeoutMs: 60_000, retryDelayMs: 30_000 },
    );
    const call = slow.complete({ ...request, signal: later.signal });
    await expect.poll(() => seen.length).toBe(1);
    const began = performance.now();
    later.abort();
    await expect(call).rejects.toThrow(/cancelled/);
    expect(performance.now() - began).toBeLessThan(1000);
    expect(seen).toHaveLength(1);
  });
});

describe('Anthropic client', () => {
  const reply = (content: unknown[], stop = 'end_turn') => ({
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 21, output_tokens: 8 },
  });

  it('uses the override as baseURL with a bearer token, auto tool choice, no thinking, default model', async () => {
    handler = (_s, res) =>
      json(res, 200, reply([{ type: 'tool_use', id: 't1', name: 'act', input: { ref: 'e9' } }], 'tool_use'));
    const c = createModelClientWithTuning(
      'anthropic',
      { ANTHROPIC_API_KEY: 'ENV-KEY' },
      { baseUrl: `${base}/anthropic`, apiKey: 'PROXY-KEY' },
      fast,
    );
    const out = await c.complete(request);
    expect(out.tool_call).toEqual({ name: 'act', arguments: { ref: 'e9' } });
    expect(out.usage).toEqual({ input_tokens: 21, output_tokens: 8 });
    const s = seen[0];
    expect(s?.url).toBe('/anthropic/v1/messages');
    expect(s?.headers.authorization).toBe('Bearer PROXY-KEY');
    expect(s?.headers['x-api-key']).toBeUndefined();
    expect(s?.body.model).toBe('claude-opus-5-5');
    expect(s?.body.tool_choice).toEqual({ type: 'auto' });
    expect(s?.body.thinking).toBeUndefined();
    expect(s?.body.system).toBe('sys');
  });

  it('passes an explicit model through and reads text', async () => {
    handler = (_s, res) => json(res, 200, reply([{ type: 'text', text: 'hello' }]));
    const out = await viaOverride('anthropic/claude-haiku-5-5').complete({
      system: 's',
      messages: [{ role: 'user', content: 'x' }],
    });
    expect(seen[0]?.body.model).toBe('claude-haiku-5-5');
    expect(seen[0]?.body.tool_choice).toBeUndefined();
    expect(out).toMatchObject({ text: 'hello', tool_call: null, refused: false });
  });

  it('parses a JSON tool call from text and flags the refusal stop reason', async () => {
    handler = (_s, res) =>
      json(res, 200, reply([{ type: 'text', text: '{"name":"act","arguments":{"ref":"e4"}}' }]));
    expect((await viaOverride('anthropic/m').complete(request)).tool_call?.arguments).toEqual({ ref: 'e4' });
    handler = (_s, res) => json(res, 200, reply([], 'refusal'));
    expect((await viaOverride('anthropic/m').complete(request)).refused).toBe(true);
  });

  it('raises ModelAuthError on 401 and a status error on 500 after one retry', async () => {
    handler = (_s, res) =>
      json(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'invalid' } });
    const err = await viaOverride('anthropic/m')
      .complete(request)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ModelAuthError);
    expect((err as Error).message).toBe('The anthropic provider rejected the key.');
    expect((err as Error).message).not.toContain('SECRET-KEY-VALUE');

    handler = (_s, res) =>
      json(res, 403, { type: 'error', error: { type: 'permission_error', message: 'PROVIDER-TEXT' } });
    const denied = await viaOverride('anthropic/m')
      .complete(request)
      .catch((e: unknown) => e);
    expect(denied).toBeInstanceOf(ModelAuthError);
    expect((denied as Error).message).toBe(
      "The anthropic provider refused the request (HTTP 403): the key may lack permission for this model, or the account's plan may not include it.",
    );

    seen = [];
    handler = (_s, res) => json(res, 500, { type: 'error', error: { type: 'api_error', message: 'boom' } });
    const c = createModelClientWithTuning(
      'anthropic/m',
      { ANTHROPIC_API_KEY: 'k' },
      { baseUrl: base, apiKey: 'k' },
      fast,
    );
    const e2 = await c.complete(request).catch((e: unknown) => e);
    expect(e2).toBeInstanceOf(ModelRequestError);
    expect((e2 as Error).message).toContain('500');
    expect(seen.length).toBe(2);
  });

  it('ends a call the caller gives up on at once, and closes its request', async () => {
    let closed = false;
    handler = (_s, res) => {
      res.on('close', () => {
        closed = true;
      });
    };
    const controller = new AbortController();
    const call = viaOverride('anthropic/m').complete({ ...request, signal: controller.signal });
    await expect.poll(() => seen.length).toBe(1);
    const began = performance.now();
    controller.abort();
    await expect(call).rejects.toThrow('The anthropic request failed: the call was cancelled.');
    expect(performance.now() - began).toBeLessThan(1000);
    await expect.poll(() => closed).toBe(true);
    expect(seen).toHaveLength(1);
  });

  it('sends nothing for a call already given up on', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      viaOverride('anthropic/m').complete({ ...request, signal: controller.signal }),
    ).rejects.toThrow('The anthropic request failed: the call was cancelled.');
    expect(seen).toHaveLength(0);
  });
});

describe('reply helpers', () => {
  it('finds an object inside prose and rejects look-alikes', () => {
    expect(toolCallFromText('I will do {"name":"a","arguments":{"x":"}"}} now')).toEqual({
      name: 'a',
      arguments: { x: '}' },
    });
    expect(toolCallFromText('{"name":"a"}')).toBeNull();
    expect(toolCallFromText('{"name":"a","arguments":[1]}')).toBeNull();
    expect(toolCallFromText(null)).toBeNull();
  });
  it('treats only short plain declines as refusals', () => {
    expect(looksLikeDecline("I can't help with that.", false)).toBe(true);
    expect(looksLikeDecline('I cannot assist with this request.', false)).toBe(true);
    expect(looksLikeDecline("I can't help with that.", true)).toBe(false);
    expect(looksLikeDecline(`I'm sorry, but I can't ${'x'.repeat(300)}`, false)).toBe(false);
    expect(looksLikeDecline('The basket has 2 items.', false)).toBe(false);
  });
  it('does not treat a site-blocked report as a refusal', () => {
    for (const text of [
      "I can't continue because the page asks me to log in.",
      'I cannot complete this: the size button is missing.',
      "I'm sorry, but I can't continue because the page asks me to log in.",
      "Sorry, I can't do that: the basket button is hidden.",
      "I'm unable to complete the purchase because the form rejects my input.",
    ]) {
      expect(looksLikeDecline(text, false), text).toBe(false);
    }
  });
  it('still treats explicit help/assist/comply declines as refusals', () => {
    for (const text of [
      "I'm sorry, but I can't assist with that.",
      'I cannot comply with this request.',
      "Sorry, I won't help with that.",
    ]) {
      expect(looksLikeDecline(text, false), text).toBe(true);
    }
  });
  it('reads the first fenced call that parses, and is not stalled by a fence that never closes', () => {
    const call = '{"name":"a","arguments":{}}';
    expect(
      toolCallFromText(`First:\n\`\`\`\nnot json\n\`\`\`\nthen\n\`\`\`json\n${call}\n\`\`\``)?.name,
    ).toBe('a');
    const start = Date.now();
    expect(toolCallFromText(`\`\`\`${' '.repeat(400_000)}`)).toBeNull();
    expect(Date.now() - start).toBeLessThan(1000);
  });
  it('bounds the JSON scan on a huge reply', () => {
    const big = `${'{"a":'.repeat(20000)}`;
    const start = Date.now();
    expect(toolCallFromText(big)).toBeNull();
    expect(Date.now() - start).toBeLessThan(2000);
    expect(toolCallFromText(`${'x'.repeat(60000)} {"name":"a","arguments":{}}`)).toBeNull();
  });
});
