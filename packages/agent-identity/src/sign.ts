/** Signing an agent's own requests, and the directory that publishes its keys. */
import { agentAddress } from './address.ts';
import { DIRECTORY_TYPE } from './directory.ts';
import { privateKey, publicJwkOf, type SigningKey } from './keys.ts';
import { signatureBase } from './message.ts';
import { type Bare, type InnerList, type Item, serialiseMember, toBase64, utf8 } from './structured.ts';
import type { HeadersInput, IncomingRequest, Jwk, PublicJwk } from './types.ts';

export interface SignerOptions {
  /** The Ed25519 private key, with `d` and `x`. */
  privateJwk: Jwk;
  /** The address whose key directory lists the public key, such as `https://agent.example`. */
  agentUrl: string;
  /** How long a signature is good for, in whole seconds. 60 when not given, and at most 86,400. */
  ttlSeconds?: number;
}

export interface Signer {
  /** The key's RFC 7638 thumbprint. */
  readonly keyId: string;
  readonly publicJwk: PublicJwk;
  /**
   * The three headers for one request to `url`. They fit any request to that host until they expire,
   * so they are made anew for each and sent to no other host. `now` is in milliseconds since 1970.
   */
  headersFor(url: string, now?: number): Promise<Record<string, string>>;
}

export interface DirectoryOptions {
  /** Every key the directory lists. One, or the old and the new while a key is being changed. */
  privateJwks: readonly Jwk[];
  /** The host the directory was asked for at, such as `agent.example`. */
  authority: string;
  /** How long the signatures are good for, in whole seconds. 86,400 when not given. */
  ttlSeconds?: number;
  /** Milliseconds since 1970. */
  now?: number;
}

/** The answer to a request for the directory: status 200, this body, these headers. */
export interface DirectoryAnswer {
  body: string;
  headers: Record<string, string>;
}

const string = (value: string): Bare => ({ kind: 'string', value });
const integer = (value: number): Bare => ({ kind: 'integer', value });
const part = (name: string, flag?: string): Item => ({
  kind: 'item',
  bare: string(name),
  params: new Map(flag ? [[flag, { kind: 'boolean', value: true }]] : []),
});

async function keyPair(jwk: Jwk): Promise<{ key: SigningKey; publicJwk: PublicJwk }> {
  const key = await privateKey(jwk);
  return { key, publicJwk: (await publicJwkOf(jwk)) as PublicJwk };
}

/** The values of `Signature-Input` and `Signature` for one signature. */
async function signedWith(
  key: SigningKey,
  label: string,
  list: InnerList,
  message: { url?: string; headers: HeadersInput; request?: IncomingRequest },
): Promise<{ input: string; signature: string }> {
  const base = signatureBase(list, message);
  if (!base.ok) throw new Error('The message could not be signed.');
  const bytes = await crypto.subtle.sign('Ed25519', key, utf8(base.text));
  return {
    input: `${label}=${serialiseMember(list)}`,
    signature: `${label}=:${toBase64(new Uint8Array(bytes))}:`,
  };
}

/** Rejects, without repeating any part of the key, when the key, the address or the time is not usable. */
export async function createSigner(options: SignerOptions): Promise<Signer> {
  const { ttlSeconds = 60 } = options;
  const agent = agentAddress(options.agentUrl);
  if (agent === null) throw new Error('The agent address must be a plain https address.');
  if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 86_400) {
    throw new Error('A signature must be good for between 1 and 86400 whole seconds.');
  }
  const { key, publicJwk } = await keyPair(options.privateJwk);
  // A bare string, the older of the two ways to write it: Cloudflare reads no other today, and
  // the draft lets every verifier go on reading it.
  const agentHeader = `"${agent}"`;

  return {
    keyId: publicJwk.kid,
    publicJwk,
    async headersFor(url, now = Date.now()) {
      if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) {
        throw new Error('Only a request to a web address can be signed.');
      }
      const created = Math.floor(now / 1000);
      const headers = { 'Signature-Agent': agentHeader };
      const list: InnerList = {
        kind: 'list',
        items: [part('@authority'), part('signature-agent')],
        params: new Map([
          ['created', integer(created)],
          ['expires', integer(created + ttlSeconds)],
          ['keyid', string(publicJwk.kid)],
          ['alg', string('ed25519')],
          ['nonce', string(toBase64(crypto.getRandomValues(new Uint8Array(32))))],
          ['tag', string('web-bot-auth')],
        ]),
      };
      const { input, signature } = await signedWith(key, 'sig1', list, { url, headers });
      return { ...headers, 'Signature-Input': input, Signature: signature };
    },
  };
}

/**
 * The key directory's answer: the public keys, and one signature by each over the host it was asked
 * for at and over the body. A reader who checks them can tell a list that was copied to another host,
 * or changed. One who does not has only the TLS connection to go by. Rejects when a key or the host is
 * not usable.
 */
export async function signDirectory(options: DirectoryOptions): Promise<DirectoryAnswer> {
  const { authority, ttlSeconds = 86_400, now = Date.now() } = options;
  if (options.privateJwks.length === 0) throw new Error('The directory needs a key.');
  const url = `https://${authority}/`;
  if (!URL.canParse(url) || new URL(url).host !== authority.toLowerCase()) {
    throw new Error('The directory needs the host it was asked for at.');
  }
  const pairs = await Promise.all(options.privateJwks.map(keyPair));
  const body = JSON.stringify({ keys: pairs.map((pair) => pair.publicJwk) });
  const digest = await crypto.subtle.digest('SHA-256', utf8(body));
  const headers = { 'Content-Digest': `sha-256=:${toBase64(new Uint8Array(digest))}:` };
  const request: IncomingRequest = { method: 'GET', url, headers: {} };
  const created = Math.floor(now / 1000);
  const signed = await Promise.all(
    pairs.map(({ key, publicJwk }, index) => {
      const list: InnerList = {
        kind: 'list',
        items: [part('@authority', 'req'), part('content-digest')],
        params: new Map([
          ['created', integer(created)],
          ['expires', integer(created + ttlSeconds)],
          ['keyid', string(publicJwk.kid)],
          ['tag', string('http-message-signatures-directory')],
        ]),
      };
      return signedWith(key, index === 0 ? 'binding' : `binding${index + 1}`, list, { headers, request });
    }),
  );
  return {
    body,
    headers: {
      'Content-Type': DIRECTORY_TYPE,
      ...headers,
      'Signature-Input': signed.map(({ input }) => input).join(', '),
      Signature: signed.map(({ signature }) => signature).join(', '),
    },
  };
}
