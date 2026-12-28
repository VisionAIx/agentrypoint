import { describe, expect, it } from 'vitest';
import { parseRobots, robotsVerdict } from './robots.ts';

const verdict = (text: string, token: string, path: string) => robotsVerdict(parseRobots(text), token, path);

describe('robots.txt', () => {
  it('allows everything when the file says nothing about an agent', () => {
    expect(verdict('', 'Claude-User', '/')).toEqual({ allowed: true, group: 'none', rule: null });
    expect(verdict('Sitemap: https://shop.example/sitemap.xml\n', 'Claude-User', '/')).toMatchObject({
      allowed: true,
      group: 'none',
    });
  });

  it('holds an agent to the group that names it, and to the group for every agent only when none does', () => {
    const text = [
      'User-agent: *',
      'Disallow: /',
      '',
      'User-agent: ChatGPT-User',
      'Allow: /',
      '',
      'User-agent: GPTBot',
      'Disallow: /products/',
    ].join('\n');
    expect(verdict(text, 'ChatGPT-User', '/products/a')).toEqual({
      allowed: true,
      group: 'named',
      rule: 'Allow: /',
    });
    expect(verdict(text, 'GPTBot', '/')).toEqual({ allowed: true, group: 'named', rule: null });
    expect(verdict(text, 'GPTBot', '/products/a')).toEqual({
      allowed: false,
      group: 'named',
      rule: 'Disallow: /products/',
    });
    expect(verdict(text, 'Claude-User', '/')).toEqual({ allowed: false, group: 'any', rule: 'Disallow: /' });
  });

  it('finds the group whatever the case of the name, and reads a name only as far as its token goes', () => {
    const text = 'user-AGENT: chatgpt-user/1.0 (+https://example.test)\nDISALLOW: /cart\n';
    expect(verdict(text, 'ChatGPT-User', '/cart')).toMatchObject({ allowed: false, group: 'named' });
    // A longer name is another agent: `ChatGPT-User` is not held to a group for `ChatGPT`.
    expect(verdict('User-agent: ChatGPT\nDisallow: /\n', 'ChatGPT-User', '/')).toMatchObject({
      allowed: true,
      group: 'none',
    });
  });

  it('gives several names on following lines one group, and puts together groups that name an agent twice', () => {
    const text = [
      'User-agent: GPTBot',
      'User-agent: ClaudeBot',
      'Disallow: /a',
      '',
      'User-agent: ClaudeBot',
      'Disallow: /b',
    ].join('\n');
    expect(verdict(text, 'GPTBot', '/a')).toMatchObject({ allowed: false });
    expect(verdict(text, 'GPTBot', '/b')).toMatchObject({ allowed: true });
    expect(verdict(text, 'ClaudeBot', '/a')).toMatchObject({ allowed: false });
    expect(verdict(text, 'ClaudeBot', '/b')).toMatchObject({ allowed: false });
  });

  it('lets the longest rule that matches decide, and an allow win over a disallow of the same length', () => {
    const text = [
      'User-agent: *',
      'Disallow: /products',
      'Allow: /products/public',
      'Disallow: /p',
      'Allow: /p',
    ].join('\n');
    expect(verdict(text, 'Claude-User', '/products/private')).toMatchObject({
      allowed: false,
      rule: 'Disallow: /products',
    });
    expect(verdict(text, 'Claude-User', '/products/public/a')).toMatchObject({
      allowed: true,
      rule: 'Allow: /products/public',
    });
    expect(verdict(text, 'Claude-User', '/page')).toMatchObject({ allowed: true, rule: 'Allow: /p' });
  });

  it('reads `*` as any run of characters and `$` as the end of the address', () => {
    const text = [
      'User-agent: *',
      'Disallow: /*?variant=',
      'Disallow: /*.json$',
      'Disallow: /search*sort',
    ].join('\n');
    expect(verdict(text, 'Claude-User', '/products/a?variant=1')).toMatchObject({ allowed: false });
    expect(verdict(text, 'Claude-User', '/products/a')).toMatchObject({ allowed: true });
    expect(verdict(text, 'Claude-User', '/products.json')).toMatchObject({ allowed: false });
    expect(verdict(text, 'Claude-User', '/products.json?page=2')).toMatchObject({ allowed: true });
    expect(verdict(text, 'Claude-User', '/search?q=a&sort=price')).toMatchObject({ allowed: false });
  });

  it('takes an empty disallow as no rule, and leaves out comments and lines it does not know', () => {
    const text = [
      '# Disallow: /',
      'User-agent: * # every agent',
      'Disallow:',
      'Crawl-delay: 10',
      'Content-Signal: search=yes, ai-train=no',
      'Disallow: /private # staff only',
    ].join('\r\n');
    expect(verdict(text, 'Claude-User', '/')).toMatchObject({ allowed: true, rule: null });
    expect(verdict(text, 'Claude-User', '/private/a')).toMatchObject({
      allowed: false,
      rule: 'Disallow: /private',
    });
  });

  it('ignores a rule that comes before any agent is named', () => {
    expect(verdict('Disallow: /\nUser-agent: *\nAllow: /\n', 'Claude-User', '/')).toMatchObject({
      allowed: true,
      rule: 'Allow: /',
    });
  });

  it('compares addresses however their characters were escaped', () => {
    const text = 'User-agent: *\nDisallow: /caf%c3%a9\nDisallow: /%7Euser\n';
    expect(verdict(text, 'Claude-User', '/café/menu')).toMatchObject({ allowed: false });
    expect(verdict(text, 'Claude-User', '/caf%C3%A9')).toMatchObject({ allowed: false });
    expect(verdict(text, 'Claude-User', '/~user/a')).toMatchObject({ allowed: false });
  });

  it('answers quickly for a rule made to be slow', () => {
    const pattern = `/${'*a'.repeat(400)}$`;
    const started = performance.now();
    expect(
      verdict(`User-agent: *\nDisallow: ${pattern}\n`, 'Claude-User', `/${'a'.repeat(4000)}b`),
    ).toMatchObject({
      allowed: true,
    });
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('reads a large file only as far as its limit', () => {
    const filler = `# ${'x'.repeat(98)}\n`.repeat(6000);
    const robots = parseRobots(`User-agent: *\nDisallow: /early\n${filler}Disallow: /late\n`);
    expect(robots.cut).toBe(true);
    expect(robotsVerdict(robots, 'Claude-User', '/early')).toMatchObject({ allowed: false });
    expect(robotsVerdict(robots, 'Claude-User', '/late')).toMatchObject({ allowed: true });
  });
});
