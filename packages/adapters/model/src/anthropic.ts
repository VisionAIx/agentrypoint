import type { ModelClient, ModelRequest, ModelResponse } from '@agentrypoint/spec';
import Anthropic from '@anthropic-ai/sdk';
import type { Tuning } from './openai.ts';
import { type Endpoint, ModelAuthError, ModelRequestError } from './providers.ts';
import { looksLikeDecline, toolCallFromText } from './reply.ts';

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';
const DEFAULT_MAX_TOKENS = 4096;

export function createAnthropicClient(
  ref: string,
  model: string,
  endpoint: Endpoint,
  viaOverride: boolean,
  tuning: Tuning,
): ModelClient {
  // With an override the key is sent as `Authorization: Bearer` (authToken), not as `x-api-key`.
  const client = viaOverride
    ? new Anthropic({
        baseURL: endpoint.baseUrl,
        authToken: endpoint.apiKey,
        apiKey: null,
        maxRetries: 1,
        timeout: tuning.timeoutMs,
      })
    : new Anthropic({ apiKey: endpoint.apiKey, maxRetries: 1, timeout: tuning.timeoutMs });

  return {
    ref,
    async complete(req: ModelRequest): Promise<ModelResponse> {
      try {
        const message = await client.messages.create(
          {
            model,
            max_tokens: req.max_tokens ?? DEFAULT_MAX_TOKENS,
            system: req.system,
            messages: req.messages,
            ...(req.tools && req.tools.length > 0
              ? {
                  tools: req.tools.map((t) => ({
                    name: t.name,
                    description: t.description,
                    input_schema: { type: 'object' as const, ...(t.parameters as Record<string, unknown>) },
                  })),
                  tool_choice: { type: 'auto' as const },
                }
              : {}),
          },
          // The caller's signal ends the request, as the client's own time limit does.
          req.signal ? { signal: req.signal } : undefined,
        );

        let text = '';
        let toolCall: ModelResponse['tool_call'] = null;
        for (const block of message.content) {
          if (block.type === 'text') text += block.text;
          else if (block.type === 'tool_use' && !toolCall) {
            const input = block.input;
            toolCall = {
              name: block.name,
              arguments:
                typeof input === 'object' && input !== null && !Array.isArray(input)
                  ? (input as Record<string, unknown>)
                  : {},
            };
          }
        }
        const finalText = text.trim() === '' ? null : text;
        if (!toolCall) toolCall = toolCallFromText(finalText);
        return {
          text: finalText,
          tool_call: toolCall,
          usage: { input_tokens: message.usage.input_tokens, output_tokens: message.usage.output_tokens },
          refused: message.stop_reason === 'refusal' || looksLikeDecline(finalText, toolCall !== null),
        };
      } catch (error) {
        if (req.signal?.aborted || error instanceof Anthropic.APIUserAbortError) {
          throw new ModelRequestError('anthropic', null, 'the call was cancelled');
        }
        if (
          error instanceof Anthropic.AuthenticationError ||
          error instanceof Anthropic.PermissionDeniedError
        ) {
          throw new ModelAuthError(
            'anthropic',
            endpoint.keyEnv,
            error instanceof Anthropic.PermissionDeniedError ? 403 : 401,
          );
        }
        if (error instanceof Anthropic.APIConnectionTimeoutError) {
          throw new ModelRequestError(
            'anthropic',
            null,
            `no reply within ${Math.round(tuning.timeoutMs / 1000)} seconds`,
          );
        }
        if (error instanceof Anthropic.APIConnectionError) {
          throw new ModelRequestError('anthropic', null, 'the connection failed');
        }
        if (error instanceof Anthropic.APIError) {
          throw new ModelRequestError('anthropic', typeof error.status === 'number' ? error.status : null);
        }
        throw error;
      }
    },
  };
}
