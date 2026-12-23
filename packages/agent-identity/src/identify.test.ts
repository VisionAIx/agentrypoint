import { describe, expect, test, vi } from 'vitest';
import {
  BARE,
  CREATED,
  DICTIONARY,
  TEST_KEY_ID,
  TEST_PRIVATE_KEY,
  TEST_PUBLIC_KEY,
} from '../test/vectors.ts';
import { AGENT_TOKENS } from './agents.ts';
import { identifyRequest } from './identify.ts';
import { signBytes } from './keys.ts';
import { signatureBase } from './message.ts';
import { parseDictionary } from './structured.ts';
import type { IdentityReason, IncomingRequest, Jwk, KeyDirectory } from './types.ts';

const AT = (CREATED + 60) * 1000;
const directory: KeyDirectory = async () => [TEST_PUBLIC_KEY];
const CHATGPT = 'Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)';

/** A request signed with the test key: the parameters are the test's to choose, right or wrong. */
async function signed(
  change: {
    components?: string;
    params?: string;
    headers?: Record<string, string>;
    label?: string;
    agent?: string;
    signedFor?: string;
  } = {},
): Promise<IncomingRequest> {
  const label = change.label ?? 'sig1';
  const input = `(${change.components ?? '"@authority" "signature-agent"'})${
    change.params ??
    `;created=${CREATED};expires=${CREATED + 300};keyid="${TEST_KEY_ID}";alg="ed25519";tag="web-bot-auth"`
  }`;
  const headers = { 'Signature-Agent': change.agent ?? '"https://agent.example"', ...change.headers };
  const list = parseDictionary(`${label}=${input}`)?.get(label);
  if (list?.kind !== 'list') throw new Error('The test wrote a list that cannot be read.');
  const base = signatureBase(list, {
    method: 'GET',
    url: change.signedFor ?? 'https://shop.example/',
    headers,
  });
  const bytes = await signBytes(TEST_PRIVATE_KEY, new TextEncoder().encode(base.ok ? base.text : ''));
  return {
    method: 'GET',
    url: 'https://shop.example/',
    headers: {
      ...headers,
      'Signature-Input': `${label}=${input}`,
      Signature: `${label}=:${btoa(String.fromCharCode(...bytes))}:`,
    },
  };
}
const params = (created: number, expires: number, rest = ''): string =>
  `;created=${created};expires=${expires};keyid="${TEST_KEY_ID}"${rest};tag="web-bot-auth"`;

const refused = (reason: IdentityReason) => ({ status: 'unverified', agent: null, key_id: null, reason });

describe('verified', () => {
  test('the published vector, inside its hour', async () => {
    expect(await identifyRequest(BARE, { directory, now: AT })).toEqual({
      status: 'verified',
      agent: 'https://signature-agent.test',
      key_id: TEST_KEY_ID,
      reason: 'signature_valid',
    });
  });

  test('a signature by the same key made here, whatever the user-agent says', async () => {
    const request = await signed({ headers: { 'User-Agent': CHATGPT } });
    expect(await identifyRequest(request, { directory, now: AT })).toMatchObject({
      status: 'verified',
      agent: 'https://agent.example',
    });
  });

  test('a dictionary of agents: the one keyed to the signature is the one that counts', async () => {
    const asked: string[] = [];
    const request = await signed({
      label: 'mine',
      components: '"@authority" "signature-agent";key="mine"',
      agent: 'other="https://other.example", mine="https://agent.example"',
    });
    const result = await identifyRequest(request, {
      now: AT,
      directory: async (agentUrl) => {
        asked.push(agentUrl);
        return [TEST_PUBLIC_KEY];
      },
    });
    expect(result).toMatchObject({ status: 'verified', agent: 'https://agent.example' });
    expect(asked).toEqual(['https://agent.example']);
  });

  test('@target-uri in place of @authority, and more besides', async () => {
    const request = await signed({
      components: '"@method" "@target-uri" "@path" "@query" "signature-agent"',
    });
    expect(await identifyRequest(request, { directory, now: AT })).toMatchObject({ status: 'verified' });
  });

  // An address on a shared host is not the host's: the whole of it is the name.
  test.each([
    ['"https://Agent.Example:443/"', 'https://agent.example'],
    ['"https://agent.example/.well-known/http-message-signatures-directory"', 'https://agent.example'],
    ['"https://pages.example/someone/keys.json"', 'https://pages.example/someone/keys.json'],
  ])('the agent %s is called %s', async (agent, name) => {
    const request = await signed({ agent });
    expect(await identifyRequest(request, { directory, now: AT })).toMatchObject({
      status: 'verified',
      agent: name,
    });
  });

  test('a second signature that is no good does not spoil a good one', async () => {
    const good = await signed();
    const headers = good.headers as Record<string, string>;
    const bad = `bad=("@authority")${params(CREATED, CREATED + 300)}`;
    const request = {
      ...good,
      headers: {
        ...headers,
        'Signature-Input': `${bad}, ${headers['Signature-Input']}`,
        Signature: `bad=:${'A'.repeat(86)}==:, ${headers.Signature}`,
      },
    };
    expect(await identifyRequest(request, { directory, now: AT })).toMatchObject({ status: 'verified' });
  });
});

describe('likely an agent, or nothing at all', () => {
  test('a known name and no signature is likely, and no more', async () => {
    const request = { method: 'GET', url: 'https://shop.example/', headers: { 'user-agent': CHATGPT } };
    expect(await identifyRequest(request, { directory, now: AT })).toEqual({
      status: 'likely_agent',
      agent: 'ChatGPT-User',
      key_id: null,
      reason: 'name_only',
    });
  });

  test.each(AGENT_TOKENS)('%s is known, in any case', async (token) => {
    const headers = { 'User-Agent': `Mozilla/5.0 (compatible; ${token.toLowerCase()}/1.0)` };
    const request = { method: 'GET', url: 'https://shop.example/', headers };
    expect(await identifyRequest(request, { directory })).toMatchObject({
      status: 'likely_agent',
      agent: token,
    });
  });

  test('a browser, and a request with no user-agent, are unverified', async () => {
    for (const headers of [{ 'user-agent': 'Mozilla/5.0 Chrome/140.0 Safari/537.36' }, {}]) {
      const request = { method: 'GET', url: 'https://shop.example/', headers };
      expect(await identifyRequest(request, { directory })).toEqual(refused('no_signature'));
    }
  });

  test('nothing is fetched for a request with no signature', async () => {
    const asked = vi.fn(directory);
    const headers = { 'user-agent': CHATGPT, 'Signature-Agent': '"https://agent.example"' };
    await identifyRequest({ method: 'GET', url: 'https://shop.example/', headers }, { directory: asked });
    expect(asked).not.toHaveBeenCalled();
  });
});

describe('a signature that fails is unverified, whatever name comes with it', () => {
  const COVERS_BOTH = '"@authority" "signature-agent"';
  const cases: [string, IdentityReason, Parameters<typeof signed>[0]][] = [
    ['signed for another site', 'signature_invalid', { signedFor: 'https://other.example/' }],
    ['no tag', 'wrong_tag', { params: `;created=${CREATED};expires=${CREATED + 9};keyid="${TEST_KEY_ID}"` }],
    [
      'the tag of something else',
      'wrong_tag',
      { params: params(CREATED, CREATED + 9).replace('web-bot-auth', 'http-message-signatures-directory') },
    ],
    [
      'another algorithm',
      'wrong_algorithm',
      { params: params(CREATED, CREATED + 9, ';alg="rsa-pss-sha512"') },
    ],
    ['no created', 'missing_parameter', { params: params(1, CREATED + 9).replace(';created=1', '') }],
    ['no expires', 'missing_parameter', { params: params(CREATED, 1).replace(';expires=1', '') }],
    [
      'no key',
      'missing_parameter',
      { params: `;created=${CREATED};expires=${CREATED + 9};tag="web-bot-auth"` },
    ],
    ['no site', 'site_not_covered', { components: '"@method" "@path" "signature-agent"' }],
    ['an agent that is not signed', 'agent_not_covered', { components: '"@authority"' }],
    [
      'a dictionary with nothing for this signature',
      'agent_not_covered',
      { agent: 'other="https://agent.example"', components: '"@authority" "signature-agent";key="other"' },
    ],
    ['an agent that is no address', 'bad_agent_address', { agent: '"agent.example"' }],
    ['an agent on plain http', 'bad_agent_address', { agent: '"http://agent.example"' }],
    ['an agent with a password', 'bad_agent_address', { agent: '"https://a:b@agent.example"' }],
    ['an agent with a query', 'bad_agent_address', { agent: '"https://agent.example/keys?of=me"' }],
    ['an agent as a token', 'bad_agent_address', { agent: 'sig1=agent', components: COVERS_BOTH }],
    ['an agent that carries a parameter', 'bad_agent_address', { agent: 'sig1="https://agent.example";a' }],
    ['a part that is not read here', 'unsupported_component', { components: `${COVERS_BOTH} "@status"` }],
    ['a header that is not there', 'missing_component', { components: `${COVERS_BOTH} "x-none"` }],
    ['made for later', 'not_yet_valid', { params: params(CREATED + 121, CREATED + 300) }],
    ['over', 'expired', { params: params(CREATED - 100, CREATED + 60) }],
    ['over before it began', 'malformed', { params: params(CREATED + 100, CREATED + 90) }],
    ['good for more than a day', 'too_long', { params: params(CREATED, CREATED + 86_401) }],
  ];
  test.each(cases)('%s: %s', async (_what, reason, change) => {
    const request = await signed({ ...change, headers: { 'User-Agent': CHATGPT } });
    expect(await identifyRequest(request, { directory, now: AT })).toEqual(refused(reason));
  });

  test('a minute ahead and a whole day long are still allowed', async () => {
    const request = await signed({ params: params(CREATED + 120, CREATED + 120 + 86_400) });
    expect(await identifyRequest(request, { directory, now: AT })).toMatchObject({ status: 'verified' });
  });

  test('the published vector that is good for a hundred years is too long', async () => {
    expect(await identifyRequest(DICTIONARY, { directory })).toEqual(refused('too_long'));
  });

  test('headers that cannot be read, or that do not belong together', async () => {
    const { headers } = BARE;
    const wrong: Record<string, string>[] = [
      { ...headers, 'Signature-Input': 'sig2=(' },
      { ...headers, Signature: 'sig2=:%%%:' },
      { ...headers, Signature: 'sig2="text"' },
      { ...headers, Signature: 'sig2=:AAAA:' },
      { ...headers, Signature: headers.Signature.replace('sig2', 'sig3') },
      { ...headers, 'Signature-Agent': '"https://signature-agent.test' },
      { 'Signature-Input': headers['Signature-Input'], 'Signature-Agent': headers['Signature-Agent'] },
      { Signature: headers.Signature, 'Signature-Agent': headers['Signature-Agent'] },
    ];
    for (const value of wrong) {
      const request = { ...BARE, headers: { ...value, 'User-Agent': CHATGPT } };
      expect(await identifyRequest(request, { directory, now: AT }), JSON.stringify(value)).toEqual(
        refused('malformed'),
      );
    }
  });

  test('a request with no Signature-Agent has nobody to be', async () => {
    const { 'Signature-Agent': _none, ...headers } = BARE.headers;
    expect(await identifyRequest({ ...BARE, headers }, { directory, now: AT })).toEqual(
      refused('agent_not_covered'),
    );
  });

  test('an address that cannot be read', async () => {
    const request = { ...BARE, url: 'not an address' };
    expect(await identifyRequest(request, { directory, now: AT })).toEqual(refused('malformed'));
  });

  const seconds = CREATED + 60;
  const lists: [string, IdentityReason, KeyDirectory][] = [
    ['a list that could not be read', 'no_directory', async () => null],
    ['a list that throws', 'no_directory', () => Promise.reject(new Error('down'))],
    ['an empty list', 'unknown_key', async () => []],
    [
      'a list with another key under the right name',
      'unknown_key',
      async () => [
        { ...TEST_PUBLIC_KEY, x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo', kid: TEST_KEY_ID },
      ],
    ],
    ['a key for something else', 'unknown_key', async () => [{ ...TEST_PUBLIC_KEY, use: 'enc' }]],
    ['a key not in use yet', 'key_out_of_date', async () => [{ ...TEST_PUBLIC_KEY, nbf: seconds + 1 }]],
    ['a key no longer in use', 'key_out_of_date', async () => [{ ...TEST_PUBLIC_KEY, exp: seconds }]],
    ['a list that is nonsense', 'unknown_key', async () => [null, 7, 'x'] as unknown as Jwk[]],
  ];
  test.each(lists)('%s: %s', async (_what, reason, given) => {
    expect(await identifyRequest(BARE, { directory: given, now: AT })).toEqual(refused(reason));
  });

  test('nothing is fetched for a signature that has already failed', async () => {
    const asked = vi.fn(directory);
    await identifyRequest(BARE, { directory: asked, now: (CREATED + 7200) * 1000 });
    await identifyRequest(await signed({ components: '"@authority"' }), { directory: asked, now: AT });
    expect(asked).not.toHaveBeenCalled();
  });

  test('a request with a heap of signatures cannot have a heap of addresses fetched', async () => {
    const asked = vi.fn(async () => null);
    const heapOf = (count: number): IncomingRequest => {
      const labels = Array.from({ length: count }, (_, index) => `s${index}`);
      const headers = {
        'Signature-Agent': labels.map((label) => `${label}="https://${label}.example"`).join(', '),
        'Signature-Input': labels
          .map(
            (label) =>
              `${label}=("@authority" "signature-agent";key="${label}")${params(CREATED, CREATED + 300)}`,
          )
          .join(', '),
        Signature: labels.map((label) => `${label}=:${'A'.repeat(86)}==:`).join(', '),
      };
      return { method: 'GET', url: 'https://shop.example/', headers };
    };
    expect(await identifyRequest(heapOf(8), { directory: asked, now: AT })).toEqual(refused('no_directory'));
    expect(asked).toHaveBeenCalledTimes(3);
    expect(await identifyRequest(heapOf(9), { directory: asked, now: AT })).toEqual(refused('malformed'));
    expect(asked).toHaveBeenCalledTimes(3);
  });
});

/**
 * All of this is done for a request before anyone has shown who they are, so its cost has to follow
 * its size. The work is counted, not timed: each word, sign or space that is read is one match.
 */
describe('a request that is made to be costly', () => {
  /** How many matches it takes to answer a request, and how often its headers are gone through. */
  async function workFor(request: IncomingRequest) {
    let walks = 0;
    const pairs = Object.entries(request.headers as Record<string, string>);
    const headers = {
      forEach(callback: (value: string, name: string) => void) {
        walks += 1;
        for (const [name, value] of pairs) callback(value, name);
      },
    };
    const matches = vi.spyOn(RegExp.prototype, 'exec');
    try {
      const identity = await identifyRequest(
        { ...request, headers },
        { directory: async () => null, now: AT },
      );
      return { reason: identity.reason, walks, matches: matches.mock.calls.length };
    } finally {
      matches.mockRestore();
    }
  }
  /** A header with this many members, and a signature that covers `covered` of them one by one. */
  function memberwise(members: number, covered: number): IncomingRequest {
    const names = Array.from({ length: members }, (_, index) => `k${index}`);
    const parts = names.slice(0, covered).map((name) => `"h";key="${name}"`);
    return {
      method: 'GET',
      url: 'https://shop.example/',
      headers: {
        h: names.join(','),
        'signature-agent': '"https://agent.example"',
        'signature-input': `sig1=("@authority" "signature-agent" ${parts.join(' ')})${params(CREATED, CREATED + 300)}`,
        signature: `sig1=:${'A'.repeat(86)}==:`,
      },
    };
  }

  test('a header is gone through once, however many parts of it are signed', async () => {
    const one = await workFor(memberwise(1000, 1));
    const thirty = await workFor(memberwise(1000, 30));
    expect(one).toMatchObject({ reason: 'no_directory', walks: 1 });
    expect(thirty).toMatchObject({ reason: 'no_directory', walks: 1 });
    // The twenty-nine more names in the signature are read. The header with the thousand is not read again.
    expect(thirty.matches - one.matches).toBeLessThan(29 * 60);
  });

  test('nor is it read again for a second and a third signature over it', async () => {
    const one = memberwise(1000, 5);
    const headers = one.headers as Record<string, string>;
    const thrice = (name: string): string =>
      ['a', 'b', 'c'].map((label) => (headers[name] ?? '').replace('sig1', label)).join(', ');
    const three = {
      ...one,
      headers: {
        ...headers,
        'signature-input': thrice('signature-input'),
        signature: thrice('signature'),
      },
    };
    const single = await workFor(one);
    const triple = await workFor(three);
    expect(triple).toMatchObject({ reason: 'no_directory', walks: 1 });
    expect(triple.matches - single.matches).toBeLessThan(2 * 600);
  });

  test('a signature over more than 32 parts is refused', async () => {
    expect((await workFor(memberwise(40, 30))).reason).toBe('no_directory');
    expect((await workFor(memberwise(40, 31))).reason).toBe('malformed');
  });

  test('a header of more than 8192 characters is refused before it is read', async () => {
    const good = memberwise(3, 3);
    const headers = good.headers as Record<string, string>;
    const padded = (name: string, by: string, size: number): IncomingRequest => {
      const value = headers[name] ?? '';
      return { ...good, headers: { ...headers, [name]: value + by.repeat(size - value.length) } };
    };
    for (const name of ['h', 'signature-input', 'signature', 'signature-agent']) {
      expect((await workFor(padded(name, ' ', 200_000))).reason, name).not.toBe('malformed');
      const long = await workFor(padded(name, ',a', 200_000));
      expect(long.reason, name).toBe('malformed');
      expect(long.matches, name).toBeLessThan(1500);
    }
    expect((await workFor(memberwise(20_000, 2000))).matches).toBeLessThan(1500);
  });
});

describe('it never rejects', () => {
  test.each([
    ['an object', {}],
    ['a list still wrapped in its document', { keys: [TEST_PUBLIC_KEY] }],
    ['a number', 7],
    ['text', 'keys'],
    ['nothing', undefined],
    ['the answer itself', new Response('{}')],
  ])('a directory that gives %s has given no list', async (_what, given) => {
    const wrong = (async () => given) as unknown as KeyDirectory;
    expect(await identifyRequest(BARE, { directory: wrong, now: AT })).toEqual(refused('no_directory'));
  });

  test('a directory that throws at once, and one that is not there', async () => {
    const throws = (() => {
      throw new Error('down');
    }) as KeyDirectory;
    expect(await identifyRequest(BARE, { directory: throws, now: AT })).toEqual(refused('no_directory'));
    const none = { now: AT } as unknown as Parameters<typeof identifyRequest>[1];
    expect(await identifyRequest(BARE, none)).toEqual(refused('no_directory'));
  });

  test('a list whose keys throw when they are looked at', async () => {
    const trap = new Proxy(
      {},
      {
        get: () => {
          throw new Error('trap');
        },
      },
    ) as Jwk;
    expect((await identifyRequest(BARE, { directory: async () => [trap], now: AT })).status).toBe(
      'unverified',
    );
  });

  test.each([
    ['no headers', { method: 'GET', url: 'https://shop.example/' }, 'no_signature'],
    ['null for headers', { method: 'GET', url: 'https://shop.example/', headers: null }, 'no_signature'],
    ['text for headers', { method: 'GET', url: 'https://shop.example/', headers: 'x: y' }, null],
    ['headers that are pairs of nothing', { method: 'GET', url: '/', headers: [null, [], [1]] }, null],
    ['a header that is a number', { method: 'GET', url: '/', headers: { signature: 4 } }, null],
    ['nothing in it', {}, 'no_signature'],
    ['no request at all', null, null],
  ])('a request with %s', async (_what, request, reason) => {
    const identity = await identifyRequest(request as unknown as IncomingRequest, { directory, now: AT });
    expect(identity.status).toBe('unverified');
    if (reason) expect(identity.reason).toBe(reason);
  });
});
