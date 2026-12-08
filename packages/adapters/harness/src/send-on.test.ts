import { describe, expect, test } from 'vitest';
import { type Onward, sendOn } from './guard.ts';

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
