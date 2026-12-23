import type { ModelClient, ModelRequest, ModelResponse } from '@agentrypoint/spec';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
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

/** A model whose calls are answered, or fail, one at a time and in any order. */
function answeredModel() {
  const calls: { signal: AbortSignal | undefined; answer: (text: string) => void; fail: () => void }[] = [];
  const model: ModelClient = {
    ref: 'test/answered',
    complete(request: ModelRequest): Promise<ModelResponse> {
      return new Promise((resolve, reject) => {
        const number = calls.length + 1;
        request.signal?.addEventListener('abort', () => reject(new Error(`call ${number} was cancelled`)));
        calls.push({
          signal: request.signal,
          answer: (text) =>
            resolve({ text, tool_call: null, usage: { input_tokens: 1, output_tokens: 1 }, refused: false }),
          fail: () => reject(new Error(`call ${number} failed`)),
        });
      });
    },
  };
  return { model, calls };
}

describe('a model that is asked again when it is slow', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test('is not asked again unless that was chosen, or when it answers in time', async () => {
    const never = answeredModel();
    void watched(never.model).client.complete(ASK);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(never.calls).toHaveLength(1);

    const quick = answeredModel();
    const answer = watched(quick.model, 6000).client.complete(ASK);
    await vi.advanceTimersByTimeAsync(5900);
    quick.calls[0]?.answer('first');
    expect((await answer).text).toBe('first');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(quick.calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('is asked twice more at most, and the first answer is the one used', async () => {
    const { model, calls } = answeredModel();
    const held = watched(model, 6000);
    const answer = held.client.complete(ASK);
    await vi.advanceTimersByTimeAsync(6000);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(3);
    // One question, however often it was put: its age is counted from the first time.
    expect(held.waiting()).toBe(true);
    expect(held.callAgeMs()).toBeGreaterThanOrEqual(66_000);

    calls[1]?.answer('second');

    expect((await answer).text).toBe('second');
    expect(held.waiting()).toBe(false);
    // The others are ended, so nothing is left being waited for or paid for.
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(calls[2]?.signal?.aborted).toBe(true);
  });

  test('a call that fails is not the answer while another is still going', async () => {
    const { model, calls } = answeredModel();
    const answer = watched(model, 6000).client.complete(ASK);
    await vi.advanceTimersByTimeAsync(6000);
    calls[1]?.fail();
    await vi.advanceTimersByTimeAsync(0);
    calls[0]?.answer('first');
    expect((await answer).text).toBe('first');
  });

  test('a call that fails with no other going fails at once, as it does without asking again', async () => {
    const { model, calls } = answeredModel();
    const answer = watched(model, 6000).client.complete(ASK);
    const failed = expect(answer).rejects.toThrow('call 1 failed');
    calls[0]?.fail();
    await failed;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(1);
  });

  test('is not asked again once the run has given up on it', async () => {
    const { model, calls } = answeredModel();
    const held = watched(model, 6000);
    const ended = expect(held.client.complete(ASK)).rejects.toThrow('was cancelled');
    held.abandon();
    await ended;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
