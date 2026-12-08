/**
 * Which addresses count as "the tested site". Pure: no lookups and no browser.
 *
 * A top-level navigation is allowed only inside the journey site's registrable domain (the part a
 * person registers, such as `example.co.uk`) or a domain the journey file lists in `allow_domains`.
 * The public suffix list decides what is registrable, so `someone-else.myshopify.com` is not the
 * same site as `calder.myshopify.com`.
 */
import { domainToUnicode } from 'node:url';
import type { Journey } from '@agentrypoint/spec';
import { getDomain } from 'tldts';
import { normaliseHost } from './net.ts';

export interface SitePolicy {
  /** The site's host, lower-case, without brackets. */
  host: string;
  /** The site's port, with the scheme's default filled in. */
  port: string;
  /** The registrable domain, or null for an address, `localhost` or a bare public suffix. */
  registrable: string | null;
  /** `allow_domains`, lower-case. */
  allow: string[];
}

function effectivePort(url: URL): string {
  if (url.port) return url.port;
  return url.protocol === 'https:' ? '443' : '80';
}

function registrableDomain(host: string): string | null {
  return getDomain(host, { allowPrivateDomains: true });
}

export function sitePolicy(journey: Pick<Journey, 'site' | 'allow_domains'>): SitePolicy {
  const url = new URL(journey.site);
  const host = normaliseHost(url.hostname);
  return {
    host,
    port: effectivePort(url),
    registrable: registrableDomain(host),
    allow: journey.allow_domains.map((domain) => normaliseHost(domain)),
  };
}

/** True when a top-level navigation to `url` stays on the tested site. */
export function isOnSite(policy: SitePolicy, url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = normaliseHost(url.hostname);
  if (host === '') return false;
  if (policy.allow.some((domain) => host === domain || host.endsWith(`.${domain}`))) return true;
  if (policy.registrable !== null) return registrableDomain(host) === policy.registrable;
  // No registrable domain (an address or localhost): another port is another service.
  return host === policy.host && effectivePort(url) === policy.port;
}

/**
 * True when `text` names the host of `address` whole: in any case, with or without `www.`, in its
 * ASCII or its Unicode spelling, and with the address's port when it has one. A host inside a
 * longer one is not named: `x.com` is not in `box.com`, and `example.org` is not in
 * `example.org.evil.net`.
 */
export function namesHost(text: string, address: string): boolean {
  const lower = text.toLowerCase();
  if (!lower) return false;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  const port = url.port ? `:${url.port}` : '';
  const hosts = new Set<string>();
  for (const name of [url.hostname, domainToUnicode(url.hostname)]) {
    const bare = name.toLowerCase().replace(/^www\./, '');
    if (!bare) continue;
    hosts.add(`${bare}${port}`);
    hosts.add(`www.${bare}${port}`);
  }
  for (const host of hosts) {
    const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|[^\\p{L}\\p{N}.-])${escaped}(?!\\.?[\\p{L}\\p{N}-])`, 'u').test(lower)) return true;
  }
  return false;
}

/** Parse an address an agent asked for. Null unless it is a well-formed http or https address. */
export function parseWebUrl(input: string, base: string): URL | null {
  const text = input.trim();
  if (text === '') return null;
  let url: URL;
  try {
    url = new URL(text, base);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.hostname === '') return null;
  return url;
}
