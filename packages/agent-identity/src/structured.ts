/**
 * Structured fields (RFC 8941), as far as signature headers use them: dictionaries, inner lists and
 * parameters, with whole numbers, strings, tokens, flags and bytes. A decimal is not read: nothing a
 * signature needs is one.
 *
 * Text that breaks a rule is not read at all, and neither is a key given twice. The RFC keeps the
 * last of two, but a second reader that kept the first would be checking something else than this one.
 */

export type Bare =
  | { kind: 'integer'; value: number }
  | { kind: 'string'; value: string }
  | { kind: 'token'; value: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'bytes'; value: Uint8Array<ArrayBuffer> };
export type Params = ReadonlyMap<string, Bare>;
export interface Item {
  kind: 'item';
  bare: Bare;
  params: Params;
}
export interface InnerList {
  kind: 'list';
  items: Item[];
  params: Params;
}
export type Member = Item | InnerList;

const KEY = /[a-z*][a-z0-9_.*-]*/y;
const INTEGER = /-?\d{1,15}(?![\d.])/y;
const TOKEN = /[A-Za-z*][\w!#$%&'*+.^`|~:/-]*/y;
/** What may stand between the quotes: printable ASCII, with only `"` and `\` escaped. */
const STRING = /"((?:(?!["\\])[ -~]|\\["\\])*)"/y;
const BYTES = /:([A-Za-z0-9+/]*={0,2}):/y;
const FLAG = /\?([01])/y;
const SPACES = / */y;
const BLANKS = /[ \t]*/y;

/** Thrown and caught in this file only: the text breaks a rule. */
class Unreadable extends Error {}

class Reader {
  readonly #text: string;
  #at = 0;

  constructor(text: string) {
    this.#text = text;
  }

  get done(): boolean {
    return this.#at >= this.#text.length;
  }

  /** The text `pattern` matches here, or its first group when it has one. Null when it does not match. */
  #take(pattern: RegExp): string | null {
    pattern.lastIndex = this.#at;
    const match = pattern.exec(this.#text);
    if (!match) return null;
    this.#at = pattern.lastIndex;
    return match[1] ?? match[0];
  }

  /** Step over one character, if it is the next one. */
  skip(character: string): boolean {
    if (this.#text[this.#at] !== character) return false;
    this.#at += 1;
    return true;
  }

  spaces(): boolean {
    return this.#take(SPACES) !== '';
  }

  blanks(): void {
    this.#take(BLANKS);
  }

  key(): string {
    const key = this.#take(KEY);
    if (key === null) throw new Unreadable();
    return key;
  }

  #bare(): Bare {
    const integer = this.#take(INTEGER);
    if (integer !== null) return { kind: 'integer', value: Number(integer) };
    const string = this.#take(STRING);
    if (string !== null) return { kind: 'string', value: string.replace(/\\(.)/g, '$1') };
    const token = this.#take(TOKEN);
    if (token !== null) return { kind: 'token', value: token };
    const flag = this.#take(FLAG);
    if (flag !== null) return { kind: 'boolean', value: flag === '1' };
    const bytes = this.#take(BYTES);
    if (bytes !== null) return { kind: 'bytes', value: fromBase64(bytes) };
    throw new Unreadable();
  }

  params(): Params {
    const params = new Map<string, Bare>();
    while (this.skip(';')) {
      this.spaces();
      const key = this.key();
      if (params.has(key)) throw new Unreadable();
      params.set(key, this.skip('=') ? this.#bare() : { kind: 'boolean', value: true });
    }
    return params;
  }

  item(): Item {
    return { kind: 'item', bare: this.#bare(), params: this.params() };
  }

  member(): Member {
    if (!this.skip('(')) return this.item();
    const items: Item[] = [];
    this.spaces();
    while (!this.skip(')')) {
      items.push(this.item());
      if (this.spaces()) continue;
      if (!this.skip(')')) throw new Unreadable();
      break;
    }
    return { kind: 'list', items, params: this.params() };
  }
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    throw new Unreadable();
  }
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function read<T>(text: string, how: (reader: Reader) => T): T | null {
  const reader = new Reader(text);
  try {
    reader.spaces();
    const value = how(reader);
    reader.spaces();
    return reader.done ? value : null;
  } catch (error) {
    if (error instanceof Unreadable) return null;
    throw error;
  }
}

/** A dictionary, its members in the order given. Null when it cannot be read, or holds nothing. */
export function parseDictionary(text: string): Map<string, Member> | null {
  return read(text, (reader) => {
    const members = new Map<string, Member>();
    do {
      reader.blanks();
      const key = reader.key();
      if (members.has(key)) throw new Unreadable();
      members.set(
        key,
        reader.skip('=')
          ? reader.member()
          : { kind: 'item', bare: { kind: 'boolean', value: true }, params: reader.params() },
      );
      reader.blanks();
    } while (reader.skip(','));
    return members;
  });
}

/** One item by itself. Null when it cannot be read. */
export function parseItem(text: string): Item | null {
  return read(text, (reader) => reader.item());
}

/** Text as bytes, in a buffer that Web Crypto takes whichever platform's types are in use. */
export const utf8 = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(new TextEncoder().encode(text));

export function toBase64(bytes: Uint8Array): string {
  return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
}

function serialiseBare(bare: Bare): string {
  switch (bare.kind) {
    case 'string':
      return `"${bare.value.replace(/["\\]/g, '\\$&')}"`;
    case 'boolean':
      return bare.value ? '?1' : '?0';
    case 'bytes':
      return `:${toBase64(bare.value)}:`;
    default:
      return String(bare.value);
  }
}

function serialiseParams(params: Params): string {
  return [...params]
    .map(([key, bare]) =>
      bare.kind === 'boolean' && bare.value ? `;${key}` : `;${key}=${serialiseBare(bare)}`,
    )
    .join('');
}

/** An item or a list in the one exact form the RFC gives it, which is the form that is signed. */
export function serialiseMember(member: Member): string {
  const value =
    member.kind === 'list' ? `(${member.items.map(serialiseMember).join(' ')})` : serialiseBare(member.bare);
  return `${value}${serialiseParams(member.params)}`;
}
