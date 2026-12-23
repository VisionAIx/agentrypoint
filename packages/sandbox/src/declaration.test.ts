import { describe, expect, test } from 'vitest';
import { DECLARATION_PATH, MAX_DECLARATION_BYTES, readDeclaration, type StoreFetch } from './declaration.ts';

const ORIGIN = 'https://shop.example.com';
/** Noon, so that nothing here turns on an hour. */
const NOW = new Date('2026-12-23T12:00:00Z');

const GOOD = {
  agentrypoint_sandbox: 1,
  environment: 'test',
  payments: 'test',
  expires: '2027-02-01',
  order_url: '/.well-known/agentrypoint-sandbox/orders/{order}',
};

const asked: string[] = [];
const answers =
  (body: unknown, init: ResponseInit = {}): StoreFetch =>
  async (url) => {
    asked.push(url);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), init);
  };

const read = (body: unknown, init?: ResponseInit) =>
  readDeclaration(ORIGIN, answers(body, init), { now: NOW });
const refusal = async (body: unknown, init?: ResponseInit) => {
  const result = await read(body, init);
  return result.ok ? 'accepted' : result.refusal;
};
const day = (offset: number) => new Date(NOW.getTime() + offset * 86_400_000).toISOString().slice(0, 10);

describe('readDeclaration', () => {
  test('accepts a store that says it is a test store, read from the one address on its own origin', async () => {
    asked.length = 0;
    const result = await read(GOOD);
    expect(result).toEqual({
      ok: true,
      declaration: { expires: '2027-02-01', order_url: '/.well-known/agentrypoint-sandbox/orders/{order}' },
    });
    expect(asked).toEqual([`${ORIGIN}${DECLARATION_PATH}`]);
    expect(DECLARATION_PATH).toBe('/.well-known/agentrypoint-sandbox.json');
  });

  test.each([404, 410, 401, 403, 204])('a %i answer is no declaration', async (status) => {
    const body = status === 204 ? null : 'nothing here';
    const result = await readDeclaration(ORIGIN, async () => new Response(body, { status }), { now: NOW });
    expect(result).toEqual({ ok: false, refusal: 'declaration_missing' });
  });

  test('a store that fails to answer is not one that said yes', async () => {
    expect(await refusal('sorry', { status: 503 })).toBe('declaration_unreadable');
    const broken = await readDeclaration(
      ORIGIN,
      async () => {
        throw new Error('connection reset');
      },
      { now: NOW },
    );
    expect(broken).toEqual({ ok: false, refusal: 'declaration_unreadable' });
  });

  test('an answer that never comes is given up on', async () => {
    const silent = await readDeclaration(ORIGIN, () => new Promise(() => undefined), {
      now: NOW,
      limitMs: 40,
    });
    expect(silent).toEqual({ ok: false, refusal: 'declaration_unreadable' });
  });

  test('a body that never ends is given up on', async () => {
    const endless = new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode('{')) });
    const silent = await readDeclaration(ORIGIN, async () => new Response(endless), {
      now: NOW,
      limitMs: 40,
    });
    expect(silent).toEqual({ ok: false, refusal: 'declaration_unreadable' });
  });

  test.each([301, 302, 303, 307, 308])('a %i redirect is refused, wherever it points', async (status) => {
    const headers = { location: DECLARATION_PATH };
    const result = await readDeclaration(ORIGIN, async () => new Response(null, { status, headers }), {
      now: NOW,
    });
    expect(result).toEqual({ ok: false, refusal: 'declaration_redirected' });
  });

  test('an answer that was redirected on the way is refused too', async () => {
    const followed = new Response(JSON.stringify(GOOD));
    Object.defineProperty(followed, 'redirected', { value: true });
    const result = await readDeclaration(ORIGIN, async () => followed, { now: NOW });
    expect(result).toEqual({ ok: false, refusal: 'declaration_redirected' });
  });

  test('is good for its last day and not for the day after', async () => {
    expect(await refusal({ ...GOOD, expires: day(0) })).toBe('accepted');
    expect(await refusal({ ...GOOD, expires: day(-1) })).toBe('declaration_expired');
  });

  test('may run for 90 days and not for 91', async () => {
    expect(await refusal({ ...GOOD, expires: day(90) })).toBe('accepted');
    expect(await refusal({ ...GOOD, expires: day(91) })).toBe('declaration_too_far');
    expect(await refusal({ ...GOOD, expires: '9999-12-31' })).toBe('declaration_too_far');
  });

  test.each<[string, unknown]>([
    ['text that is not JSON', '<!doctype html><title>Shop</title>'],
    ['a list', [GOOD]],
    ['null', 'null'],
    ['a key that should not be there', { ...GOOD, note: 'hello' }],
    ['a missing key', { ...GOOD, payments: undefined }],
    ['no order address', { ...GOOD, order_url: undefined }],
    ['a live environment', { ...GOOD, environment: 'production' }],
    ['live payments', { ...GOOD, payments: 'live' }],
    ['another version', { ...GOOD, agentrypoint_sandbox: 2 }],
    ['true for the version', { ...GOOD, agentrypoint_sandbox: true }],
    ['a date with a time', { ...GOOD, expires: '2027-02-01T00:00:00Z' }],
    ['a day that does not exist', { ...GOOD, expires: '2027-02-30' }],
    ['a date that is a number', { ...GOOD, expires: 20270201 }],
  ])('%s is not the declaration', async (_, body) => {
    expect(await refusal(body)).toBe('declaration_malformed');
  });

  test.each([
    'https://other.example.net/orders/{order}',
    '//other.example.net/orders/{order}',
    '/\\other.example.net/orders/{order}',
    'orders/{order}',
    '/orders/',
    '/orders/{order}/{order}',
    '/orders/{order}#top',
    '/orders /{order}',
    '/orders/../{order}',
    `/${'a'.repeat(600)}/{order}`,
  ])('an order address of %s is refused', async (order_url) => {
    expect(await refusal({ ...GOOD, order_url })).toBe('declaration_malformed');
  });

  test('a declaration larger than the limit is refused, whatever its length header says', async () => {
    const big = `${JSON.stringify(GOOD)}${' '.repeat(MAX_DECLARATION_BYTES)}`;
    expect(await refusal(big)).toBe('declaration_malformed');
    expect(await refusal(big, { headers: { 'content-length': '10' } })).toBe('declaration_malformed');
  });
});
