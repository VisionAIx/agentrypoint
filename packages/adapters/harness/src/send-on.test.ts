import { describe, expect, test } from 'vitest';
import { BODY_SENT_EMPTY, type NetworkEntry, noteSent, type Onward, sendOn } from './guard.ts';

/** A stand-in for a Playwright route that records how the request was sent on. */
function route(fails = false): { onward: Onward; calls: unknown[][] } {
  const calls: unknown[][] = [];
  return {
    calls,
    onward: {
      async continue(options?: { postData?: string }) {
        calls.push(['continue', options]);
        if (fails) throw new Error('The page was closed.');
      },
      async abort(errorCode?: string) {
        calls.push(['abort', errorCode]);
      },
    },
  };
}

// No browser can show the harness a body that is not there, so only these tests tell a request
// sent with an empty body from one sent on as it is.
describe('sendOn: how an allowed request is sent on', () => {
  test.each(['POST', 'PUT', 'PATCH', 'DELETE', 'post'])(
    'a %s whose body the harness was not shown is sent with an empty body, not as it is',
    async (method) => {
      const { onward, calls } = route();
      expect(await sendOn(onward, method, false)).toBe('empty');
      expect(calls).toEqual([['continue', { postData: '' }]]);
    },
  );

  test('a request whose body the harness was shown is sent as it is', async () => {
    const { onward, calls } = route();
    expect(await sendOn(onward, 'POST', true)).toBe('as-is');
    expect(calls).toEqual([['continue', undefined]]);
  });

  test.each(['GET', 'HEAD', 'OPTIONS'])('a %s is sent as it is: a read has no body', async (method) => {
    const { onward, calls } = route();
    expect(await sendOn(onward, method, false)).toBe('as-is');
    expect(calls).toEqual([['continue', undefined]]);
  });

  test('a request that cannot be sent with an empty body is stopped instead', async () => {
    const { onward, calls } = route(true);
    expect(await sendOn(onward, 'POST', false)).toBe('refused');
    expect(calls).toEqual([
      ['continue', { postData: '' }],
      ['abort', 'aborted'],
    ]);
  });
});

// No browser can be made to fail a send on, so only these tests hold the log to what happened.
describe('noteSent: what the network log says once an allowed request has been sent on', () => {
  const logged = (): NetworkEntry => ({
    method: 'post',
    url: 'https://shop.example/konto',
    resource: 'document',
    top: true,
    seen: 'request',
    outcome: 'allowed',
  });
  test('one sent as it is stays as it was logged', () => {
    const entry = logged();
    const navigations: string[] = [];
    noteSent(entry, 'as-is', navigations);
    expect(entry).toEqual(logged());
    expect(navigations).toEqual([]);
  });

  test('one let go on with an empty body is marked so, in words true whether or not it went out', () => {
    expect(BODY_SENT_EMPTY).toBe(
      "The harness could not see this request's body, so it let the request go on with an empty body.",
    );
    const entry = logged();
    const navigations: string[] = [];
    noteSent(entry, 'empty', navigations);
    expect(entry).toEqual({ ...logged(), code: 'body_sent_empty', reason: BODY_SENT_EMPTY });
    expect(navigations).toEqual([]);
  });

  test.each([true, false])(
    'one that could not be sent with an empty body is refused instead, so the rule fails closed (top-level: %s)',
    (top) => {
      const detail =
        'A request whose body could not be read safely was stopped: it might have placed an order. The request was POST https://shop.example/konto.';
      const entry = { ...logged(), top };
      const navigations: string[] = [];
      noteSent(entry, 'refused', navigations);
      expect(entry).toEqual({
        ...logged(),
        top,
        outcome: 'blocked',
        code: 'unreadable_form_refused',
        reason: detail,
      });
      // A refused navigation is what tells the agent its action went nowhere.
      expect(navigations).toEqual(top ? [detail] : []);
    },
  );
});
