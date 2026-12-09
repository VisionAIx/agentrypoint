import type { ModelClient, ModelRequest, ModelResponse } from '@agentrypoint/spec';
import { type Endpoint, ModelAuthError, ModelRequestError } from './providers.ts';
import { looksLikeDecline, toolCallFromText } from './reply.ts';

export interface Tuning {
  timeoutMs: number;
  retryDelayMs: number;
}

export const DEFAULT_TUNING: Tuning = { timeoutMs: 60_000, retryDelayMs: 1_000 };

const DEFAULT_MAX_TOKENS = 4096;

/** Wait `ms`, or less if `signal` ends the call first. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** The reason a call the caller ended gives. */
const CANCELLED = 'the call was cancelled';

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * OpenAI's GPT-6 and GPT-5.6 models answer 400 to function tools on /chat/completions unless
 * reasoning is off ("Function tools with reasoning_effort are not supported … set reasoning_effort
 * to 'none'"). Older OpenAI models do not need it, and those without reasoning refuse the field,
 * so it is sent to these only. The model proxy (agentrypoint-cloud) holds the same rule.
 */
export function toolsNeedReasoningOff(provider: string, model: string): boolean {
  return provider === 'openai' && /^gpt-(?:6|5\.6)(?:[.-]|$)/.test(model);
}

function buildBody(model: string, provider: string, req: ModelRequest): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    messages: [{ role: 'system', content: req.system }, ...req.messages],
  };
  // OpenAI's current models reject `max_tokens`; the other providers still expect it.
  body[provider === 'openai' ? 'max_completion_tokens' : 'max_tokens'] = req.max_tokens ?? DEFAULT_MAX_TOKENS;
  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    body.tool_choice = 'auto';
    if (toolsNeedReasoningOff(provider, model)) body.reasoning_effort = 'none';
  }
  return body;
}

export function parseOpenAiReply(json: unknown): ModelResponse {
  const root = asRecord(json);
  const choice = asRecord(Array.isArray(root.choices) ? root.choices[0] : undefined);
  const message = asRecord(choice.message);
  const text = typeof message.content === 'string' && message.content.trim() !== '' ? message.content : null;
  const usage = asRecord(root.usage);

  let toolCall: ModelResponse['tool_call'] = null;
  const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const first = asRecord(calls[0]);
  const fn = asRecord(first.function);
  if (typeof fn.name === 'string' && fn.name !== '') {
    const raw = fn.arguments;
    let args: unknown = raw;
    if (typeof raw === 'string') {
      try {
        args = raw.trim() === '' ? {} : JSON.parse(raw);
      } catch {
        args = null;
      }
    }
    if (typeof args === 'object' && args !== null && !Array.isArray(args)) {
      toolCall = { name: fn.name, arguments: args as Record<string, unknown> };
    }
  }
  if (!toolCall) toolCall = toolCallFromText(text);

  const explicitRefusal = typeof message.refusal === 'string' && message.refusal.trim() !== '';
  return {
    text,
    tool_call: toolCall,
    usage: {
      input_tokens: Number(usage.prompt_tokens ?? 0) || 0,
      output_tokens: Number(usage.completion_tokens ?? 0) || 0,
    },
    refused: explicitRefusal || looksLikeDecline(text, toolCall !== null),
  };
}

export function createOpenAiClient(
  ref: string,
  provider: string,
  model: string,
  endpoint: Endpoint,
  tuning: Tuning,
): ModelClient {
  const url = `${endpoint.baseUrl}/chat/completions`;

  async function attempt(req: ModelRequest): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (endpoint.apiKey) headers.authorization = `Bearer ${endpoint.apiKey}`;
    const timeout = AbortSignal.timeout(tuning.timeoutMs);
    try {
      return await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(buildBody(model, provider, req)),
        // The caller's signal ends the request as well as the time limit does.
        signal: req.signal ? AbortSignal.any([req.signal, timeout]) : timeout,
      });
    } catch (error) {
      if (req.signal?.aborted) throw new ModelRequestError(provider, null, CANCELLED);
      const timedOut =
        error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new ModelRequestError(
        provider,
        null,
        timedOut ? `no reply within ${Math.round(tuning.timeoutMs / 1000)} seconds` : 'the connection failed',
      );
    }
  }

  return {
    ref,
    async complete(req: ModelRequest): Promise<ModelResponse> {
      let res = await attempt(req);
      if (res.status === 429 || res.status >= 500) {
        await res.body?.cancel();
        await sleep(tuning.retryDelayMs, req.signal);
        res = await attempt(req);
      }
      if (res.status === 401 || res.status === 403) {
        await res.body?.cancel();
        throw new ModelAuthError(provider, endpoint.keyEnv, res.status === 403 ? 403 : 401);
      }
      if (!res.ok) {
        await res.body?.cancel();
        throw new ModelRequestError(provider, res.status);
      }
      let json: unknown;
      try {
        json = await res.json();
      } catch {
        if (req.signal?.aborted) throw new ModelRequestError(provider, null, CANCELLED);
        throw new ModelRequestError(provider, res.status, 'the reply was not JSON');
      }
      return parseOpenAiReply(json);
    },
  };
}
