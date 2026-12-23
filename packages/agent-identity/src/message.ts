/** The text a signature is over (RFC 9421, section 2.5), and checking a signature against it. */
import { verifyBytes } from './keys.ts';
import {
  type InnerList,
  type Item,
  type Member,
  parseDictionary,
  serialiseMember,
  utf8,
} from './structured.ts';
import type { HeadersInput, IdentityReason, IncomingRequest, Jwk } from './types.ts';

/** A signed request, or a signed response together with the request it answers. */
export interface SignedMessage {
  headers: HeadersInput;
  /** For a request. */
  method?: string;
  url?: string;
  /** For a response: the request it answers. */
  request?: IncomingRequest;
}

export type Base = { ok: true; text: string } | { ok: false; reason: IdentityReason };

/** How far ahead of this clock a signature may say it was made: no two clocks are quite the same. */
export const AHEAD_SECONDS = 60;
/**
 * The longest a header may be that is read here, in characters. The usual ones take some hundreds. The
 * limits stand because a request is read before anyone has shown who they are.
 */
const LONGEST_HEADER = 8192;
/** The most parts of a message that one signature may cover. The usual number is two. */
const MOST_PARTS = 32;

/** Header names in lower case, each with its values in the order they came. */
function valuesOf(headers: HeadersInput): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const add = (name: string, value: string): void => {
    const key = name.toLowerCase();
    const held = found.get(key);
    if (held) held.push(value);
    else found.set(key, [value]);
  };
  // Text from outside a type checker: a message can come without any.
  if (headers === undefined || headers === null) return found;
  if (Symbol.iterator in headers) {
    for (const [name, value] of headers as Iterable<readonly [string, string]>) add(name, value);
  } else if (typeof headers.forEach === 'function') {
    (headers as Headers).forEach((value, name) => {
      add(name, value);
    });
  } else {
    for (const [name, value] of Object.entries(headers as Record<string, string | string[] | undefined>)) {
      for (const one of Array.isArray(value) ? value : [value]) if (one !== undefined) add(name, one);
    }
  }
  return found;
}

/**
 * The headers of one message. They are gone through once, and each is joined and parsed at most once,
 * however many signatures and covered parts ask for it. It can be given wherever headers can.
 */
export class Fields {
  readonly #values: ReadonlyMap<string, string[]>;
  readonly #texts = new Map<string, string | null>();
  readonly #dictionaries = new Map<string, Map<string, Member> | null>();

  constructor(headers: HeadersInput) {
    this.#values = valuesOf(headers);
  }

  static of(headers: HeadersInput): Fields {
    return headers instanceof Fields ? headers : new Fields(headers);
  }

  forEach(callback: (value: string, name: string) => void): void {
    for (const [name, values] of this.#values) for (const value of values) callback(value, name);
  }

  #text(name: string): string | null {
    const held = this.#texts.get(name);
    if (held !== undefined) return held;
    const text =
      this.#values
        .get(name)
        ?.map((value) => value.trim())
        .join(', ') ?? null;
    this.#texts.set(name, text);
    return text;
  }

  has(name: string): boolean {
    return this.#values.has(name);
  }

  /** Whether the header is there and is more than is read of any. */
  isTooLong(name: string): boolean {
    return (this.#text(name)?.length ?? 0) > LONGEST_HEADER;
  }

  /** The value as it is signed: each line trimmed, and joined with a comma. Null when it is not there or too long. */
  value(name: string): string | null {
    return this.isTooLong(name) ? null : this.#text(name);
  }

  /** The value as a dictionary. Null when it is not there or cannot be read as one. */
  dictionary(name: string): Map<string, Member> | null {
    let members = this.#dictionaries.get(name);
    if (members === undefined) {
      const text = this.value(name);
      members = text === null ? null : parseDictionary(text);
      this.#dictionaries.set(name, members);
    }
    return members;
  }
}

/** A whole number among a signature's parameters, or null. */
export function integerOf(list: InnerList, name: string): number | null {
  const bare = list.params.get(name);
  return bare?.kind === 'integer' ? bare.value : null;
}

const refuse = (reason: IdentityReason): Base => ({ ok: false, reason });
const HEADER_NAME = /^[a-z0-9!#$%&'*+.^_`|~-]+$/;
/** What a signed line may hold. A line break in a value would add a line of the sender's own making. */
const PRINTABLE = /^[\t -~]*$/;

/** A part of the request itself. Null for one that is not read here, or that this message has not. */
function derived(name: string, message: { method?: string; url?: string }): string | null {
  if (name === '@method') return message.method ?? null;
  if (message.url === undefined) return null;
  const url = new URL(message.url);
  switch (name) {
    case '@authority':
      return url.host;
    case '@target-uri':
      url.hash = '';
      return url.href;
    case '@path':
      return url.pathname;
    case '@query':
      return url.search || '?';
    default:
      return null;
  }
}

/** A message whose headers have been gone through. */
interface ReadMessage {
  method?: string;
  url?: string;
  headers: Fields;
  request?: ReadMessage;
}

function lineFor(item: Item, message: ReadMessage): Base {
  if (item.bare.kind !== 'string') return refuse('malformed');
  const name = item.bare.value;
  const part = name.startsWith('@');
  if (!part && !HEADER_NAME.test(name)) return refuse('malformed');

  let source = message;
  let member: string | null = null;
  for (const [param, bare] of item.params) {
    if (param === 'req' && bare.kind === 'boolean' && bare.value && message.request) source = message.request;
    else if (param === 'key' && bare.kind === 'string' && !part) member = bare.value;
    else return refuse('unsupported_component');
  }

  let value: string | null;
  if (part) {
    try {
      value = derived(name, source);
    } catch {
      return refuse('malformed');
    }
    if (value === null) return refuse('unsupported_component');
  } else {
    if (source.headers.isTooLong(name)) return refuse('malformed');
    value = source.headers.value(name);
    if (value !== null && member !== null) {
      const dictionary = source.headers.dictionary(name);
      if (!dictionary) return refuse('malformed');
      const found = dictionary.get(member);
      value = found ? serialiseMember(found) : null;
    }
    if (value === null) return refuse('missing_component');
  }
  if (!PRINTABLE.test(value)) return refuse('malformed');
  return { ok: true, text: `${serialiseMember(item)}: ${value}` };
}

/** The exact text a signature over these parts of the message is made from, or why there is none. */
export function signatureBase(list: InnerList, message: SignedMessage): Base {
  if (list.items.length > MOST_PARTS) return refuse('malformed');
  // Taken one by one: a `Request` has its parts on its prototype, where a spread does not see them.
  const { request } = message;
  const read: ReadMessage = { method: message.method, url: message.url, headers: Fields.of(message.headers) };
  if (request) {
    read.request = { method: request.method, url: request.url, headers: Fields.of(request.headers) };
  }
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const item of list.items) {
    // The order of a part's parameters makes it no other part.
    const name = [serialiseMember({ ...item, params: new Map() }), ...[...item.params.keys()].sort()].join(
      ';',
    );
    const key = item.params.get('key');
    const identity = key
      ? `${name}=${serialiseMember({ kind: 'item', bare: key, params: new Map() })}`
      : name;
    if (seen.has(identity)) return refuse('malformed');
    seen.add(identity);
    const line = lineFor(item, read);
    if (!line.ok) return line;
    lines.push(line.text);
  }
  lines.push(`"@signature-params": ${serialiseMember(list)}`);
  return { ok: true, text: lines.join('\n') };
}

/**
 * Whether the signature under `label` was made by the holder of `key` over this message. That and
 * nothing else: not when it was made, for how long, what for, or whose key it is. `identifyRequest`
 * asks all of that. This is for checking what one has signed oneself, such as a key directory.
 */
export async function verifySignature(message: SignedMessage, label: string, key: Jwk): Promise<boolean> {
  const headers = Fields.of(message.headers);
  const list = headers.dictionary('signature-input')?.get(label);
  const signature = headers.dictionary('signature')?.get(label);
  if (list?.kind !== 'list' || signature?.kind !== 'item' || signature.bare.kind !== 'bytes') return false;
  const algorithm = list.params.get('alg');
  if (algorithm && algorithm.value !== 'ed25519') return false;
  const base = signatureBase(list, { ...message, headers });
  return base.ok && verifyBytes(key, signature.bare.value, utf8(base.text));
}
