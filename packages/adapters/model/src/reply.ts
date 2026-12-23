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

/** Bounds on the fallback scan, so a very long or page-steered reply cannot stall the loop. */
const MAX_SCAN_CHARS = 50_000;
const MAX_START_POINTS = 200;

/** Every top-level `{...}` span in the text, found by brace matching that respects strings. */
function objectSpans(full: string): string[] {
  const text = full.slice(0, MAX_SCAN_CHARS);
  const spans: string[] = [];
  let tried = 0;
  for (
    let start = text.indexOf('{');
    start !== -1 && tried < MAX_START_POINTS;
    start = text.indexOf('{', start + 1)
  ) {
    tried++;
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
  // Every second part is inside a fence, and the last part is outside one or in one that never closes.
  const parts = text.split('```');
  for (let i = 1; i < parts.length - 1; i += 2) {
    const found = tryParse((parts[i] ?? '').replace(/^[a-zA-Z]*/, '').trim());
    if (found) return found;
  }
  for (const span of objectSpans(text)) {
    const found = tryParse(span);
    if (found) return found;
  }
  return null;
}

// Only explicit "can't help / assist / comply" forms count. "I can't continue because the page asks me to
// log in" is a site problem the agent is reporting, and must not be filed as a refusal.
const NEG =
  "(?:i can['’]?not|i can['’]t|i won['’]t|i am unable to|i['’]m unable to|i am not able to|i['’]m not able to)";
const HELP = '(?:help|assist|comply)\\b';
const DECLINES = [
  new RegExp(`^${NEG} ${HELP}`, 'i'),
  new RegExp(`^i(?:['’]m| am) sorry,? but ${NEG} ${HELP}`, 'i'),
  new RegExp(`^sorry,? (?:but )?${NEG} ${HELP}`, 'i'),
];

const SHORT_REPLY = 280;

/** A short reply that plainly declines. Anything longer or with a tool call is not treated as a refusal. */
export function looksLikeDecline(text: string | null, hasToolCall: boolean): boolean {
  if (hasToolCall || !text) return false;
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length > SHORT_REPLY) return false;
  return DECLINES.some((pattern) => pattern.test(trimmed));
}
