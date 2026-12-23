import { describe, expect, test } from 'vitest';
import { DIRECTORY, TEST_PRIVATE_KEY, TEST_PUBLIC_KEY } from '../test/vectors.ts';
import { DIRECTORY_PATH, DIRECTORY_TYPE, type DirectoryLimits, fetchDirectory } from './directory.ts';
import { signBytes, thumbprint } from './keys.ts';
import { signatureBase } from './message.ts';
import { signDirectory } from './sign.ts';
import { parseDictionary, toBase64, utf8 } from './structured.ts';
import type { Jwk } from './types.ts';

/** A public key that is not the published test key. */
const KEY = { kty: 'OKP', crv: 'Ed25519', x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo', use: 'sig' };
const answer = (value: unknown, init: ResponseInit = {}): Response =>
  new Response(typeof value === 'string' ? value : JSON.stringify(value), {
    headers: { 'content-type': DIRECTORY_TYPE },
    ...init,
  });

/** Ask for an agent's keys, with a stand-in for the network that records what was asked of it. */
async function ask(
  agentUrl: string,
  reply: () => Response | Promise<Response> = () => answer({ keys: [KEY] }),
  limits?: DirectoryLimits,
) {
  const asked: { url: string; init: RequestInit | undefined }[] = [];
  const directory = fetchDirectory(async (input, init) => {
    asked.push({ url: String(input), init });
    return reply();
  }, limits);
  return { keys: await directory(agentUrl), asked };
}

describe('fetchDirectory', () => {
  test('a site is asked at the one fixed path, without following a redirect', async () => {
    const { keys, asked } = await ask('https://agent.example');
    expect(keys).toEqual([KEY]);
    expect(asked.map(({ url }) => url)).toEqual([`https://agent.example${DIRECTORY_PATH}`]);
    expect(asked[0]?.init?.redirect).toBe('manual');
    expect(new Headers(asked[0]?.init?.headers).get('accept')).toContain(DIRECTORY_TYPE);
  });

  test('an address with a path of its own is the list itself', async () => {
    const { asked } = await ask('https://pages.example/someone/keys.json');
    expect(asked.map(({ url }) => url)).toEqual(['https://pages.example/someone/keys.json']);
  });

  test.each([
    'http://agent.example',
    'ftp://agent.example',
    'data:application/json,{}',
    'agent.example',
    'https://user:pass@agent.example',
    'https://agent.example/keys?of=me',
    'https://localhost',
    'https://localhost.',
    'https://shop.localhost',
    'https://intranet',
    'https://127.0.0.1',
    'https://2130706433',
    'https://0x7f.1',
    'https://10.0.0.8',
    'https://169.254.169.254',
    'https://[::1]',
    'https://[fd00:ec2::254]',
    'https://[::ffff:10.0.0.1]',
    // An agent's name is a name: a public address written as a number is refused as well.
    'https://93.184.216.34',
    'https://metadata.google.internal',
    'https://printer.local',
    'https://nas.home.arpa',
    'https://wiki.corp.',
    'https://db.svc',
    'https://kubernetes.default.svc',
    'https://kubernetes.default.svc.cluster.local',
    'https://api.shop.svc.cluster',
    'https://kubernetes.default',
    'https://a.consul',
    'https://vault.service.consul',
    'https://web.nomad',
    'https://registry.docker',
    'https://10.in-addr.arpa',
    'https://router.localnet',
    'https://DB.SVC.',
    // The last part of a public name is letters, or a name in another script.
    'https://shop.ns-1',
    'https://agent.example.x7',
  ])('%s is never asked', async (agentUrl) => {
    const { keys, asked } = await ask(agentUrl);
    expect(keys).toBeNull();
    expect(asked).toEqual([]);
  });

  test.each([
    'https://agent.example',
    'https://svc.agent.example',
    'https://consul.io',
    'https://a.xn--p1ai',
  ])('%s is asked', async (agentUrl) => {
    expect((await ask(agentUrl)).asked).toHaveLength(1);
  });

  test.each([
    ['a redirect', () => new Response(null, { status: 302, headers: { location: 'https://a.example/' } })],
    ['not found', () => answer({ keys: [KEY] }, { status: 404 })],
    ['another good status', () => answer({ keys: [KEY] }, { status: 203 })],
    ['no body', () => new Response(null, { status: 200 })],
    ['text that is not JSON', () => answer('<!doctype html>')],
    ['JSON that is no list of keys', () => answer([KEY])],
    ['keys that are no list', () => answer({ keys: { 0: KEY } })],
    ['bytes that are not UTF-8', () => new Response(new Uint8Array([0x22, 0xff, 0x22]))],
    ['a network that fails', () => Promise.reject(new TypeError('failed'))],
    [
      'a body that breaks off',
      () => new Response(new ReadableStream({ pull: (stream) => stream.error(new Error('cut')) })),
    ],
  ])('%s gives null', async (_what, reply) => {
    expect((await ask('https://agent.example', reply)).keys).toBeNull();
  });

  test('an answer a fetch already followed to somewhere else gives null', async () => {
    const moved = answer({ keys: [KEY] });
    Object.defineProperty(moved, 'redirected', { value: true });
    expect((await ask('https://agent.example', () => moved)).keys).toBeNull();
  });

  test('an answer that is too large gives null, and is not read to its end', async () => {
    let sent = 0;
    const endless = (): Response =>
      new Response(
        new ReadableStream({
          pull(stream) {
            sent += 1000;
            stream.enqueue(new Uint8Array(1000).fill(32));
          },
        }),
      );
    expect((await ask('https://agent.example', endless, { maxBytes: 10_000 })).keys).toBeNull();
    expect(sent).toBeLessThan(20_000);
    const large = (): Response => answer({ keys: [KEY], more: 'x'.repeat(70_000) });
    expect((await ask('https://agent.example', large)).keys).toBeNull();
    expect((await ask('https://agent.example', large, { maxBytes: 100_000 })).keys).toEqual([KEY]);
  });

  test('a list with too many keys gives null', async () => {
    const many = (count: number) => () => answer({ keys: Array.from({ length: count }, () => KEY) });
    expect((await ask('https://agent.example', many(20))).keys).toHaveLength(20);
    expect((await ask('https://agent.example', many(21))).keys).toBeNull();
    expect((await ask('https://agent.example', many(3), { maxKeys: 2 })).keys).toBeNull();
  });

  test('an answer that never comes, and one that never ends, give null in time', async () => {
    const started = performance.now();
    const never = (): Promise<Response> => new Promise(() => undefined);
    const stuck = (): Response =>
      new Response(new ReadableStream({ pull: () => new Promise(() => undefined) }));
    for (const reply of [never, stuck]) {
      expect((await ask('https://agent.example', reply, { timeoutMs: 60 })).keys).toBeNull();
    }
    expect(performance.now() - started).toBeLessThan(2000);
  });

  test('a fetch that is given up on is told so', async () => {
    let told: AbortSignal | null | undefined;
    const directory = fetchDirectory(
      (_input, init) => {
        told = init?.signal;
        return new Promise(() => undefined);
      },
      { timeoutMs: 30 },
    );
    expect(await directory('https://agent.example')).toBeNull();
    expect(told?.aborted).toBe(true);
  });

  test('keys of other kinds are left out, and so is the test key whose private half is in print', async () => {
    const mixed = [KEY, { kty: 'RSA', n: 'x', e: 'AQAB' }, null, 'x', TEST_PUBLIC_KEY];
    expect((await ask('https://agent.example', () => answer({ keys: mixed }))).keys).toEqual([KEY]);
  });
});

/** Draft-ietf-webbotauth-httpsig-protocol-01, appendix B: a list may be signed by the keys in it. */
describe('a list that is signed', () => {
  const pairOf = async (): Promise<Jwk> => {
    const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
    if (!('privateKey' in pair)) throw new Error('Not a pair of keys.');
    return crypto.subtle.exportKey('jwk', pair.privateKey);
  };
  const NOW = Math.floor(Date.now() / 1000);
  const keysOf = (body: string): unknown => (JSON.parse(body) as { keys: unknown }).keys;
  /** What `agent.example` gives when it is asked, as `signDirectory` makes it unless a test changes it. */
  const served = async (body: string, headers: Record<string, string>, limits?: DirectoryLimits) =>
    (await ask('https://agent.example', () => new Response(body, { headers }), limits)).keys;

  /** A list signed by hand, so that each part of the signature can be left out or be wrong. */
  async function signedList(
    change: { components?: string; params?: string; by?: Jwk; keyId?: string; extra?: unknown[] } = {},
  ) {
    const own = await pairOf();
    const { d: _private, ...publicJwk } = own;
    const body = JSON.stringify({ keys: [publicJwk, ...(change.extra ?? [])] });
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(body)));
    const keyId = change.keyId ?? (await thumbprint(own));
    const input =
      `(${change.components ?? '"@authority";req "content-digest"'})` +
      `${change.params ?? `;created=${NOW - 5};expires=${NOW + 300}`};keyid="${keyId}"` +
      ';tag="http-message-signatures-directory"';
    const headers = { 'Content-Digest': `sha-256=:${toBase64(digest)}:` };
    const list = parseDictionary(`d=${input}`)?.get('d');
    if (list?.kind !== 'list') throw new Error('The test wrote a list that cannot be read.');
    const base = signatureBase(list, {
      headers,
      request: { method: 'GET', url: 'https://agent.example/', headers: {} },
    });
    const signature = await signBytes(change.by ?? own, utf8(base.ok ? base.text : ''));
    return {
      body,
      headers: { ...headers, 'Signature-Input': `d=${input}`, Signature: `d=:${toBase64(signature)}:` },
    };
  }

  test('is taken when it is as signDirectory makes it, with one key or with two', async () => {
    for (const privateJwks of [[await pairOf()], [await pairOf(), await pairOf()]]) {
      const { body, headers } = await signDirectory({ privateJwks, authority: 'agent.example' });
      expect(await served(body, headers)).toEqual(keysOf(body));
    }
  });

  test('is not taken from another host, or once its time is over', async () => {
    const privateJwks = [await pairOf()];
    const copied = await signDirectory({ privateJwks, authority: 'other.example' });
    expect(await served(copied.body, copied.headers)).toBeNull();
    const old = await signDirectory({
      privateJwks,
      authority: 'agent.example',
      ttlSeconds: 60,
      now: Date.now() - 120_000,
    });
    expect(await served(old.body, old.headers)).toBeNull();
    const later = await signDirectory({ privateJwks, authority: 'agent.example', now: Date.now() + 120_000 });
    expect(await served(later.body, later.headers)).toBeNull();
    // Two clocks are never quite the same.
    const soon = await signDirectory({ privateJwks, authority: 'agent.example', now: Date.now() + 5000 });
    expect(await served(soon.body, soon.headers)).toEqual(keysOf(soon.body));
  });

  test('is not taken when the list, its digest or a signature is another', async () => {
    const [one, two] = [await pairOf(), await pairOf()];
    const { body, headers } = await signDirectory({ privateJwks: [one, two], authority: 'agent.example' });
    expect(await served(`${body} `, headers)).toBeNull();
    expect(await served(body, { ...headers, 'Content-Digest': 'sha-256=:AAAA:' })).toBeNull();
    const { 'Content-Digest': _digest, ...without } = headers;
    expect(await served(body, without)).toBeNull();
    // The second of the two is broken, and the first is still good.
    const other = await signDirectory({ privateJwks: [one, two], authority: 'else.example' });
    const [first] = (headers.Signature ?? '').split(', ');
    const [, second] = (other.headers.Signature ?? '').split(', ');
    expect(await served(body, { ...headers, Signature: `${first}, ${second}` })).toBeNull();
    expect(await served(body, { ...headers, Signature: `${first}` })).toBeNull();
  });

  test('is not taken when its signature headers cannot be read', async () => {
    const { body, headers } = await signedList();
    expect(await served(body, { ...headers, 'Signature-Input': 'd=(' })).toBeNull();
    expect(await served(body, { ...headers, Signature: 'd=:%:' })).toBeNull();
    const { Signature: _signature, ...without } = headers;
    expect(await served(body, without)).toBeNull();
  });

  test('says so with a signature by a key of its own', async () => {
    const good = await signedList();
    expect(await served(good.body, good.headers)).toEqual(keysOf(good.body));
    const stranger = await signedList({ by: await pairOf() });
    expect(await served(stranger.body, stranger.headers)).toBeNull();
    const unknown = await signedList({ keyId: 'someone' });
    expect(await served(unknown.body, unknown.headers)).toBeNull();
  });

  test('has to sign the host, and both of its times', async () => {
    const wrong = [
      { components: '"content-digest"' },
      // Without `req` this would be the host of an answer, and an answer has none.
      { components: '"@authority" "content-digest"' },
      { params: `;created=${NOW}` },
      { params: `;expires=${NOW + 300}` },
      { params: `;created=${NOW};expires=${NOW - 1}` },
    ];
    for (const change of wrong) {
      const { body, headers } = await signedList(change);
      expect(await served(body, headers), JSON.stringify(change)).toBeNull();
    }
  });

  // Cloudflare's own example signs the host and nothing else, so lists in use are signed like that.
  test('may sign the host alone, which leaves the list to TLS', async () => {
    const { body, headers } = await signedList({ components: '"@authority";req' });
    expect(await served(body, headers)).toEqual(keysOf(body));
    const { 'Content-Digest': _digest, ...without } = headers;
    expect(await served(body, without)).toEqual(keysOf(body));
  });

  test('may be good for years', async () => {
    const { body, headers } = await signedList({ params: `;created=${NOW};expires=${NOW + 400_000_000}` });
    expect(await served(body, headers)).toEqual(keysOf(body));
  });

  test('is read past a signature for something else, or by a kind of key that is not read here', async () => {
    const plain = { keys: [KEY] };
    const other = { 'Signature-Input': 'x=("@status");created=1;tag="other"', Signature: 'x=:AAAA:' };
    expect(await served(JSON.stringify(plain), other)).toEqual([KEY]);
    const rsa = { kty: 'RSA', n: 'x', e: 'AQAB' };
    const mixed = await signedList({ extra: [rsa] });
    const by = (alg: string): Record<string, string> => ({
      ...mixed.headers,
      'Signature-Input': `${mixed.headers['Signature-Input']}, r=("@authority";req);created=${NOW};expires=${NOW + 9};keyid="r"${alg};tag="http-message-signatures-directory"`,
      Signature: `${mixed.headers.Signature}, r=:AAAA:`,
    });
    expect(await served(mixed.body, by(';alg="rsa-pss-sha512"'))).toHaveLength(1);
    expect(await served(mixed.body, by(''))).toHaveLength(1);
  });

  test('is taken with a signature by a key it does not hold only if it holds another kind, or a key twice', async () => {
    const [own, stranger] = [await pairOf(), await pairOf()];
    const { d: _own, ...mine } = own;
    const { d: _second, ...second } = await pairOf();
    const { headers } = await signDirectory({ privateJwks: [stranger], authority: 'agent.example' });
    const keys = async (list: unknown[]) => served(JSON.stringify({ keys: list }), headers);
    expect(await keys([mine])).toBeNull();
    expect(await keys([mine, second])).toBeNull();
    expect(await keys([mine, { kty: 'RSA', n: 'x', e: 'AQAB' }])).toEqual([mine]);
    expect(await keys([mine, mine])).toEqual([mine, mine]);
  });

  test('is checked with every key in it, the test key too, before that one is left out', async () => {
    const reply = (headers: Record<string, string>) => () => new Response(DIRECTORY.body, { headers });
    const keys = async (headers: Record<string, string>) =>
      (await ask(`https://${DIRECTORY.authority}`, reply(headers))).keys;
    expect(await keys(DIRECTORY.headers)).toEqual([]);
    expect(await keys({ ...DIRECTORY.headers, 'Content-Digest': 'sha-256=:AAAA:' })).toBeNull();
    const signed = await signDirectory({ privateJwks: [TEST_PRIVATE_KEY], authority: DIRECTORY.authority });
    expect(
      (
        await ask(
          `https://${DIRECTORY.authority}`,
          () => new Response(signed.body, { headers: signed.headers }),
        )
      ).keys,
    ).toEqual([]);
  });

  test('is asked for as it is, since the digest is over the bytes that are sent', async () => {
    const { asked } = await ask('https://agent.example');
    expect(new Headers(asked[0]?.init?.headers).get('accept-encoding')).toBe('identity');
  });
});
