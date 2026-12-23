/**
 * The published test vectors: draft-ietf-webbotauth-httpsig-protocol-01, appendix E.2, made with the
 * test key of RFC 9421, appendix B.1.4. The private half is printed in that document, so the key
 * proves nothing about anyone. For tests only.
 */
import type { Jwk } from '../src/types.ts';

export const TEST_PUBLIC_KEY: Jwk = {
  kty: 'OKP',
  crv: 'Ed25519',
  x: 'JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs',
};
export const TEST_PRIVATE_KEY: Jwk = {
  ...TEST_PUBLIC_KEY,
  d: 'n4Ni-HpISpVObnQMW0wOhCKROaIKqKtW_2ZYb2p9KcU',
};
export const TEST_KEY_ID = 'poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U';
export const CREATED = 1735689600;

/** E.2.2: `Signature-Agent` as a bare string, good for one hour. */
export const BARE = {
  method: 'GET',
  url: 'https://example.com/path/to/resource',
  headers: {
    'Signature-Agent': '"https://signature-agent.test"',
    'Signature-Input':
      'sig2=("@authority" "signature-agent");created=1735689600;keyid="poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U";alg="ed25519";expires=1735693200;nonce="e8N7S2MFd/qrd6T2R3tdfAuuANngKI7LFtKYI/vowzk4lAZYadIX6wW25MwG7DCT9RUKAJ0qVkU0mEeLElW1qg==";tag="web-bot-auth"',
    Signature:
      'sig2=:jdq0SqOwHdyHr9+r5jw3iYZH6aNGKijYp/EstF4RQTQdi5N5YYKrD+mCT1HA1nZDsi6nJKuHxUi/5Syp3rLWBA==:',
  },
};

/** E.2.1: `Signature-Agent` as a dictionary, good for 100 years. */
export const DICTIONARY = {
  method: 'GET',
  url: 'https://example.com/path/to/resource',
  headers: {
    'Signature-Agent': 'sig2="https://signature-agent.test"',
    'Signature-Input':
      'sig2=("@authority" "signature-agent";key="sig2");created=1735689600;keyid="poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U";alg="ed25519";expires=4889289600;nonce="n9p433xm+NJ3ph3upfBIGmsuwHw387YV7Q/F+6BSpGCVjYCqQw6rznNA8PVVLySrAWsv0hQtFioQb6E1YsauiA==";tag="web-bot-auth"',
    Signature:
      'sig2=:CGokAoY/FrPpyuzTe1Fb2kLTAH9Idw6qSFd1+D77r1firsMRCxeuLu5e6O+ek3zQgDMAzjiXtLVfqE00xnABCQ==:',
  },
};

/** E.2.3: a key directory's own answer, signed. */
export const DIRECTORY = {
  body: '{"keys":[{"kty":"OKP","crv":"Ed25519","kid":"poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U","x":"JrQLj5P_89iXES9-vFgrIy29clF9CC_oPPsw3c5D0bs","use":"sig"}]}',
  authority: 'signature-agent.test',
  expires: 4889289600,
  headers: {
    'Content-Digest': 'sha-256=:CADMT2aBdV/rqQr/NIru64ERQkCobVvllA4V0fLFDu0=:',
    'Signature-Input':
      'binding=("@authority";req "content-digest");created=1735689600;expires=4889289600;keyid="poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U";tag="http-message-signatures-directory"',
    Signature:
      'binding=:l6P8R67tm3kujAxbHWio7ll01qrEZ0dKD/WWlGhNYEmTnFZM8Wt0VQ9zqGfvo7T/UMkBxsigzChM1Gpz7gOVBg==:',
  },
};
