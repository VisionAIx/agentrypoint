import type { AgentAction } from '@agentrypoint/spec';
import { describe, expect, test } from 'vitest';
import { ACTION_TOOLS, describeAction, parseAction } from './tools.ts';

function parsed(name: string, args: Record<string, unknown>): AgentAction {
  const result = parseAction({ name, arguments: args });
  if (!result.ok) throw new Error(`expected an action, got: ${result.problem}`);
  return result.action;
}

function problem(call: { name: string; arguments: Record<string, unknown> } | null): string {
  const result = parseAction(call);
  if (result.ok) throw new Error('expected the call to be rejected');
  return result.problem;
}

describe('ACTION_TOOLS', () => {
  test('there is exactly one tool per action type', () => {
    expect(ACTION_TOOLS.map((tool) => tool.name).sort()).toEqual(
      ['back', 'click', 'finish', 'give_up', 'goto', 'scroll', 'select', 'type', 'wait'].sort(),
    );
  });

  test('every tool has a description and an object schema that lists its required fields', () => {
    for (const tool of ACTION_TOOLS) {
      expect(tool.description.length).toBeGreaterThan(10);
      const schema = tool.parameters as { type: string; properties: object; required: string[] };
      expect(schema.type).toBe('object');
      for (const field of schema.required) expect(Object.keys(schema.properties)).toContain(field);
    }
  });
});

describe('parseAction', () => {
  test('parses each action type', () => {
    expect(parsed('click', { ref: 'e12' })).toEqual({ type: 'click', ref: 'e12' });
    expect(parsed('type', { ref: 'e3', text: 'hello' })).toEqual({ type: 'type', ref: 'e3', text: 'hello' });
    expect(parsed('type', { ref: 'e3', text: 'hello', submit: true })).toEqual({
      type: 'type',
      ref: 'e3',
      text: 'hello',
      submit: true,
    });
    expect(parsed('select', { ref: 'e9', value: 'M' })).toEqual({ type: 'select', ref: 'e9', value: 'M' });
    expect(parsed('scroll', { direction: 'down' })).toEqual({ type: 'scroll', direction: 'down' });
    expect(parsed('goto', { url: '/cart' })).toEqual({ type: 'goto', url: '/cart' });
    expect(parsed('back', {})).toEqual({ type: 'back' });
    expect(parsed('wait', { seconds: 2 })).toEqual({ type: 'wait', seconds: 2 });
    expect(parsed('finish', { success: true, message: 'Done' })).toEqual({
      type: 'finish',
      success: true,
      message: 'Done',
    });
    expect(parsed('give_up', { reason: 'No size choice' })).toEqual({
      type: 'give_up',
      reason: 'No size choice',
    });
  });

  test('is forgiving about how a reference is written', () => {
    expect(parsed('click', { ref: '[e12]' })).toEqual({ type: 'click', ref: 'e12' });
    expect(parsed('click', { ref: ' E12 ' })).toEqual({ type: 'click', ref: 'e12' });
    expect(parsed('click', { ref: 12 })).toEqual({ type: 'click', ref: 'e12' });
    expect(parsed('click', { ref: '12' })).toEqual({ type: 'click', ref: 'e12' });
  });

  test('is forgiving about booleans and numbers sent as text', () => {
    expect(parsed('type', { ref: 'e1', text: 'x', submit: 'true' })).toMatchObject({ submit: true });
    expect(parsed('type', { ref: 'e1', text: 'x', submit: 'false' })).not.toHaveProperty('submit');
    expect(parsed('finish', { success: 'true', message: 'ok' })).toMatchObject({ success: true });
    expect(parsed('wait', { seconds: '3' })).toEqual({ type: 'wait', seconds: 3 });
    expect(parsed('select', { ref: 'e1', value: 32 })).toEqual({ type: 'select', ref: 'e1', value: '32' });
  });

  test('keeps a wait short and never negative', () => {
    expect(parsed('wait', { seconds: 600 })).toEqual({ type: 'wait', seconds: 10 });
    expect(parsed('wait', { seconds: -5 })).toEqual({ type: 'wait', seconds: 0 });
    expect(parsed('wait', {})).toEqual({ type: 'wait', seconds: 1 });
  });

  test('a finish or give-up with no words still counts', () => {
    expect(parsed('finish', { success: false })).toEqual({ type: 'finish', success: false, message: '' });
    expect(parsed('give_up', {})).toEqual({ type: 'give_up', reason: '' });
  });

  test('rejects a missing call, an unknown tool and bad arguments, saying what is wrong', () => {
    expect(problem(null)).toMatch(/no tool call/i);
    expect(problem({ name: 'run_shell', arguments: { cmd: 'ls' } })).toMatch(/unknown tool "run_shell"/i);
    expect(problem({ name: 'click', arguments: {} })).toMatch(/ref/);
    expect(problem({ name: 'click', arguments: { ref: 'the big button' } })).toMatch(/ref/);
    expect(problem({ name: 'click', arguments: { ref: { id: 1 } } })).toMatch(/ref/);
    expect(problem({ name: 'type', arguments: { ref: 'e1' } })).toMatch(/text/);
    expect(problem({ name: 'select', arguments: { ref: 'e1' } })).toMatch(/value/);
    expect(problem({ name: 'scroll', arguments: { direction: 'sideways' } })).toMatch(/direction/);
    expect(problem({ name: 'goto', arguments: { url: '' } })).toMatch(/url/);
    expect(problem({ name: 'finish', arguments: { message: 'done' } })).toMatch(/success/);
  });

  test('a tool name is matched without regard to case or surrounding space', () => {
    expect(parsed(' Click ', { ref: 'e1' })).toEqual({ type: 'click', ref: 'e1' });
    expect(parsed('give-up', { reason: 'x' })).toEqual({ type: 'give_up', reason: 'x' });
  });
});

describe('describeAction', () => {
  test('writes a short line for the history shown to the model', () => {
    expect(
      describeAction({ type: 'click', ref: 'e3' }, { ref: 'e3', role: 'link', name: 'Blue cotton t-shirt' }),
    ).toBe('click link "Blue cotton t-shirt"');
    expect(
      describeAction(
        { type: 'type', ref: 'e4', text: 'TE5 7ER' },
        { ref: 'e4', role: 'textbox', name: 'Postcode' },
      ),
    ).toBe('type "TE5 7ER" into textbox "Postcode"');
    expect(
      describeAction(
        { type: 'select', ref: 'e5', value: 'M' },
        { ref: 'e5', role: 'combobox', name: 'Size' },
      ),
    ).toBe('select "M" in combobox "Size"');
    expect(describeAction({ type: 'goto', url: '/cart' })).toBe('go to /cart');
    expect(describeAction({ type: 'click', ref: 'e99' })).toBe('click e99');
    expect(describeAction({ type: 'scroll', direction: 'down' })).toBe('scroll down');
    expect(describeAction({ type: 'finish', success: true, message: 'Done' })).toBe('finish (success): Done');
  });
});
