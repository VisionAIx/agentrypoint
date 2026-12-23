/** Ed25519 keys as JSON Web Keys (RFC 8037), through the platform's own Web Crypto. */
import { toBase64, utf8 } from './structured.ts';
import type { Jwk, PublicJwk } from './types.ts';

/** 32 bytes in base64url, without padding: what both halves of an Ed25519 key are. */
const HALF = /^[A-Za-z0-9_-]{43}$/;

/** The platform's own type for a key. It has no name that Node, Workers and browsers all share. */
export type SigningKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

const base64url = (bytes: Uint8Array): string =>
  toBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

/** The public half of an Ed25519 key, or null when `jwk` is not one. Text from outside is not trusted to be a key. */
function publicHalf(jwk: unknown): string | null {
  if (typeof jwk !== 'object' || jwk === null) return null;
  const { kty, crv, x } = jwk as Jwk;
  return kty === 'OKP' && crv === 'Ed25519' && typeof x === 'string' && HALF.test(x) ? x : null;
}

/** A key's RFC 7638 thumbprint (SHA-256, base64url), or null when it is not an Ed25519 key. */
export async function thumbprint(jwk: Jwk): Promise<string | null> {
  const x = publicHalf(jwk);
  if (x === null) return null;
  // The members in this order, with no spaces: that exact text is what the RFC has hashed.
  const text = `{"crv":"Ed25519","kty":"OKP","x":"${x}"}`;
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(text))));
}

/** The key as a directory lists it, or null when it is not an Ed25519 key. */
export async function publicJwkOf(jwk: Jwk): Promise<PublicJwk | null> {
  const x = publicHalf(jwk);
  const kid = await thumbprint(jwk);
  return x === null || kid === null ? null : { kty: 'OKP', crv: 'Ed25519', kid, x, use: 'sig' };
}

/** Whether `signature` is by the holder of the key, over exactly these bytes. Never rejects. */
export async function verifyBytes(
  jwk: Jwk,
  signature: Uint8Array<ArrayBuffer>,
  data: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  const x = publicHalf(jwk);
  if (x === null) return false;
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: 'OKP', crv: 'Ed25519', x }, 'Ed25519', false, [
      'verify',
    ]);
    return await crypto.subtle.verify('Ed25519', key, signature, data);
  } catch {
    // Not a point on the curve, or a platform without Ed25519: not shown to be good.
    return false;
  }
}

/** Rejects when `privateJwk` is not an Ed25519 private key. */
export async function signBytes(
  privateJwk: Jwk,
  data: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.sign('Ed25519', await privateKey(privateJwk), data));
}

/** The key, ready to sign with. Its text is not kept, and no error repeats any part of it. */
export async function privateKey(privateJwk: Jwk): Promise<SigningKey> {
  const x = publicHalf(privateJwk);
  const d = x === null ? null : privateJwk.d;
  if (x !== null && typeof d === 'string' && HALF.test(d)) {
    try {
      const key = await crypto.subtle.importKey(
        'jwk',
        { kty: 'OKP', crv: 'Ed25519', x, d },
        'Ed25519',
        false,
        ['sign'],
      );
      // Platforms differ on whether they notice that the two halves are of different keys. Such a
      // key signs, and nobody can verify what it signed, so it is tried once here.
      const probe = utf8('agent-identity');
      const signature = new Uint8Array(await crypto.subtle.sign('Ed25519', key, probe));
      if (await verifyBytes(privateJwk, signature, probe)) return key;
    } catch {
      // Refused below, in words that carry nothing of the key.
    }
  }
  throw new Error('The signing key is not an Ed25519 private key in JWK form.');
}
