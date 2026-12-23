/** Fetching the keys an agent publishes. The address comes from the request, so it is not trusted. */
import { agentAddress, DIRECTORY_PATH } from './address.ts';
import { thumbprint, verifyBytes } from './keys.ts';
import { AHEAD_SECONDS, Fields, integerOf, type SignedMessage, signatureBase } from './message.ts';
import { type InnerList, type Item, type Member, toBase64, utf8 } from './structured.ts';
import type { Jwk, KeyDirectory } from './types.ts';

export { DIRECTORY_PATH } from './address.ts';
export const DIRECTORY_TYPE = 'application/http-message-signatures-directory+json';

export interface DirectoryLimits {
  /** The most bytes read. 65,536 when not given. */
  maxBytes?: number;
  /** The most keys a list may hold. 20 when not given. */
  maxKeys?: number;
  /** The longest the whole of it may take, in milliseconds. 5,000 when not given. */
  timeoutMs?: number;
}

/** Last parts of a name that exist only inside a network, or inside a cluster of machines. */
const INSIDE =
  /\.(?:localhost|local|localdomain|localnet|internal|intranet|intra|lan|home|corp|private|arpa|svc|cluster|default|consul|nomad|docker)$/;
/** The last part of a name that the public can look up: letters, or a name in another script. */
const PUBLIC_ENDING = /\.(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const DIRECTORY_TAG = 'http-message-signatures-directory';
/** The key of RFC 9421, appendix B.1.4. Its private half is in print, so it is nobody's. */
const PUBLISHED_TEST_KEY = 'JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs';

/**
 * Where the keys are, or null when that is plainly no public name. An address written as a number is refused
 * whether it is private or not: an agent is known by a name. `URL` has already turned every way to
 * write an IPv4 address into the one with dots, and every name into small letters.
 */
function placeOf(agentUrl: string): string | null {
  const address = agentAddress(agentUrl);
  if (address === null) return null;
  const { hostname, pathname } = new URL(address);
  const host = hostname.replace(/\.+$/, '');
  if (!PUBLIC_ENDING.test(host) || INSIDE.test(host)) return null;
  return pathname === '/' ? `${address}${DIRECTORY_PATH}` : address;
}

/** The answer's body, or null when it is longer than `most` bytes. */
async function bodyOf(response: Response, most: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > most) {
      reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

/** The list in a body, whatever is in it. Null when it is no list, or a longer one than `most`. Throws on other text. */
function listIn(body: Uint8Array, most: number): unknown[] | null {
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(body));
  const keys = typeof value === 'object' && value !== null ? (value as { keys?: unknown }).keys : null;
  return Array.isArray(keys) && keys.length <= most ? keys : null;
}

const isUsable = (key: unknown): key is Jwk =>
  typeof key === 'object' &&
  key !== null &&
  (key as Jwk).kty === 'OKP' &&
  (key as Jwk).crv === 'Ed25519' &&
  (key as Jwk).x !== PUBLISHED_TEST_KEY;

/** Whether the digests in the header that can be worked out here are those of the body, and there is one. */
async function isDigestOf(
  header: Map<string, Member> | null,
  body: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  let compared = false;
  for (const [name, algorithm] of [
    ['sha-256', 'SHA-256'],
    ['sha-512', 'SHA-512'],
  ] as const) {
    const given = header?.get(name);
    if (!given) continue;
    if (given.kind !== 'item' || given.bare.kind !== 'bytes') return false;
    const digest = await crypto.subtle.digest(algorithm, body);
    if (toBase64(new Uint8Array(digest)) !== toBase64(given.bare.value)) return false;
    compared = true;
  }
  return compared;
}

/** Whether a signature covers this part of the message, with these flags on it and no others. */
const covers = (list: InnerList, name: string, ...flags: string[]): boolean =>
  list.items.some(
    ({ bare, params }: Item) =>
      bare.value === name &&
      params.size === flags.length &&
      flags.every((flag) => params.get(flag)?.value === true),
  );

/**
 * Whether the signatures that the keys of a list make over it are good, as far as there are any
 * (draft-ietf-webbotauth-httpsig-protocol-01, appendix B.1).
 *
 * They are not what the list is believed for: that is the TLS connection to the agent's own host, and
 * the draft lets a list without any be used. One that is there and wrong is another matter. It says
 * that the list was made for another host, was changed on its way, or is out of date.
 *
 * Some are passed over, and the list is then taken as if they were not there: one without `DIRECTORY_TAG`, one
 * that names another algorithm, and one by a key that is not in the list, when the list also holds
 * something that is no Ed25519 key, or one key twice. With nothing but different Ed25519 keys in the
 * list, a signature by a key that is not among them refuses it.
 *
 * The draft has them cover the digest of the body too. Cloudflare's guide to making one has only the
 * host, so a signature without the digest is taken for what it says, which is nothing about the list.
 */
async function isSignedWell(
  place: string,
  headers: Fields,
  body: Uint8Array<ArrayBuffer>,
  keys: readonly unknown[],
): Promise<boolean> {
  if (!headers.has('signature-input')) return true;
  const lists = headers.dictionary('signature-input');
  if (!lists) return false;
  const message: SignedMessage = { headers, request: { method: 'GET', url: place, headers: {} } };
  const known = new Map<string, Jwk>();
  for (const key of keys as Jwk[]) {
    const id = await thumbprint(key);
    if (id !== null) known.set(id, key);
  }
  const now = Date.now() / 1000;
  for (const [label, list] of lists) {
    if (list.kind !== 'list' || list.params.get('tag')?.value !== DIRECTORY_TAG) continue;
    const algorithm = list.params.get('alg');
    // By another kind of key, which cannot be checked here and is not used here either.
    if (algorithm && algorithm.value !== 'ed25519') continue;
    const keyId = list.params.get('keyid')?.value;
    const key = typeof keyId === 'string' ? known.get(keyId) : undefined;
    if (!key) {
      if (known.size < keys.length) continue;
      return false;
    }
    const created = integerOf(list, 'created');
    const expires = integerOf(list, 'expires');
    if (created === null || created > now + AHEAD_SECONDS || expires === null || expires <= now) return false;
    if (!covers(list, '@authority', 'req')) return false;
    if (covers(list, 'content-digest') && !(await isDigestOf(headers.dictionary('content-digest'), body))) {
      return false;
    }
    const signature = headers.dictionary('signature')?.get(label);
    if (signature?.kind !== 'item' || signature.bare.kind !== 'bytes') return false;
    const base = signatureBase(list, message);
    if (!base.ok || !(await verifyBytes(key, signature.bare.value, utf8(base.text)))) return false;
  }
  return true;
}

/**
 * A `directory` for `identifyRequest` that fetches the keys with the `fetch` it is given. It answers
 * null for anything but a plain, small and prompt answer from a public name over HTTPS, and follows
 * no redirect. A list that is signed for another host, or whose signature is not good, is refused, but
 * for the signatures that `isSignedWell` passes over. One with no signature is taken: that it came over
 * TLS from the agent's own host is what vouches for it.
 *
 * Two things are left to the caller. **Keep the answers for a while:** this fetches every time, and
 * a sender chooses how often it is asked. **Look at what a name resolves to**, if this runs where
 * private addresses can be reached. Names that are plainly internal are refused here, but anyone can
 * point a public one at a private address, and only `fetch` can see that.
 */
export function fetchDirectory(fetch: typeof globalThis.fetch, limits: DirectoryLimits = {}): KeyDirectory {
  const { maxBytes = 65_536, maxKeys = 20, timeoutMs = 5000 } = limits;
  return async (agentUrl) => {
    const place = placeOf(agentUrl);
    if (place === null) return null;
    const giveUp = new AbortController();
    const ask = async (): Promise<Jwk[] | null> => {
      try {
        const response = await fetch(place, {
          // The digest of a list is over the bytes that are sent, and `fetch` unpacks what is packed.
          headers: { accept: `${DIRECTORY_TYPE}, application/json;q=0.5`, 'accept-encoding': 'identity' },
          redirect: 'manual',
          signal: giveUp.signal,
        });
        if (response.status !== 200 || response.redirected) return null;
        const body = await bodyOf(response, maxBytes);
        const keys = body && listIn(body, maxKeys);
        if (!keys || !(await isSignedWell(place, new Fields(response.headers), body, keys))) return null;
        return keys.filter(isUsable);
      } catch {
        return null;
      }
    };
    let stopClock = (): void => undefined;
    const late = new Promise<null>((resolve) => {
      const clock = setTimeout(() => resolve(null), timeoutMs);
      stopClock = () => clearTimeout(clock);
    });
    try {
      return await Promise.race([ask(), late]);
    } finally {
      stopClock();
      // Whatever is still open is not wanted any more: an answer that is late, or was not read.
      giveUp.abort();
    }
  };
}
