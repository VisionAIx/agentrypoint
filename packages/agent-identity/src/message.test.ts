import { describe, expect, test } from 'vitest';
import { BARE, CREATED, DICTIONARY, DIRECTORY, TEST_KEY_ID, TEST_PUBLIC_KEY } from '../test/vectors.ts';
import { thumbprint } from './keys.ts';
import { type SignedMessage, signatureBase, verifySignature } from './message.ts';
import { parseDictionary } from './structured.ts';

const directoryAnswer: SignedMessage = {
  headers: DIRECTORY.headers,
  request: {
    method: 'GET',
    url: `https://${DIRECTORY.authority}/.well-known/http-message-signatures-directory`,
    headers: {},
  },
};

/** The text that is signed, for a request whose `Signature-Input` covers `components`. */
function base(components: string, message: Partial<SignedMessage> = {}): ReturnType<typeof signatureBase> {
  const list = parseDictionary(`s=(${components});created=1`)?.get('s');
  if (list?.kind !== 'list') throw new Error('The test wrote a list that cannot be read.');
  return signatureBase(list, {
    method: 'GET',
    url: 'https://Shop.Example:443/a%20b/?q=1&r=%C3%A9#part',
    headers: {},
    ...message,
  });
}
const lines = (components: string, message?: Partial<SignedMessage>): string[] => {
  const result = base(components, message);
  if (!result.ok) throw new Error(result.reason);
  return result.text.split('\n');
};

describe('the published vectors', () => {
  test('the thumbprint of the published key is the one the vectors name', async () => {
    expect(await thumbprint(TEST_PUBLIC_KEY)).toBe(TEST_KEY_ID);
  });

  test.each([
    ['the bare string', BARE, 'sig2'],
    ['the dictionary', DICTIONARY, 'sig2'],
    ['a signed directory', directoryAnswer, 'binding'],
  ])('%s verifies', async (_what, message, label) => {
    expect(await verifySignature(message, label, TEST_PUBLIC_KEY)).toBe(true);
  });

  test('the signed text is the one the document prints', () => {
    const list = parseDictionary(DICTIONARY.headers['Signature-Input'])?.get('sig2');
    if (list?.kind !== 'list') throw new Error('not a list');
    const result = signatureBase(list, DICTIONARY);
    expect(result.ok && result.text.split('\n').slice(0, 2)).toEqual([
      '"@authority": example.com',
      '"signature-agent";key="sig2": "https://signature-agent.test"',
    ]);
  });

  test('one changed character anywhere that is signed does not verify', async () => {
    const changed = (name: keyof typeof BARE.headers, from: string, to: string): SignedMessage => {
      const value = BARE.headers[name];
      expect(value).toContain(from);
      return { ...BARE, headers: { ...BARE.headers, [name]: value.replace(from, to) } };
    };
    const wrong: SignedMessage[] = [
      { ...BARE, url: 'https://example.org/path/to/resource' },
      { ...BARE, url: 'https://example.com:8443/path/to/resource' },
      changed('Signature-Agent', 'agent.test', 'agent.tesT'),
      changed('Signature-Input', `created=${CREATED}`, `created=${CREATED + 1}`),
      changed('Signature-Input', 'expires=1735693200', 'expires=1735693201'),
      changed('Signature-Input', 'nonce="e8', 'nonce="e9'),
      changed('Signature', 'jdq0', 'jdq1'),
    ];
    for (const message of wrong) expect(await verifySignature(message, 'sig2', TEST_PUBLIC_KEY)).toBe(false);
  });

  test('what is not signed may differ: this signature fits any path on the site', async () => {
    const other = { ...BARE, method: 'POST', url: 'https://example.com/elsewhere?x=1' };
    expect(await verifySignature(other, 'sig2', TEST_PUBLIC_KEY)).toBe(true);
  });

  test('another label, another key and a key that is no key do not verify', async () => {
    expect(await verifySignature(BARE, 'sig1', TEST_PUBLIC_KEY)).toBe(false);
    const other = { ...TEST_PUBLIC_KEY, x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo' };
    expect(await verifySignature(BARE, 'sig2', other)).toBe(false);
    for (const key of [{}, { ...TEST_PUBLIC_KEY, x: 'short' }, { ...TEST_PUBLIC_KEY, crv: 'P-256' }]) {
      expect(await verifySignature(BARE, 'sig2', key)).toBe(false);
    }
  });

  test('a signature that says it is of another kind is not tried as Ed25519', async () => {
    const input = BARE.headers['Signature-Input'].replace('alg="ed25519"', 'alg="hmac-sha256"');
    const message = { ...BARE, headers: { ...BARE.headers, 'Signature-Input': input } };
    expect(await verifySignature(message, 'sig2', TEST_PUBLIC_KEY)).toBe(false);
  });
});

describe('the signed text (RFC 9421, 2.5)', () => {
  test('the parts of the request, each in its one exact form', () => {
    expect(lines('"@method" "@authority" "@target-uri" "@path" "@query"', { method: 'POST' })).toEqual([
      '"@method": POST',
      // Lower-case, and without the port that goes without saying.
      '"@authority": shop.example',
      // Without the fragment, which is never sent.
      '"@target-uri": https://shop.example/a%20b/?q=1&r=%C3%A9',
      '"@path": /a%20b/',
      '"@query": ?q=1&r=%C3%A9',
      '"@signature-params": ("@method" "@authority" "@target-uri" "@path" "@query");created=1',
    ]);
  });

  test('a port that is not the usual one is part of the authority, and no query is a question mark', () => {
    expect(lines('"@authority" "@query"', { url: 'http://127.0.0.1:4173/' }).slice(0, 2)).toEqual([
      '"@authority": 127.0.0.1:4173',
      '"@query": ?',
    ]);
  });

  test.each([
    ['an object, as Node gives it', { 'X-One': ' a ', 'x-two': ['b', ' c'] }],
    [
      'a Headers',
      new Headers([
        ['x-one', 'a'],
        ['X-Two', 'b'],
        ['x-two', 'c'],
      ]),
    ],
    [
      'a list of pairs',
      [
        ['X-ONE', 'a'],
        ['x-two', 'b '],
        ['X-Two', 'c'],
      ] as [string, string][],
    ],
  ])('headers are read from %s: trimmed, and several of one name joined', (_what, headers) => {
    expect(lines('"x-one" "x-two"', { headers }).slice(0, 2)).toEqual(['"x-one": a', '"x-two": b, c']);
  });

  test('one member of a dictionary header, by its key', () => {
    const headers = { 'x-dict': 'a=1;p, b=("x"  "y");q=:AA==:' };
    expect(lines('"x-dict";key="a" "x-dict";key="b"', { headers }).slice(0, 2)).toEqual([
      '"x-dict";key="a": 1;p',
      '"x-dict";key="b": ("x" "y");q=:AA==:',
    ]);
  });

  test.each([
    ['a header the request does not have', '"x-none"', 'missing_component'],
    ['a member the header does not have', '"x-dict";key="z"', 'missing_component'],
    ['a member of a header that is no dictionary', '"x-one";key="a"', 'malformed'],
    ['a part of the request that is not read here', '"@request-target"', 'unsupported_component'],
    ['one query parameter', '"@query-param";name="q"', 'unsupported_component'],
    ['a status, which a request has not', '"@status"', 'unsupported_component'],
    ['the other ways to write a header', '"x-one";bs', 'unsupported_component'],
    ['a part of the request that a request answers', '"@authority";req', 'unsupported_component'],
    ['the parameters themselves', '"@signature-params"', 'unsupported_component'],
    ['the same part twice', '"@path" "@path"', 'malformed'],
    ['a header name with a capital', '"X-One"', 'malformed'],
    ['a name that is not text', 'token', 'malformed'],
    ['a header that would add a line of its own', '"x-lines"', 'malformed'],
    ['a header with letters outside ASCII', '"x-accent"', 'malformed'],
  ])('%s is refused', (_what, components, reason) => {
    const headers = { 'x-one': '"a', 'x-dict': 'a=1', 'x-lines': 'a\n"@path": /b', 'x-accent': 'é' };
    expect(base(components, { headers })).toEqual({ ok: false, reason });
  });
});
