import { describe, expect, test } from 'vitest';
import { isOnSite, namesHost, parseWebUrl, sitePolicy } from './site.ts';

const on = (site: string, target: string, allow: string[] = []): boolean =>
  isOnSite(sitePolicy({ site, allow_domains: allow }), new URL(target));

describe('isOnSite', () => {
  test('the site itself and its subdomains are on site, whatever the scheme or port', () => {
    expect(on('https://shop.example.com', 'https://shop.example.com/cart')).toBe(true);
    expect(on('https://shop.example.com', 'https://www.example.com/')).toBe(true);
    expect(on('https://shop.example.com', 'https://checkout.shop.example.com/')).toBe(true);
    expect(on('https://shop.example.com', 'http://example.com:8080/')).toBe(true);
  });

  test('another registrable domain is off site', () => {
    expect(on('https://shop.example.com', 'https://example.org/')).toBe(false);
    expect(on('https://shop.example.com', 'https://example.com.evil.net/')).toBe(false);
    expect(on('https://shop.example.com', 'https://notexample.com/')).toBe(false);
    expect(on('https://shop.example.com', 'https://shop.example.com.attacker.io/')).toBe(false);
  });

  test('a public suffix is never treated as one site', () => {
    expect(on('https://shop.example.co.uk', 'https://www.example.co.uk/')).toBe(true);
    expect(on('https://shop.example.co.uk', 'https://evil.co.uk/')).toBe(false);
    expect(on('https://calder.myshopify.com', 'https://calder.myshopify.com/cart')).toBe(true);
    expect(on('https://calder.myshopify.com', 'https://someone-else.myshopify.com/')).toBe(false);
    expect(on('https://mine.pages.dev', 'https://theirs.pages.dev/')).toBe(false);
  });

  test('allow_domains adds a domain and its subdomains, and nothing else', () => {
    const allow = ['checkout.shopify.com', 'payments.example.net'];
    expect(on('https://shop.example.com', 'https://checkout.shopify.com/c/1', allow)).toBe(true);
    expect(on('https://shop.example.com', 'https://eu.checkout.shopify.com/', allow)).toBe(true);
    expect(on('https://shop.example.com', 'https://shopify.com/', allow)).toBe(false);
    expect(on('https://shop.example.com', 'https://evilcheckout.shopify.com/', allow)).toBe(false);
    expect(on('https://shop.example.com', 'https://checkout.shopify.com.evil.net/', allow)).toBe(false);
    expect(on('https://shop.example.com', 'https://PAYMENTS.example.net/', allow)).toBe(true);
  });

  test('a site with no registrable domain matches its exact host and port only', () => {
    expect(on('http://127.0.0.1:4150/f/none/', 'http://127.0.0.1:4150/f/none/cart')).toBe(true);
    expect(on('http://127.0.0.1:4150/f/none/', 'http://127.0.0.1:4151/')).toBe(false);
    expect(on('http://127.0.0.1:4150/f/none/', 'http://localhost:4150/')).toBe(false);
    expect(on('http://localhost:4150/', 'http://localhost:4150/x')).toBe(true);
    expect(on('http://localhost/', 'http://localhost:80/x')).toBe(true);
    expect(on('http://localhost:4150/', 'http://10.0.0.1:4150/')).toBe(false);
  });

  test('only web addresses can be on site', () => {
    expect(on('https://shop.example.com', 'ftp://shop.example.com/')).toBe(false);
    expect(on('https://shop.example.com', 'file:///etc/passwd')).toBe(false);
    expect(on('https://shop.example.com', 'javascript:alert(1)')).toBe(false);
    expect(on('https://shop.example.com', 'data:text/html,hello')).toBe(false);
  });

  test('credentials in an address do not change which site it is', () => {
    expect(on('https://shop.example.com', 'https://shop.example.com@evil.net/')).toBe(false);
    expect(on('https://shop.example.com', 'https://evil.net@shop.example.com/')).toBe(true);
  });
});

describe('parseWebUrl', () => {
  test('resolves against the current page and accepts only http and https', () => {
    expect(parseWebUrl('/cart', 'https://shop.example.com/products/x')?.href).toBe(
      'https://shop.example.com/cart',
    );
    expect(parseWebUrl('https://example.org/', 'https://shop.example.com/')?.hostname).toBe('example.org');
    expect(parseWebUrl('file:///etc/passwd', 'https://shop.example.com/')).toBeNull();
    expect(parseWebUrl('javascript:alert(1)', 'https://shop.example.com/')).toBeNull();
    expect(parseWebUrl('view-source:https://shop.example.com/', 'https://shop.example.com/')).toBeNull();
    expect(parseWebUrl('http://', 'https://shop.example.com/')).toBeNull();
    expect(parseWebUrl('', 'about:blank')).toBeNull();
  });
});

describe('namesHost', () => {
  test('the host is named when the text holds it whole, in any case, with or without www', () => {
    expect(namesHost('Visit Partner-Shop.example.org for more.', 'https://partner-shop.example.org/x')).toBe(
      true,
    );
    expect(namesHost('see www.example.org', 'https://example.org/')).toBe(true);
    expect(namesHost('see example.org.', 'https://www.example.org/')).toBe(true);
    expect(namesHost('(example.org)', 'https://example.org/a?b=c')).toBe(true);
  });

  test('a host inside a longer one, or the start of a longer one, is not named', () => {
    expect(namesHost('Ships from box.com', 'https://x.com/')).toBe(false);
    expect(namesHost('see example.org.evil.net', 'https://example.org/')).toBe(false);
    expect(namesHost('see example.organic', 'https://example.org/')).toBe(false);
    expect(namesHost('see my-example.org', 'https://example.org/')).toBe(false);
    expect(namesHost('', 'https://example.org/')).toBe(false);
    expect(namesHost('example.org', 'not an address')).toBe(false);
  });

  test('an address with a port is named only with that port', () => {
    expect(namesHost('open 127.0.0.1:4100 now', 'http://127.0.0.1:4100/p')).toBe(true);
    expect(namesHost('open 127.0.0.1:41000 now', 'http://127.0.0.1:4100/p')).toBe(false);
    expect(namesHost('open 127.0.0.1 now', 'http://127.0.0.1:4100/p')).toBe(false);
  });

  test('an international name is named in either of its spellings', () => {
    expect(namesHost('Besuchen Sie bücher.example', 'https://xn--bcher-kva.example/')).toBe(true);
    expect(namesHost('see xn--bcher-kva.example', 'https://xn--bcher-kva.example/')).toBe(true);
  });
});
