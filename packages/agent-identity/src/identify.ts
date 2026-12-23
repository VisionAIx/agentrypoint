/** Who sent a request, as far as the request can show it. */
import { agentAddress } from './address.ts';
import { namedAgent } from './agents.ts';
import { thumbprint, verifyBytes } from './keys.ts';
import { AHEAD_SECONDS, Fields, integerOf, signatureBase } from './message.ts';
import { type InnerList, type Member, parseItem, utf8 } from './structured.ts';
import type {
  IdentifyOptions,
  Identity,
  IdentityReason,
  IncomingRequest,
  Jwk,
  KeyDirectory,
} from './types.ts';

const TAG = 'web-bot-auth';
/** The longest a signature may be good for: what the draft recommends as the most. */
const LONGEST_SECONDS = 86_400;
/** The most signatures a request may carry. */
const MOST_SIGNATURES = 8;
/** The most of them that are looked at, since each can name an address to fetch. */
const MOST_LOOKED_AT = 3;

/** A request whose headers have been gone through, once for all of its signatures. */
type ReadRequest = IncomingRequest & { headers: Fields };

type Checked = { agent: string; keyId: string } | { reason: IdentityReason };

const unverified = (reason: IdentityReason): Identity => ({
  status: 'unverified',
  agent: null,
  key_id: null,
  reason,
});

/** The agent the signature under `label` names, only if that signature covers it. */
function signedAgent(
  headers: Fields,
  label: string,
  list: InnerList,
): { agent: string } | { reason: IdentityReason } {
  if (headers.isTooLong('signature-agent')) return { reason: 'malformed' };
  const header = headers.value('signature-agent');
  if (header === null) return { reason: 'agent_not_covered' };
  const covers = (key: string | null): boolean =>
    list.items.some(({ bare, params }) => {
      if (bare.kind !== 'string' || bare.value !== 'signature-agent') return false;
      const named = params.get('key');
      return key === null ? params.size === 0 : params.size === 1 && named?.value === key;
    });

  let member: Member | undefined;
  if (header.startsWith('"')) {
    // The older form, one bare string, which is the one most agents send today.
    member = parseItem(header) ?? undefined;
    if (!member) return { reason: 'malformed' };
    if (!covers(null)) return { reason: 'agent_not_covered' };
  } else {
    const dictionary = headers.dictionary('signature-agent');
    if (!dictionary) return { reason: 'malformed' };
    member = dictionary.get(label);
    if (!member || !(covers(label) || covers(null))) return { reason: 'agent_not_covered' };
  }
  // The draft has a member that carries parameters left out of account.
  if (member.kind !== 'item' || member.bare.kind !== 'string' || member.params.size > 0) {
    return { reason: 'bad_agent_address' };
  }
  const agent = agentAddress(member.bare.value);
  return agent === null ? { reason: 'bad_agent_address' } : { agent };
}

/** The key the signature names, from those the agent publishes. */
async function keyFrom(
  directory: KeyDirectory,
  agent: string,
  keyId: string,
  now: number,
): Promise<{ key: Jwk } | { reason: IdentityReason }> {
  let keys: unknown;
  try {
    keys = await directory(agent);
  } catch {
    keys = null;
  }
  // What the caller's function gives can come from a store or from the network, whatever its type says.
  if (!Array.isArray(keys)) return { reason: 'no_directory' };
  for (const key of keys as Jwk[]) {
    // The name is worked out from the key itself: the one the list gives it is not taken on trust.
    if ((await thumbprint(key)) !== keyId) continue;
    if (key.use !== undefined && key.use !== 'sig') continue;
    const early = typeof key.nbf === 'number' && now < key.nbf;
    const late = typeof key.exp === 'number' && now >= key.exp;
    return early || late ? { reason: 'key_out_of_date' } : { key };
  }
  return { reason: 'unknown_key' };
}

/** One signature marked `web-bot-auth`. Everything that needs no connection is checked first. */
async function check(
  request: ReadRequest,
  label: string,
  list: InnerList,
  signature: Member | undefined,
  options: IdentifyOptions,
): Promise<Checked> {
  if (signature?.kind !== 'item' || signature.bare.kind !== 'bytes') return { reason: 'malformed' };
  if (signature.bare.value.length !== 64) return { reason: 'malformed' };
  const algorithm = list.params.get('alg');
  if (algorithm && algorithm.value !== 'ed25519') return { reason: 'wrong_algorithm' };

  const created = integerOf(list, 'created');
  const expires = integerOf(list, 'expires');
  const keyId = list.params.get('keyid');
  if (created === null || expires === null || keyId?.kind !== 'string')
    return { reason: 'missing_parameter' };

  const covered = list.items.filter((item) => item.params.size === 0).map((item) => item.bare.value);
  if (!covered.includes('@authority') && !covered.includes('@target-uri')) {
    return { reason: 'site_not_covered' };
  }
  const named = signedAgent(request.headers, label, list);
  if ('reason' in named) return named;

  const now = (options.now ?? Date.now()) / 1000;
  if (expires <= created) return { reason: 'malformed' };
  if (created > now + AHEAD_SECONDS) return { reason: 'not_yet_valid' };
  if (expires <= now) return { reason: 'expired' };
  if (expires - created > LONGEST_SECONDS) return { reason: 'too_long' };

  const base = signatureBase(list, request);
  if (!base.ok) return base;
  const found = await keyFrom(options.directory, named.agent, keyId.value, now);
  if ('reason' in found) return found;
  const good = await verifyBytes(found.key, signature.bare.value, utf8(base.text));
  return good ? { agent: named.agent, keyId: keyId.value } : { reason: 'signature_invalid' };
}

async function identify(request: IncomingRequest, options: IdentifyOptions): Promise<Identity> {
  const headers = new Fields(request.headers);
  if (!headers.has('signature-input') && !headers.has('signature')) {
    const agent = namedAgent(headers.value('user-agent'));
    return agent === null
      ? unverified('no_signature')
      : { status: 'likely_agent', agent, key_id: null, reason: 'name_only' };
  }
  const lists = headers.dictionary('signature-input');
  const values = headers.dictionary('signature');
  if (!lists || !values) return unverified('malformed');
  if (lists.size > MOST_SIGNATURES || values.size > MOST_SIGNATURES) return unverified('malformed');

  const read: ReadRequest = { method: request.method, url: request.url, headers };
  let first: IdentityReason | null = null;
  let looked = 0;
  for (const [label, list] of lists) {
    if (list.kind !== 'list') continue;
    const tag = list.params.get('tag');
    if (tag?.kind !== 'string' || tag.value !== TAG) continue;
    if (++looked > MOST_LOOKED_AT) break;
    const result = await check(read, label, list, values.get(label), options);
    if (!('reason' in result)) {
      return { status: 'verified', agent: result.agent, key_id: result.keyId, reason: 'signature_valid' };
    }
    first ??= result.reason;
  }
  return unverified(first ?? 'wrong_tag');
}

/**
 * Who sent this request. Never rejects: what cannot be read makes the request `unverified`.
 *
 * `verified` means that whoever holds a key published at `agent` signed this request for this site
 * within the last day. It does not mean that the agent behaves well, that a person sent it, or that
 * the request is the first with this signature: whoever saw it can send it again until it expires.
 *
 * A signature that cannot be shown to be good makes the request `unverified`, with the reason, even
 * when its user-agent names a known agent.
 */
export async function identifyRequest(request: IncomingRequest, options: IdentifyOptions): Promise<Identity> {
  try {
    return await identify(request, options);
  } catch {
    // Something that is not of the type it should be, such as headers given as text.
    return unverified('malformed');
  }
}
