/**
 * How every file of a store is read: one request at a time, held to the same rule as a run's browser.
 * The name is looked up once, every address it has must be on the public internet, and the connection
 * is made to an address that was checked. Only a store on this machine is an exception, and only
 * when that was asked for. A redirect is handed back, never followed here.
 *
 * Every request says who sends it: the engine's own name is its user-agent. No other agent's name is
 * ever sent. An answer is read as far as a limit and no further, and a check may send only so many.
 */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { classifyAddress, HostChecker } from '@agentrypoint/harness';
import { USER_AGENT } from '@agentrypoint/spec';

export interface Answer {
  status: number;
  headers: Headers;
  /** The answer's text, as far as the limit. */
  body: string;
  /** The answer was longer than was read. */
  cut: boolean;
}

export interface AskInit {
  method?: 'GET' | 'POST';
  /** What kind of answer is wanted. */
  accept?: string;
  headers?: Record<string, string>;
  /** A JSON message to send, with POST. */
  body?: string;
  /** The most of the answer that is read, in bytes. */
  limit?: number;
}

export type Ask = (address: string, init?: AskInit) => Promise<Answer>;

export interface AskOptions {
  allowLocalhost: boolean;
  hosts?: HostChecker;
  signal?: AbortSignal;
  /** How long one answer is waited for. */
  timeoutMs?: number;
  /** The most requests that are sent. */
  budget?: number;
}

const DEFAULT_LIMIT = 1024 * 1024;
/** How long one request may take. */
export const REQUEST_TIMEOUT_MS = 15_000;
/** How many requests one check may send. */
export const REQUEST_BUDGET = 40;

export function guardedAsk(options: AskOptions): { ask: Ask; sent: () => number } {
  const hosts = options.hosts ?? new HostChecker({ allowLocalhost: options.allowLocalhost });
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const budget = options.budget ?? REQUEST_BUDGET;
  let sent = 0;

  const ask: Ask = async (address, init = {}) => {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      throw new Error(`${address.slice(0, 200)} is not an address`);
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('only https is read');
    if (url.username !== '' || url.password !== '') throw new Error('the address holds a name or a password');

    const verdict = await hosts.check(url.hostname);
    if (!verdict.allowed && verdict.kind === 'unresolved') {
      throw new Error(`no address was found for ${url.hostname}`);
    }
    const checked = verdict.allowed ? verdict.addresses : [];
    if (checked.length === 0) throw new Error(`${url.hostname} is not on the public internet`);
    // Plain http is for a store on this machine. Anywhere else what is read could be changed on the way.
    const onThisMachine = checked.every((found) => classifyAddress(found) === 'loopback');
    if (url.protocol === 'http:' && !(options.allowLocalhost && onThisMachine)) {
      throw new Error('only https is read');
    }
    if (sent >= budget) throw new Error(`the check would send more than ${budget} requests`);
    sent += 1;

    const entries = checked.map((found) => ({ address: found, family: isIP(found) }));
    // Answers with what was checked, whatever the name says now.
    const lookup: LookupFunction = (_, wanted, done) => {
      const [first] = entries;
      if (wanted.all) done(null, entries);
      else done(null, first?.address ?? '', first?.family);
    };
    const limit = init.limit ?? DEFAULT_LIMIT;
    const body = init.body;

    return new Promise<Answer>((resolve, reject) => {
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      const failed = (error: unknown): void => {
        if (timeout.aborted) reject(new Error(`no answer within ${Math.round(timeoutMs / 1000)} seconds`));
        else if (options.signal?.aborted) reject(new Error('stopped'));
        else reject(error instanceof Error ? error : new Error(String(error)));
      };
      const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const request = send(
        url,
        {
          method: init.method ?? 'GET',
          headers: {
            ...init.headers,
            accept: init.accept ?? '*/*',
            // The answer as it is: what is read and measured is what the store sent.
            'accept-encoding': 'identity',
            'user-agent': USER_AGENT,
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) }),
          },
          agent: false,
          lookup,
          signal,
        },
        (message) => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(message.headers)) {
            if (typeof value !== 'string') continue;
            try {
              headers.set(name, value);
            } catch {
              // A header that cannot be held is left out. Nothing here is decided by one.
            }
          }
          const parts: Buffer[] = [];
          let size = 0;
          let done = false;
          const finish = (cut: boolean): void => {
            if (done) return;
            done = true;
            const text = new TextDecoder().decode(Buffer.concat(parts).subarray(0, limit));
            resolve({ status: message.statusCode ?? 0, headers, body: text, cut });
          };
          message.on('data', (part: Buffer) => {
            parts.push(part);
            size += part.length;
            if (size <= limit) return;
            // Enough: the rest is not waited for, and the connection is not kept.
            finish(true);
            message.destroy();
          });
          message.on('end', () => finish(false));
          message.on('error', (error) => {
            if (!done) failed(error);
          });
        },
      );
      request.on('error', failed);
      request.end(body);
    });
  };
  return { ask, sent: () => sent };
}

/** Why a request could not be made or was not answered, in a few words. */
export function askFailure(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'the name could not be found';
  if (code === 'ECONNREFUSED') return 'the connection was refused';
  if (code === 'ECONNRESET') return 'the connection was closed';
  if (typeof code === 'string' && code.startsWith('ERR_TLS')) return 'the secure connection failed';
  return text.slice(0, 200);
}
