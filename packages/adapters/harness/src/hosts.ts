/**
 * Decides whether the browser may talk to a host. A name is resolved first, and it is allowed only
 * when every address it resolves to is public. One checker is shared by the request guard and the
 * egress proxy for a run, so both act on the same answer and the proxy can connect to exactly the
 * address that was checked.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import {
  type AddressKind,
  classifyAddress,
  classifyHostname,
  isLocalhostName,
  normaliseHost,
} from './net.ts';

export type HostVerdict =
  | { allowed: true; addresses: string[] }
  | { allowed: false; kind: Exclude<AddressKind, 'public'> | 'unresolved'; address: string | null };

export interface HostCheckerOptions {
  /** Let `localhost`, `127.0.0.1` and `::1` through. True only for the self-test and local stores. */
  allowLocalhost: boolean;
  /** Resolve a name to its addresses. Replaced in tests. */
  lookup?: (host: string) => Promise<string[]>;
}

const LOOKUP_TIMEOUT_MS = 5000;

async function systemLookup(host: string): Promise<string[]> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('the name lookup timed out')), LOOKUP_TIMEOUT_MS);
  });
  try {
    const found = await Promise.race([dnsLookup(host, { all: true, verbatim: true }), timeout]);
    return found.map((entry) => entry.address);
  } finally {
    clearTimeout(timer);
  }
}

const refused = (kind: AddressKind | 'unresolved', address: string | null): HostVerdict => ({
  allowed: false,
  kind: kind === 'public' ? 'reserved' : kind,
  address,
});

export class HostChecker {
  readonly allowLocalhost: boolean;
  readonly #lookup: (host: string) => Promise<string[]>;
  readonly #cache = new Map<string, HostVerdict>();

  constructor(options: HostCheckerOptions) {
    this.allowLocalhost = options.allowLocalhost;
    this.#lookup = options.lookup ?? systemLookup;
  }

  /** Refuse a host for the rest of the run, whatever a later lookup says. */
  refuse(hostname: string, kind: Exclude<AddressKind, 'public'>, address: string | null): void {
    this.#cache.set(normaliseHost(hostname), { allowed: false, kind, address });
  }

  async check(hostname: string): Promise<HostVerdict> {
    const host = normaliseHost(hostname);
    const cached = this.#cache.get(host);
    if (cached) return cached;
    const verdict = await this.#decide(host);
    // A failed lookup is not remembered: the next request may succeed.
    if (verdict.allowed || verdict.kind !== 'unresolved') this.#cache.set(host, verdict);
    return verdict;
  }

  async #decide(host: string): Promise<HostVerdict> {
    const kind = classifyHostname(host);

    if (this.allowLocalhost && isLocalhostName(host)) {
      if (host !== 'localhost') return { allowed: true, addresses: [host] };
      const loopback = await this.#lookup(host)
        .then((addresses) => addresses.filter((address) => classifyAddress(address) === 'loopback'))
        .catch(() => []);
      return { allowed: true, addresses: loopback.length > 0 ? loopback : ['127.0.0.1'] };
    }

    if (kind === 'public') return { allowed: true, addresses: [host] };
    if (kind !== 'name') return refused(kind, host);

    let addresses: string[];
    try {
      addresses = await this.#lookup(host);
    } catch {
      return refused('unresolved', null);
    }
    if (addresses.length === 0) return refused('unresolved', null);
    // Every address must be public: a name that also points inside a network is refused outright.
    for (const address of addresses) {
      const addressKind = classifyAddress(address);
      if (addressKind !== 'public') return refused(addressKind, address);
    }
    return { allowed: true, addresses };
  }
}
