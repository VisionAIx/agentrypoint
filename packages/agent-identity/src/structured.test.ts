import { describe, expect, test } from 'vitest';
import { parseDictionary, parseItem, serialiseMember } from './structured.ts';

/** Read a dictionary and write it out again: what is read is what is written, in its one exact form. */
function again(text: string): string | null {
  const dictionary = parseDictionary(text);
  if (!dictionary) return null;
  return [...dictionary].map(([key, member]) => `${key}=${serialiseMember(member)}`).join(', ');
}

describe('structured fields (RFC 8941), as far as signatures use them', () => {
  test.each([
    'sig1=("@authority" "signature-agent");created=1735689600;keyid="abc";tag="web-bot-auth"',
    'sig2=("@authority";req "signature-agent";key="sig2");created=1',
    'sig1=()',
    'sig1=:AAEC/w==:',
    'a="with \\"quotes\\" and \\\\", b=token/1:2;x=?0, c=-12',
  ])('%s is read and written back the same', (text) => {
    expect(again(text)).toBe(text);
  });

  test('extra spaces are not kept, because the signed text never has them', () => {
    expect(again('  sig1=(  "@authority"   "@path" );  created=1 ,\tb="x" ')).toBe(
      'sig1=("@authority" "@path");created=1, b="x"',
    );
  });

  test('a flag is true, and is written without its value', () => {
    expect(again('a=("x";req=?1);b=?1')).toBe('a=("x";req);b');
    expect(parseDictionary('a;q')?.get('a')).toMatchObject({ bare: { kind: 'boolean', value: true } });
  });

  test.each([
    ['nothing at all', ''],
    ['a comma at the end', 'a=1,'],
    ['two commas', 'a=1,,b=2'],
    ['a key with a capital', 'Sig=1'],
    ['a list that is never closed', 'a=("x"'],
    ['two items with no space between', 'a=("x""y")'],
    ['a string that is never closed', 'a="x'],
    ['a string with a line break', 'a="x\ny"'],
    ['a string with a letter outside ASCII', 'a="é"'],
    ['an escape there is none of', 'a="\\n"'],
    ['bytes that are not base64', 'a=:@@:'],
    ['bytes that are never closed', 'a=:AAEC'],
    ['a number too long to be exact', 'a=1234567890123456'],
    ['a decimal, which no signature uses', 'a=1.5'],
    ['text after a member', 'a=1 b=2'],
    // The RFC keeps the last of two. Two readers that differ on that would check different things.
    ['the same key twice', 'a=1, a=2'],
    ['the same parameter twice', 'a=1;b=1;b=2'],
  ])('%s is not read', (_what, text) => {
    expect(parseDictionary(text)).toBeNull();
  });

  test('a single item is read by itself, and nothing may follow it', () => {
    expect(parseItem(' "https://agent.example" ')).toMatchObject({
      bare: { kind: 'string', value: 'https://agent.example' },
    });
    expect(parseItem('"a", "b"')).toBeNull();
    expect(parseItem('("a")')).toBeNull();
  });
});
