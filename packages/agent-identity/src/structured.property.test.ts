/**
 * The reader of structured fields, tried on text made at random.
 *
 * The text of a signature header comes from whoever sends the request, so the reader has to hold
 * on anything: read it or refuse it, never throw, and never read two different things out of one
 * exact form. The examples in `structured.test.ts` say what it reads. These say what it never does.
 */
import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { type Member, parseDictionary, parseItem, serialiseMember } from './structured.ts';

/** Text made of the pieces structured fields are written in, so that much of it can be read. */
const PIECES = [
  ...'abcxyz019_-.*=;,:?"\\() \t',
  'sig1',
  '"a b"',
  '"\\""',
  ':AAEC:',
  ':AAE:',
  '?1',
  '?0',
  '-0',
  '999999999999999',
  ';alg=',
  '=(',
  ' , ',
];
const fieldText = fc.array(fc.constantFrom(...PIECES), { maxLength: 40 }).map((parts) => parts.join(''));

/** A dictionary in the one exact form: each member as it is signed. */
const written = (members: Map<string, Member>): string =>
  [...members].map(([key, member]) => `${key}=${serialiseMember(member)}`).join(', ');

describe('the reader of structured fields, on text made at random', () => {
  test('any text is read or refused, and nothing is thrown', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.string({ unit: 'binary' }), fieldText), (text) => {
        expect(() => parseDictionary(text)).not.toThrow();
        expect(() => parseItem(text)).not.toThrow();
      }),
      { numRuns: 3000 },
    );
  });

  test('a dictionary that is read, written out in the exact form and read again, is the same', () => {
    let read = 0;
    fc.assert(
      fc.property(fieldText, (text) => {
        const first = parseDictionary(text);
        if (first === null) return;
        read += 1;
        const again = parseDictionary(written(first));
        expect(again).not.toBeNull();
        expect(written(again as Map<string, Member>)).toBe(written(first));
        expect([...(again as Map<string, Member>).keys()]).toEqual([...first.keys()]);
      }),
      { numRuns: 3000 },
    );
    // The property says nothing if the text made at random is never read.
    expect(read).toBeGreaterThan(50);
  });

  test('one item that is read, written out and read again, is the same', () => {
    let read = 0;
    fc.assert(
      fc.property(fieldText, (text) => {
        const first = parseItem(text);
        if (first === null) return;
        read += 1;
        const form = serialiseMember(first);
        const again = parseItem(form);
        expect(again).not.toBeNull();
        expect(serialiseMember(again as Member)).toBe(form);
      }),
      { numRuns: 3000 },
    );
    expect(read).toBeGreaterThan(50);
  });
});
