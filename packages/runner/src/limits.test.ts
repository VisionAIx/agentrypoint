import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  AGENT_MODEL_TOO_SLOW,
  agentModelTooSlow,
  allowance,
  bounded,
  DEFAULT_TUNING,
  effortOf,
  JUDGE_CALL_LIMIT_MS,
  JUDGING_CAP_MS,
  judgeCallLimitMs,
  judgingAllowanceMs,
  PAGE_CHECKS_LIMIT_MS,
  screenshotName,
  tuningFromEnv,
  within,
} from './limits.ts';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

describe("the fault for an agent's model that was too slow", () => {
  test('opens with the sentence a caller sorts on, and keeps every fixed sentence inside the cap however long the name', () => {
    const said = agentModelTooSlow(30_000, `custom/${'m'.repeat(1000)}`);
    expect(said.startsWith(`${AGENT_MODEL_TOO_SLOW} `)).toBe(true);
    const kept = said.slice(0, 400);
    expect(kept).toContain('This is not a result about the site.');
    expect(kept).toContain('A slower model needs a longer limit: set AGENTRYPOINT_STEP_TIMEOUT_SECONDS.');
    expect(kept).toContain('The run was stopped after 30 seconds waiting for custom/mmm');
  });
});

describe('bounded', () => {
  test('returns the value when the work finishes in time', async () => {
    const result = bounded(Promise.resolve('page'), { stepMs: 1000, remainingMs: 5000 });
    await expect(result).resolves.toEqual({ kind: 'done', value: 'page' });
  });

  test('reports a failure instead of throwing', async () => {
    const fault = new Error('the browser closed');
    const result = bounded(Promise.reject(fault), { stepMs: 1000, remainingMs: 5000 });
    await expect(result).resolves.toEqual({ kind: 'failed', error: fault });
  });

  test('ends as a step timeout when the step limit comes first', async () => {
    const result = bounded(never(), { stepMs: 1000, remainingMs: 5000 });
    await vi.advanceTimersByTimeAsync(999);
    let settled = false;
    void result.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).resolves.toEqual({ kind: 'step_timeout' });
  });

  test('ends as a run timeout when the journey has less time left than one step', async () => {
    const result = bounded(never(), { stepMs: 30_000, remainingMs: 400 });
    await vi.advanceTimersByTimeAsync(400);
    await expect(result).resolves.toEqual({ kind: 'run_timeout' });
  });

  test('a journey with no time left ends at once', async () => {
    const result = bounded(never(), { stepMs: 30_000, remainingMs: -20 });
    await vi.advanceTimersByTimeAsync(0);
    await expect(result).resolves.toEqual({ kind: 'run_timeout' });
  });

  test('ends as aborted when the signal fires, and at once when it already has', async () => {
    const controller = new AbortController();
    const result = bounded(never(), { stepMs: 1000, remainingMs: 5000, signal: controller.signal });
    controller.abort();
    await expect(result).resolves.toEqual({ kind: 'aborted' });

    const again = bounded(Promise.resolve(1), { stepMs: 1000, remainingMs: 5000, signal: controller.signal });
    await expect(again).resolves.toEqual({ kind: 'aborted' });
  });

  test('work that fails after the limit does not surface as an unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      let fail: (error: Error) => void = () => undefined;
      const work = new Promise<never>((_, reject) => {
        fail = reject;
      });
      const result = bounded(work, { stepMs: 10, remainingMs: 5000 });
      await vi.advanceTimersByTimeAsync(10);
      await expect(result).resolves.toEqual({ kind: 'step_timeout' });
      fail(new Error('too late'));
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  test('leaves no timer behind once the work is done', async () => {
    await bounded(Promise.resolve(1), { stepMs: 60_000, remainingMs: 60_000 });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('within', () => {
  test('returns the value in time, and the fallback when it is late or fails', async () => {
    await expect(within(Promise.resolve('checked'), 100, 'late')).resolves.toBe('checked');
    await expect(within(Promise.reject(new Error('gone')), 100, 'late')).resolves.toBe('late');
    const slow = within(never<string>(), 100, 'late');
    await vi.advanceTimersByTimeAsync(100);
    await expect(slow).resolves.toBe('late');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('allowance', () => {
  test('hands out time from one shared total, never more than is left', async () => {
    const take = allowance(3000);
    expect(take(1000)).toBe(1000);
    await vi.advanceTimersByTimeAsync(2500);
    expect(take(1000)).toBe(500);
    await vi.advanceTimersByTimeAsync(600);
    // Something is always left to wait with, so a late operation is cut short rather than skipped silently.
    expect(take(1000)).toBe(50);
  });
});

describe('tuningFromEnv', () => {
  test('a step has 30 seconds unless the environment says otherwise', () => {
    expect(DEFAULT_TUNING.stepTimeoutMs).toBe(30_000);
    expect(tuningFromEnv({})).toEqual(DEFAULT_TUNING);
    expect(tuningFromEnv({ AGENTRYPOINT_STEP_TIMEOUT_SECONDS: '90' }).stepTimeoutMs).toBe(90_000);
  });

  test('a value that is not a sensible number of seconds is ignored', () => {
    for (const value of ['', 'soon', '0', '-5', '2', '100000', 'NaN']) {
      expect(tuningFromEnv({ AGENTRYPOINT_STEP_TIMEOUT_SECONDS: value })).toEqual(DEFAULT_TUNING);
    }
  });

  test('a slow model is asked again only when the environment says after how long', () => {
    expect(DEFAULT_TUNING.askAgainMs).toBeUndefined();
    const both = { AGENTRYPOINT_MODEL_ASK_AGAIN_SECONDS: '6', AGENTRYPOINT_STEP_TIMEOUT_SECONDS: '90' };
    expect(tuningFromEnv(both)).toEqual({ stepTimeoutMs: 90_000, askAgainMs: 6000 });
    for (const value of ['', '0', '61', '-1', '2.5', 'soon']) {
      expect(tuningFromEnv({ AGENTRYPOINT_MODEL_ASK_AGAIN_SECONDS: value })).toEqual(DEFAULT_TUNING);
    }
  });
});

describe('screenshotName', () => {
  test('pads the step number to three digits', () => {
    expect(screenshotName(1)).toBe('step-001.jpg');
    expect(screenshotName(42)).toBe('step-042.jpg');
    expect(screenshotName(200)).toBe('step-200.jpg');
  });
});

describe('effortOf', () => {
  test('counts steps, seconds to one decimal place and every token', () => {
    const step = { tokens_in: 100, tokens_out: 12 };
    expect(effortOf([step, step, { tokens_in: 0, tokens_out: 0 }], 12_345)).toEqual({
      steps: 3,
      seconds: 12.3,
      tokens: 224,
    });
    expect(effortOf([], 0)).toEqual({ steps: 0, seconds: 0, tokens: 0 });
  });
});

describe("the checks' allowance", () => {
  const judges = (n: number) => ({
    success: Array.from({ length: n }, (_, i) => ({ judge: `Question ${i}?` })),
  });

  test('one call to a judge model has the step limit, so raising one raises the other', () => {
    expect(JUDGE_CALL_LIMIT_MS).toBe(DEFAULT_TUNING.stepTimeoutMs);
    expect(judgeCallLimitMs(DEFAULT_TUNING)).toBe(JUDGE_CALL_LIMIT_MS);
    expect(judgeCallLimitMs(tuningFromEnv({ AGENTRYPOINT_STEP_TIMEOUT_SECONDS: '90' }))).toBe(90_000);
  });

  test('is one call limit for each judge check plus the page checks, and never more than the cap', () => {
    expect(judgingAllowanceMs({ success: [{ url_contains: '/cart' }] })).toBe(PAGE_CHECKS_LIMIT_MS);
    expect(judgingAllowanceMs(judges(1))).toBe(30_000 + 20_000);
    expect(judgingAllowanceMs(judges(3))).toBe(3 * 30_000 + 20_000);
    expect(judgingAllowanceMs(judges(29))).toBe(29 * 30_000 + 20_000);
    expect(judgingAllowanceMs(judges(30))).toBe(JUDGING_CAP_MS);
    const tuned = { stepTimeoutMs: 1000, pageChecksTimeoutMs: 500, judgingCapMs: 2000 };
    expect(judgingAllowanceMs(judges(1), tuned)).toBe(1500);
    expect(judgingAllowanceMs(judges(5), tuned)).toBe(2000);
  });
});
