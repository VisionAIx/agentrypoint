/**
 * The tools the model may call: exactly one per `AgentAction` type, and nothing else.
 * The generic harness offers browser actions only: no shell, no files.
 */
import type { AgentAction, ToolDef } from '@agentrypoint/spec';

const REF = {
  type: 'string',
  description:
    'The reference of an element on the current page, as shown in square brackets, for example e12.',
};

export const ACTION_TOOLS: ToolDef[] = [
  {
    name: 'click',
    description: 'Click an element on the current page.',
    parameters: { type: 'object', properties: { ref: REF }, required: ['ref'] },
  },
  {
    name: 'type',
    description:
      'Replace the contents of a text field with the given text. Set submit to press Enter afterwards.',
    parameters: {
      type: 'object',
      properties: {
        ref: REF,
        text: { type: 'string', description: 'The text to enter.' },
        submit: { type: 'boolean', description: 'Press Enter after typing.' },
      },
      required: ['ref', 'text'],
    },
  },
  {
    name: 'select',
    description: 'Choose an option in a dropdown, by the option text shown.',
    parameters: {
      type: 'object',
      properties: { ref: REF, value: { type: 'string', description: 'The option to choose, as shown.' } },
      required: ['ref', 'value'],
    },
  },
  {
    name: 'scroll',
    description: 'Scroll the page up or down by most of a screen.',
    parameters: {
      type: 'object',
      properties: { direction: { type: 'string', enum: ['up', 'down'] } },
      required: ['direction'],
    },
  },
  {
    name: 'goto',
    description: 'Go to an address on the site being tested. Addresses on other sites are refused.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'An absolute address, or a path on the current site.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'back',
    description: 'Go back to the previous page.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'wait',
    description: 'Wait for the page to change, for up to ten seconds.',
    parameters: {
      type: 'object',
      properties: { seconds: { type: 'number', description: 'How long to wait, from 0 to 10.' } },
      required: ['seconds'],
    },
  },
  {
    name: 'finish',
    description: 'End the task. Say whether the goal was reached and describe the end state in a sentence.',
    parameters: {
      type: 'object',
      properties: {
        success: { type: 'boolean', description: 'True only if the goal was reached.' },
        message: { type: 'string', description: 'One sentence on the end state.' },
      },
      required: ['success', 'message'],
    },
  },
  {
    name: 'give_up',
    description: 'Stop because the goal cannot be reached. Give the reason in a sentence.',
    parameters: {
      type: 'object',
      properties: { reason: { type: 'string', description: 'Why the goal cannot be reached.' } },
      required: ['reason'],
    },
  },
];

const TOOL_NAMES = new Set(ACTION_TOOLS.map((tool) => tool.name));
const MAX_WAIT_SECONDS = 10;
const MAX_TEXT = 2000;

export type ParsedAction = { ok: true; action: AgentAction } | { ok: false; problem: string };

/** `e12`, however the model wrote it: `[e12]`, `E12`, `12` or the number 12. Null if it is none of those. */
function asRef(value: unknown): string | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return `e${value}`;
  if (typeof value !== 'string') return null;
  const match = /^\[?\s*e?(\d{1,6})\s*\]?$/i.exec(value.trim());
  return match ? `e${match[1]}` : null;
}

function asText(value: unknown): string | null {
  if (typeof value === 'string') return value.slice(0, MAX_TEXT);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function asBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)))
    return Number(value);
  return null;
}

const fail = (problem: string): ParsedAction => ({ ok: false, problem });

/** Turn a model's tool call into an action, or say exactly what is wrong with it. */
export function parseAction(call: { name: string; arguments: Record<string, unknown> } | null): ParsedAction {
  if (!call) return fail('There was no tool call in the reply.');
  const name = call.name.trim().toLowerCase().replace(/-/g, '_');
  if (!TOOL_NAMES.has(name)) {
    return fail(`Unknown tool "${call.name.trim()}". The tools are: ${[...TOOL_NAMES].join(', ')}.`);
  }
  const args = call.arguments ?? {};
  const needRef = (): string | null => asRef(args.ref);
  const badRef = 'The "ref" argument must be an element reference from the current page, such as e12.';

  switch (name) {
    case 'click': {
      const ref = needRef();
      return ref ? { ok: true, action: { type: 'click', ref } } : fail(badRef);
    }
    case 'type': {
      const ref = needRef();
      if (!ref) return fail(badRef);
      const text = asText(args.text);
      if (text === null) return fail('The "text" argument must be a string.');
      const action: AgentAction = { type: 'type', ref, text };
      if (asBoolean(args.submit) === true) action.submit = true;
      return { ok: true, action };
    }
    case 'select': {
      const ref = needRef();
      if (!ref) return fail(badRef);
      const value = asText(args.value);
      if (value === null || value === '') return fail('The "value" argument must be the option to choose.');
      return { ok: true, action: { type: 'select', ref, value } };
    }
    case 'scroll': {
      const direction = typeof args.direction === 'string' ? args.direction.trim().toLowerCase() : '';
      if (direction !== 'up' && direction !== 'down')
        return fail('The "direction" argument must be "up" or "down".');
      return { ok: true, action: { type: 'scroll', direction } };
    }
    case 'goto': {
      const url = asText(args.url)?.trim() ?? '';
      if (url === '') return fail('The "url" argument must be an address.');
      return { ok: true, action: { type: 'goto', url } };
    }
    case 'back':
      return { ok: true, action: { type: 'back' } };
    case 'wait': {
      const seconds = asNumber(args.seconds) ?? 1;
      return {
        ok: true,
        action: { type: 'wait', seconds: Math.min(Math.max(seconds, 0), MAX_WAIT_SECONDS) },
      };
    }
    case 'finish': {
      const success = asBoolean(args.success);
      if (success === null) return fail('The "success" argument must be true or false.');
      return { ok: true, action: { type: 'finish', success, message: asText(args.message) ?? '' } };
    }
    default:
      return { ok: true, action: { type: 'give_up', reason: asText(args.reason) ?? '' } };
  }
}

/** One short line describing an action, for the history shown to the model and for notes. */
export function describeAction(
  action: AgentAction,
  target?: { ref: string; role: string; name: string },
): string {
  const element = target ? `${target.role} "${target.name}"` : 'ref' in action ? action.ref : '';
  switch (action.type) {
    case 'click':
      return `click ${element}`;
    case 'type':
      return `type "${action.text}" into ${element}${action.submit ? ' and press Enter' : ''}`;
    case 'select':
      return `select "${action.value}" in ${element}`;
    case 'scroll':
      return `scroll ${action.direction}`;
    case 'goto':
      return `go to ${action.url}`;
    case 'back':
      return 'go back';
    case 'wait':
      return `wait ${action.seconds} seconds`;
    case 'finish':
      return `finish (${action.success ? 'success' : 'not successful'}): ${action.message}`;
    default:
      return `give up: ${action.reason}`;
  }
}
