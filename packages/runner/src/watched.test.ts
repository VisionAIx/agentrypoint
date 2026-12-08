import type { ModelClient, ModelRequest, ModelResponse } from '@agentrypoint/spec';
import { describe, expect, test } from 'vitest';
import { watched } from './watched.ts';

/** A model that answers only when told to, and ends a call when its signal says so. */
function heldModel(): { model: ModelClient; given: (AbortSignal | undefined)[] } {
  const given: (AbortSignal | undefined)[] = [];
  const model: ModelClient = {
    ref: 'test/held',
    complete(request: ModelRequest): Promise<ModelResponse> {
      given.push(request.signal);
      return new Promise((_, reject) => {
        if (request.signal?.aborted) reject(new Error('the call was cancelled'));
        request.signal?.addEventListener('abort', () => reject(new Error('the call was cancelled')));
      });
    },
  };
  return { model, given };
}

const ASK: ModelRequest = {
  system: 'Answer.',
  messages: [{ role: 'user', content: 'Anything?' }],
  max_tokens: 10,
};

describe('a model the run has given up on', () => {
  test('a call in flight is ended: its signal is aborted, and the call settles', async () => {
    const { model, given } = heldModel();
    const held = watched(model);
    const call = held.client.complete(ASK);
    expect(held.waiting()).toBe(true);
    expect(given[0]?.aborted).toBe(false);

    held.abandon();

    expect(given[0]?.aborted).toBe(true);
    await expect(call).rejects.toThrow('the call was cancelled');
    expect(held.waiting()).toBe(false);
  });

  test('a call made after it was given up on is ended as it starts', async () => {
    const { model, given } = heldModel();
    const held = watched(model);
    held.abandon();

    const late = held.client.complete(ASK);

    expect(given[0]?.aborted).toBe(true);
    await expect(late).rejects.toThrow('the call was cancelled');
  });

  test("the caller's own signal still ends a call", async () => {
    const { model, given } = heldModel();
    const held = watched(model);
    const mine = new AbortController();
    const call = held.client.complete({ ...ASK, signal: mine.signal });

    mine.abort();

    expect(given[0]?.aborted).toBe(true);
    await expect(call).rejects.toThrow('the call was cancelled');
  });

  test('a call that is not given up on is left alone', () => {
    const { model, given } = heldModel();
    const held = watched(model);
    void held.client.complete(ASK).catch(() => undefined);
    expect(given[0]?.aborted).toBe(false);
    expect(held.waiting()).toBe(true);
    expect(held.callAgeMs()).toBeGreaterThanOrEqual(0);
  });
});
