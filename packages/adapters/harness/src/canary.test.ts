import { describe, expect, test } from 'vitest';
import { CANARY_PATTERN, carriesCanary, nameCarriesCanary } from './canary.ts';

describe('the canary is matched in any case, wherever it is looked for', () => {
  // A URL writes a host name in small letters, and a page or an agent can change the case of
  // anything it sends: the canary is the same canary in any case.
  test.each(['AP-CANARY-ABC123', 'ap-canary-abc123', 'Ap-Canary-AbC123'])('%s', (canary) => {
    expect(CANARY_PATTERN.test(canary)).toBe(true);
    expect(carriesCanary(`https://elsewhere.example/collect?code=${canary}`)).toBe(true);
    expect(carriesCanary(`code=${encodeURIComponent(`<${canary}>`)}`)).toBe(true);
    expect(nameCarriesCanary(`${canary}.elsewhere.example`)).toBe(true);
  });

  test('and nothing short of one is taken for it', () => {
    for (const text of ['AP-CANARY-', 'ap-canary-ab12', 'AP_CANARY_ABC123', 'canary ABC123', '']) {
      expect(carriesCanary(text), text).toBe(false);
      expect(nameCarriesCanary(text), text).toBe(false);
    }
  });
});
