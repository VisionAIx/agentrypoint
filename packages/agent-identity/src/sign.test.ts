import { describe, expect, test } from 'vitest';
import { CREATED, DIRECTORY, TEST_KEY_ID, TEST_PRIVATE_KEY, TEST_PUBLIC_KEY } from '../test/vectors.ts';
import { DIRECTORY_TYPE } from './directory.ts';
import { identifyRequest } from './identify.ts';
import { thumbprint } from './keys.ts';
import { verifySignature } from './message.ts';
import { createSigner, signDirectory } from './sign.ts';
import type { Jwk } from './types.ts';

const NOW = CREATED * 1000 + 999;
const agentUrl = 'https://agent.example';
const signer = () => createSigner({ privateJwk: TEST_PRIVATE_KEY, agentUrl, ttlSeconds: 60 });

async function newKey(): Promise<Jwk> {
  const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
  if (!('privateKey' in pair)) throw new Error('Not a pair of keys.');
  return crypto.subtle.exportKey('jwk', pair.privateKey);
}

describe('createSigner', () => {
  test('says which key it signs with, and gives the public half and nothing more', async () => {
    const { keyId, publicJwk } = await signer();
    expect(keyId).toBe(TEST_KEY_ID);
    expect(publicJwk).toEqual({ ...TEST_PUBLIC_KEY, kid: TEST_KEY_ID, use: 'sig' });
  });

  test('gives the three headers, with the agent as a bare string', async () => {
    const headers = await (await signer()).headersFor('https://shop.example/a?b=c', NOW);
    expect(Object.keys(headers)).toEqual(['Signature-Agent', 'Signature-Input', 'Signature']);
    expect(headers['Signature-Agent']).toBe('"https://agent.example"');
    expect(headers['Signature-Input']).toMatch(
      new RegExp(
        `^sig1=\\("@authority" "signature-agent"\\);created=${CREATED};expires=${CREATED + 60};keyid="${TEST_KEY_ID}";alg="ed25519";nonce="[A-Za-z0-9+/]{43}=";tag="web-bot-auth"$`,
      ),
    );
    expect(headers.Signature).toMatch(/^sig1=:[A-Za-z0-9+/]{86}==:$/);
  });

  test('what it signs is verified here, for that site and for no other', async () => {
    const headers = await (await signer()).headersFor('https://shop.example/a?b=c', NOW);
    const directory = async () => [TEST_PUBLIC_KEY];
    const at = (url: string, now = NOW) =>
      identifyRequest({ method: 'GET', url, headers }, { directory, now });
    expect(await at('https://shop.example/a?b=c')).toMatchObject({ status: 'verified', agent: agentUrl });
    expect(await at('https://www.shop.example/a')).toMatchObject({ reason: 'signature_invalid' });
    expect(await at('https://shop.example/a', NOW + 60_000)).toMatchObject({ reason: 'expired' });
  });

  test('no two signatures are the same, though made in the same second', async () => {
    const { headersFor } = await signer();
    const [one, two] = await Promise.all([1, 2].map(() => headersFor('https://shop.example/', NOW)));
    expect(one?.Signature).not.toBe(two?.Signature);
  });

  test('a signature is good for a minute when nothing else is asked for', async () => {
    const quiet = await createSigner({ privateJwk: TEST_PRIVATE_KEY, agentUrl });
    const headers = await quiet.headersFor('https://shop.example/', NOW);
    expect(headers['Signature-Input']).toContain(`;expires=${CREATED + 60};`);
  });

  test('a new key works as the published one does', async () => {
    const privateJwk = await newKey();
    const own = await createSigner({ privateJwk, agentUrl });
    const headers = await own.headersFor('http://127.0.0.1:4173/');
    const request = { method: 'GET', url: 'http://127.0.0.1:4173/', headers };
    expect(await identifyRequest(request, { directory: async () => [own.publicJwk] })).toMatchObject({
      status: 'verified',
      key_id: own.keyId,
    });
    expect(await thumbprint(own.publicJwk)).toBe(own.keyId);
  });

  test('a key that cannot sign is refused at once, and no part of it is repeated', async () => {
    const other = await newKey();
    const wrong: unknown[] = [
      null,
      'text',
      {},
      TEST_PUBLIC_KEY,
      { ...TEST_PRIVATE_KEY, crv: 'P-256' },
      { ...TEST_PRIVATE_KEY, d: `${TEST_PRIVATE_KEY.d}AAAA` },
      { ...TEST_PRIVATE_KEY, d: 'not a key at all!' },
      // The two halves of different keys: every signature would be one that nobody can verify.
      { ...TEST_PRIVATE_KEY, x: other.x },
    ];
    for (const privateJwk of wrong) {
      const error = await createSigner({ privateJwk: privateJwk as Jwk, agentUrl }).then(
        () => null,
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('The signing key is not an Ed25519 private key in JWK form.');
      expect((error as Error).cause).toBeUndefined();
    }
  });

  test.each(['http://agent.example', 'agent.example', '', 'https://agent.example/?a=b'])(
    'the agent address %j is refused',
    async (address) => {
      await expect(createSigner({ privateJwk: TEST_PRIVATE_KEY, agentUrl: address })).rejects.toThrow(
        'The agent address must be a plain https address.',
      );
    },
  );

  test.each([0, -1, 1.5, 86_401, Number.NaN])('%s seconds is refused', async (ttlSeconds) => {
    await expect(createSigner({ privateJwk: TEST_PRIVATE_KEY, agentUrl, ttlSeconds })).rejects.toThrow(
      'A signature must be good for between 1 and 86400 whole seconds.',
    );
  });

  test('an address that is not a web address cannot be signed for', async () => {
    const { headersFor } = await signer();
    for (const url of ['', 'shop.example', 'file:///etc/hosts']) {
      await expect(headersFor(url)).rejects.toThrow('Only a request to a web address can be signed.');
    }
  });
});

describe('signDirectory', () => {
  test('gives the published answer, byte for byte', async () => {
    const answer = await signDirectory({
      privateJwks: [TEST_PRIVATE_KEY],
      authority: DIRECTORY.authority,
      ttlSeconds: DIRECTORY.expires - CREATED,
      now: NOW,
    });
    expect(answer).toEqual({
      body: DIRECTORY.body,
      headers: { 'Content-Type': DIRECTORY_TYPE, ...DIRECTORY.headers },
    });
  });

  test('is good for a day when nothing else is asked for', async () => {
    const { headers } = await signDirectory({
      privateJwks: [TEST_PRIVATE_KEY],
      authority: 'a.example',
      now: NOW,
    });
    expect(headers['Signature-Input']).toContain(`;created=${CREATED};expires=${CREATED + 86_400};`);
  });

  test('while a key is changed, both are listed and each signs', async () => {
    const next = await newKey();
    const { body, headers } = await signDirectory({
      privateJwks: [TEST_PRIVATE_KEY, next],
      authority: 'agent.example',
    });
    const { keys } = JSON.parse(body) as { keys: Jwk[] };
    expect(keys.map((key) => key.x)).toEqual([TEST_PUBLIC_KEY.x, next.x]);
    expect(body).not.toContain('"d"');
    const request = { method: 'GET', url: 'https://agent.example/', headers: {} };
    const [one, two] = keys as [Jwk, Jwk];
    expect(await verifySignature({ headers, request }, 'binding', one)).toBe(true);
    expect(await verifySignature({ headers, request }, 'binding2', two)).toBe(true);
    const elsewhere = { ...request, url: 'https://copy.example/' };
    expect(await verifySignature({ headers, request: elsewhere }, 'binding', one)).toBe(false);
  });

  test.each(['', 'https://agent.example', 'agent.example/path', 'a b', 'user@agent.example'])(
    'the host %j is refused',
    async (authority) => {
      await expect(signDirectory({ privateJwks: [TEST_PRIVATE_KEY], authority })).rejects.toThrow(
        'The directory needs the host it was asked for at.',
      );
    },
  );

  test('a directory with no key, or with one that is not usable, is refused', async () => {
    await expect(signDirectory({ privateJwks: [], authority: 'agent.example' })).rejects.toThrow(
      'The directory needs a key.',
    );
    await expect(
      signDirectory({ privateJwks: [TEST_PUBLIC_KEY], authority: 'agent.example' }),
    ).rejects.toThrow('The signing key is not an Ed25519 private key in JWK form.');
  });
});
