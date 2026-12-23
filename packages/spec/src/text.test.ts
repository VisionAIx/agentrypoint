import { describe, expect, it } from 'vitest';
import { dropTrailing } from './text.ts';

describe('dropTrailing', () => {
  it('drops every one of the characters from the end, and nothing else', () => {
    expect(dropTrailing('https://a.example//', '/')).toBe('https://a.example');
    expect(dropTrailing('/a/b/', '/')).toBe('/a/b');
    expect(dropTrailing('https://a.example/x.,;', '.,;')).toBe('https://a.example/x');
    expect(dropTrailing('abc', '/')).toBe('abc');
    expect(dropTrailing('///', '/')).toBe('');
    expect(dropTrailing('', '/')).toBe('');
  });

  it('takes no longer on text made to stall a regular expression', () => {
    const start = Date.now();
    expect(dropTrailing(`a${'/'.repeat(500_000)}b`, '/')).toHaveLength(500_002);
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
