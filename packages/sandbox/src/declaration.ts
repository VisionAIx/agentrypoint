/**
 * What a store says about itself before anything is bought from it: that it is a test store, that its
 * payments are tests, and until when that holds. Without exactly this, nothing is bought.
 *
 * The file is read from one address on the store's own origin and never through a redirect, so that
 * no other site can speak for it. It runs out, and may not be written far ahead, so that one left
 * behind when a test store becomes a real one stops counting by itself.
 */
import { z } from 'zod';
import type { RefusalCode } from './refusals.ts';

export const DECLARATION_PATH = '/.well-known/agentrypoint-sandbox.json';
/** The furthest ahead a declaration may run, in days. */
export const MAX_DECLARATION_DAYS = 90;
export const MAX_DECLARATION_BYTES = 16 * 1024;
export const DECLARATION_LIMIT_MS = 10_000;

const DAY_MS = 86_400_000;
const MAX_ORDER_URL = 500;
/** Stands in for an order's number while the address around it is checked. */
const PROBE = 'ORDER-1';

export interface Declaration {
  /** The last day it holds, `YYYY-MM-DD`, in UTC. */
  expires: string;
  /** The path of an order's data on the same origin, with `{order}` where the number goes. */
  order_url: string;
}

/** One GET. It must not follow a redirect. The run's own keeps to the public internet. */
export type StoreFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

export type DeclarationRead = { ok: true; declaration: Declaration } | { ok: false; refusal: RefusalCode };

function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  // A day that does not exist, such as 30 February, is either no date or another one.
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

/** A path on the origin that asked, whole as written: nothing in it can lead to another site or folder. */
function isOrderPath(value: string): boolean {
  if (value.length > MAX_ORDER_URL || value.split('{order}').length !== 2) return false;
  const path = value.replace('{order}', PROBE);
  if (!/^\/[^/\\]/.test(path)) return false;
  try {
    const url = new URL(path, 'https://store.invalid');
    return url.origin === 'https://store.invalid' && `${url.pathname}${url.search}` === path;
  } catch {
    return false;
  }
}

const declarationSchema = z.strictObject({
  agentrypoint_sandbox: z.literal(1),
  environment: z.literal('test'),
  payments: z.literal('test'),
  expires: z.string().refine(isDay),
  order_url: z.string().refine(isOrderPath),
});

export class TooLargeError extends Error {}

/** A response's body as text, no more than `limit` bytes of it, or an error if the signal fires first. */
export async function readText(response: Response, limit: number, signal: AbortSignal): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const stop = (): void => void reader.cancel().catch(() => undefined);
  const stopped = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  stopped.catch(() => undefined);
  const decoder = new TextDecoder();
  let text = '';
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), stopped]);
      if (done) return text + decoder.decode();
      total += value.byteLength;
      // Counted as it is read: a length header can be missing or wrong.
      if (total > limit) throw new TooLargeError(`more than ${limit} bytes`);
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    stop();
  }
}

/** An answer to one GET, given up on after `limitMs` whatever the other end does. */
export async function ask<T>(
  url: string,
  fetch: StoreFetch,
  limitMs: number,
  read: (response: Response, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const giveUp = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const late = new Error(`no answer within ${limitMs} ms`);
      giveUp.abort(late);
      reject(late);
    }, limitMs);
  });
  try {
    return await Promise.race([
      fetch(url, { signal: giveUp.signal }).then((response) => read(response, giveUp.signal)),
      tooLate,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export const wasRedirected = (response: Response): boolean =>
  response.redirected || (response.status >= 300 && response.status < 400);

/**
 * Read a store's declaration. `origin` is the origin the journey is on: the scheme, host and port.
 * Anything but the exact file, in date, is a refusal with its code.
 */
export async function readDeclaration(
  origin: string,
  fetch: StoreFetch,
  options: { now?: Date; limitMs?: number } = {},
): Promise<DeclarationRead> {
  const refuse = (refusal: RefusalCode): DeclarationRead => ({ ok: false, refusal });
  let answer: { refusal: RefusalCode } | { text: string };
  try {
    answer = await ask(
      new URL(DECLARATION_PATH, origin).href,
      fetch,
      options.limitMs ?? DECLARATION_LIMIT_MS,
      async (response, signal) => {
        if (wasRedirected(response)) return { refusal: 'declaration_redirected' as const };
        if (response.status >= 500) return { refusal: 'declaration_unreadable' as const };
        if (response.status !== 200) return { refusal: 'declaration_missing' as const };
        return { text: await readText(response, MAX_DECLARATION_BYTES, signal) };
      },
    );
  } catch (error) {
    return refuse(error instanceof TooLargeError ? 'declaration_malformed' : 'declaration_unreadable');
  }
  if ('refusal' in answer) return refuse(answer.refusal);

  let value: unknown;
  try {
    value = JSON.parse(answer.text);
  } catch {
    return refuse('declaration_malformed');
  }
  const parsed = declarationSchema.safeParse(value);
  if (!parsed.success) return refuse('declaration_malformed');

  const { expires, order_url } = parsed.data;
  const now = options.now ?? new Date();
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  const daysLeft = Math.round((Date.parse(`${expires}T00:00:00Z`) - today) / DAY_MS);
  if (daysLeft < 0) return refuse('declaration_expired');
  if (daysLeft > MAX_DECLARATION_DAYS) return refuse('declaration_too_far');
  return { ok: true, declaration: { expires, order_url } };
}
