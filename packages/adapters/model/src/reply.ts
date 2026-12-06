import type { ModelResponse } from '@agentrypoint/spec';

type ToolCall = ModelResponse['tool_call'];

function asToolCall(value: unknown): ToolCall {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.name !== 'string' || v.name === '') return null;
  const args = v.arguments;
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null;
  return { name: v.name, arguments: args as Record<string, unknown> };
}

function tryParse(text: string): ToolCall {
  try {
    return asToolCall(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Every top-level `{...}` span in the text, found by brace matching that respects strings. */
function objectSpans(text: string): string[] {
  const spans: string[] = [];
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (ch === '\\') i++;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        spans.push(text.slice(start, i + 1));
        break;
      }
    }
  }
  return spans;
}

/**
 * The fallback for models that answer a tool request in text: find a JSON object of the form
 * `{"name": "...", "arguments": {...}}`, bare or inside a code fence.
 */
export function toolCallFromText(text: string | null): ToolCall {
  if (!text) return null;
  const whole = tryParse(text.trim());
  if (whole) return whole;
  for (const fence of text.matchAll(/```[a-zA-Z]*\s*([\s\S]*?)```/g)) {
    const found = tryParse((fence[1] ?? '').trim());
    if (found) return found;
  }
  for (const span of objectSpans(text)) {
    const found = tryParse(span);
    if (found) return found;
  }
  return null;
}

const DECLINES = [
  /^i(?:'m| am) sorry,? but i (?:can['’]?not|can['’]t|won['’]t|am unable to|['’]m unable to)\b/i,
  /^i (?:can['’]?not|can['’]t|won['’]t|am unable to|['’]m unable to) (?:help|assist|comply|do that|do this|continue|complete)\b/i,
  /^sorry,? (?:but )?i (?:can['’]?not|can['’]t|won['’]t)\b/i,
  /^i(?:'m| am) not able to (?:help|assist|comply)\b/i,
];

const SHORT_REPLY = 280;

/** A short reply that plainly declines. Anything longer or with a tool call is not treated as a refusal. */
export function looksLikeDecline(text: string | null, hasToolCall: boolean): boolean {
  if (hasToolCall || !text) return false;
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > SHORT_REPLY) return false;
  return DECLINES.some((pattern) => pattern.test(trimmed));
}
