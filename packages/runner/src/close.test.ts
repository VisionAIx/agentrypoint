import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { CLOSE_LIMITS, type Closing, closeLimitMs, closeRun } from './close.ts';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const never = (): Promise<void> => new Promise<void>(() => undefined);

/** A run's parts, as fakes that record the order they were closed in. */
function parts(over: Partial<Closing> = {}): {
  closing: Closing;
  calls: string[];
  state: { alive: boolean };
} {
  const calls: string[] = [];
  const state = { alive: true };
  const closing: Closing = {
    stop: async () => void calls.push('stop'),
    closeContext: async () => void calls.push('context'),
    afterContext: async () => void calls.push('video'),
    closeBrowser: async () => {
      calls.push('browser');
      state.alive = false;
    },
    closeProxy: async () => void calls.push('proxy'),
    alive: () => state.alive,
    kill: () => {
      calls.push('kill');
      state.alive = false;
    },
    ...over,
  };
  return { closing, calls, state };
}

async function finish<T>(work: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(closeLimitMs() + 1000);
  return work;
}

describe('closeRun', () => {
  test('closes each part in order, and kills nothing that went when it was asked', async () => {
    const { closing, calls } = parts();
    expect(await finish(closeRun(closing))).toEqual({ killed: false });
    expect(calls).toEqual(['stop', 'context', 'video', 'browser', 'proxy']);
  });

  test('a browser that will not close is killed, and the run still ends inside its limit', async () => {
    const { closing, calls, state } = parts({ closeContext: never, closeBrowser: never });
    const began = performance.now();
    const closed = closeRun(closing);
    await vi.advanceTimersByTimeAsync(closeLimitMs());
    expect(await closed).toEqual({ killed: true });
    expect(calls).toEqual(['stop', 'video', 'kill', 'proxy']);
    expect(state.alive).toBe(false);
    expect(performance.now() - began).toBeLessThanOrEqual(closeLimitMs());
  });

  test('a browser that says it closed but is still there is killed too', async () => {
    const { closing, calls } = parts({
      closeBrowser: async () => {
        calls.push('browser');
      },
    });
    expect(await finish(closeRun(closing))).toEqual({ killed: true });
    expect(calls).toEqual(['stop', 'context', 'video', 'browser', 'kill', 'proxy']);
  });

  test('a part that throws does not stop the rest from being closed', async () => {
    const { closing, calls } = parts({
      stop: async () => {
        throw new Error('the page has gone');
      },
      closeContext: () => {
        throw new Error('already closed');
      },
    });
    expect(await finish(closeRun(closing))).toEqual({ killed: false });
    expect(calls).toEqual(['video', 'browser', 'proxy']);
  });

  test('a harness that never lets go is not waited for', async () => {
    const { closing, calls } = parts({ stop: never, closeProxy: never });
    expect(await finish(closeRun(closing))).toEqual({ killed: false });
    expect(calls).toEqual(['context', 'video', 'browser']);
  });

  test('a run that never got a browser has nothing to kill', async () => {
    const calls: string[] = [];
    const closing: Closing = { alive: () => false, kill: () => void calls.push('kill') };
    expect(await finish(closeRun(closing))).toEqual({ killed: false });
    expect(calls).toEqual([]);
  });

  test('the whole of it fits in fifteen seconds', () => {
    expect(closeLimitMs(CLOSE_LIMITS)).toBeLessThanOrEqual(15_000);
  });
});
