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
    expect(await finish(closeRun(closing))).toEqual({ killed: false, gone: true });
    expect(calls).toEqual(['context', 'video', 'browser', 'proxy', 'stop']);
  });

  test('the harness comes off last: after the browser has gone and its way out is closed', async () => {
    // While the page exists its scripts run, and the harness is what stops a request from one of them.
    const seen: string[] = [];
    const { closing, state } = parts();
    let proxyOpen = true;
    closing.closeProxy = async () => {
      proxyOpen = false;
    };
    closing.stop = async () => {
      seen.push(`browser ${state.alive ? 'alive' : 'gone'}, way out ${proxyOpen ? 'open' : 'closed'}`);
    };
    await finish(closeRun(closing));
    expect(seen).toEqual(['browser gone, way out closed']);
  });

  test('a browser that will not close is killed, and the harness stays on until it is dead', async () => {
    const { closing, calls, state } = parts({ closeContext: never, closeBrowser: never });
    const closed = closeRun(closing);
    await vi.advanceTimersByTimeAsync(closeLimitMs());
    expect(await closed).toEqual({ killed: true, gone: true });
    expect(calls).toEqual(['video', 'kill', 'proxy', 'stop']);
    expect(state.alive).toBe(false);
  });

  test('a browser that says it closed but is still there is killed too', async () => {
    const { closing, calls } = parts({
      closeBrowser: async () => {
        calls.push('browser');
      },
    });
    expect(await finish(closeRun(closing))).toEqual({ killed: true, gone: true });
    expect(calls).toEqual(['context', 'video', 'browser', 'kill', 'proxy', 'stop']);
  });

  test('a browser that survives being killed is reported as still there, and its way out is closed all the same', async () => {
    const { closing, calls } = parts({
      closeBrowser: never,
      kill: () => void calls.push('kill'),
    });
    expect(await finish(closeRun(closing))).toEqual({ killed: true, gone: false });
    expect(calls).toEqual(['context', 'video', 'kill', 'proxy', 'stop']);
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
    expect(await finish(closeRun(closing))).toEqual({ killed: false, gone: true });
    expect(calls).toEqual(['video', 'browser', 'proxy']);
  });

  test('a kill that throws is not the end of it: the rest is still closed', async () => {
    const { closing, calls } = parts({
      closeBrowser: never,
      kill: () => {
        throw new Error('no such process');
      },
    });
    expect(await finish(closeRun(closing))).toEqual({ killed: true, gone: false });
    expect(calls).toEqual(['context', 'video', 'proxy', 'stop']);
  });

  test('a harness that never lets go is not waited for', async () => {
    const { closing, calls } = parts({ stop: never, closeProxy: never });
    expect(await finish(closeRun(closing))).toEqual({ killed: false, gone: true });
    expect(calls).toEqual(['context', 'video', 'browser']);
  });

  test('processes a browser that went leaves behind are ended too, before its way out is closed', async () => {
    // On POSIX, the browser's process group: Chromium's own processes can outlive it a moment.
    const { closing, calls } = parts();
    let others = true;
    const seen: string[] = [];
    closing.othersAlive = () => others;
    closing.kill = () => {
      calls.push('kill');
      setTimeout(() => {
        others = false;
      }, 200);
    };
    closing.closeProxy = async () => {
      calls.push('proxy');
      seen.push(others ? 'others still there' : 'others gone');
    };
    // The browser itself went when it was asked: it was not killed.
    expect(await finish(closeRun(closing))).toEqual({ killed: false, gone: true });
    expect(calls).toEqual(['context', 'video', 'browser', 'kill', 'proxy', 'stop']);
    expect(seen).toEqual(['others gone']);
  });

  test('a browser that went and left nothing behind is not killed', async () => {
    const { closing, calls } = parts({ othersAlive: () => false });
    expect(await finish(closeRun(closing))).toEqual({ killed: false, gone: true });
    expect(calls).toEqual(['context', 'video', 'browser', 'proxy', 'stop']);
  });

  test('processes left behind that will not go are not waited for past the limit', async () => {
    const { closing, calls } = parts({ othersAlive: () => true, kill: () => void calls.push('kill') });
    let done = false;
    const closed = closeRun(closing).then((result) => {
      done = true;
      return result;
    });
    await vi.advanceTimersByTimeAsync(closeLimitMs());
    expect(done).toBe(true);
    expect(await closed).toEqual({ killed: false, gone: true });
    expect(calls).toEqual(['context', 'video', 'browser', 'kill', 'proxy', 'stop']);
  });

  test('a run that never got a browser has nothing to kill', async () => {
    const calls: string[] = [];
    const closing: Closing = { alive: () => false, kill: () => void calls.push('kill') };
    expect(await finish(closeRun(closing))).toEqual({ killed: false, gone: true });
    expect(calls).toEqual([]);
  });

  test('when nothing at all will finish, it still ends inside its stated limit', async () => {
    // Every part hangs, and the kill does not work. The limit is the sum of every wait, no more.
    const { closing } = parts({
      stop: never,
      closeContext: never,
      afterContext: never,
      closeBrowser: never,
      closeProxy: never,
      kill: () => undefined,
    });
    let done = false;
    const closed = closeRun(closing).then((result) => {
      done = true;
      return result;
    });
    // The kill is the one part with no timer here: in a run it is a command with a limit of its own.
    const waits = closeLimitMs() - CLOSE_LIMITS.killMs;
    await vi.advanceTimersByTimeAsync(waits - 200);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(400);
    expect(done).toBe(true);
    expect(await closed).toEqual({ killed: true, gone: false });
  });

  test('the whole of it fits in fifteen seconds, and the limit is the sum of every wait', () => {
    expect(closeLimitMs(CLOSE_LIMITS)).toBeLessThanOrEqual(15_000);
    expect(closeLimitMs()).toBe(Object.values(CLOSE_LIMITS).reduce((sum, ms) => sum + ms, 0));
  });
});
