/**
 * How the declaration and the order's data are read: one GET, held to the same rule as the run's
 * browser. The name is looked up once, every address it has must be on the public internet, and the
 * connection is made to an address that was checked. Only a store on this machine is an exception,
 * and only when that was asked for. A redirect is handed back, never followed.
 */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { HostChecker } from '@agentrypoint/harness';
import { USER_AGENT } from '@agentrypoint/spec';
import type { StoreFetch } from './declaration.ts';

export function storeFetch(options: { allowLocalhost: boolean; hosts?: HostChecker }): StoreFetch {
  const hosts = options.hosts ?? new HostChecker({ allowLocalhost: options.allowLocalhost });
  return async (address, { signal }) => {
    const url = new URL(address);
    const verdict = await hosts.check(url.hostname);
    const checked = verdict.allowed ? verdict.addresses : [];
    if (checked.length === 0) throw new Error(`${url.hostname} is not on the public internet`);
    const entries = checked.map((found) => ({ address: found, family: isIP(found) }));
    // Answers with what was checked, whatever the name says now.
    const lookup: LookupFunction = (_, wanted, done) => {
      const [first] = entries;
      if (wanted.all) done(null, entries);
      else done(null, first?.address ?? '', first?.family);
    };
    return new Promise<Response>((resolve, reject) => {
      const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const request = send(
        url,
        {
          method: 'GET',
          headers: {
            accept: 'application/json',
            // The store's own answer, not one that a cache on the way has kept: a declaration that was
            // taken down must not be read from there.
            'cache-control': 'no-cache',
            pragma: 'no-cache',
            'user-agent': USER_AGENT,
          },
          agent: false,
          lookup,
          signal,
        },
        (message) => {
          const status = message.statusCode ?? 0;
          const headers = new Headers();
          for (const name of ['content-type', 'location']) {
            const value = message.headers[name];
            if (typeof value === 'string') headers.set(name, value);
          }
          // These say that there is no body, and a response may not be made with one.
          const empty = status === 204 || status === 205 || status === 304;
          if (empty) message.resume();
          try {
            const body = empty ? null : (Readable.toWeb(message) as ReadableStream<Uint8Array>);
            resolve(new Response(body, { status, headers }));
          } catch (error) {
            message.destroy();
            reject(error);
          }
        },
      );
      request.on('error', reject);
      request.end();
    });
  };
}
