/**
 * Address classification for the harness's network guard. Pure: no lookups and no browser.
 *
 * The guard refuses every request to an address that is not on the public internet, because an
 * agent reads untrusted pages and a page may try to steer the browser at an internal system or a
 * cloud metadata endpoint. Anything this module cannot parse is treated as not public.
 */

export type AddressKind =
  | 'public'
  | 'loopback'
  | 'private'
  | 'link-local'
  | 'unique-local'
  | 'metadata'
  | 'reserved';

const DESCRIPTIONS: Record<AddressKind, string> = {
  public: 'a public address',
  loopback: 'a loopback address',
  private: 'a private network address',
  'link-local': 'a link-local address',
  'unique-local': 'a unique-local address',
  metadata: 'a cloud metadata address',
  reserved: 'a reserved address',
};

export function describeKind(kind: AddressKind): string {
  return DESCRIPTIONS[kind];
}

/** Lower-case, without a trailing dot and without the brackets a URL puts round IPv6. */
export function normaliseHost(hostname: string): string {
  let host = hostname.trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  while (host.endsWith('.')) host = host.slice(0, -1);
  return host;
}

function parseIPv4(text: string): number[] | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets;
}

/** Eight 16-bit groups, or null. Accepts `::` compression, an IPv4 tail and a zone id. */
function parseIPv6(text: string): number[] | null {
  let address = text;
  const zone = address.indexOf('%');
  if (zone !== -1) address = address.slice(0, zone);
  if (address === '' || !address.includes(':')) return null;

  // Turn a dotted IPv4 tail into two groups.
  const lastColon = address.lastIndexOf(':');
  const tail = address.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    const [a = 0, b = 0, c = 0, d = 0] = v4;
    address = `${address.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }

  const halves = address.split('::');
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (part === '') return [];
    const groups: number[] = [];
    for (const group of part.split(':')) {
      if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
      groups.push(Number.parseInt(group, 16));
    }
    return groups;
  };
  const head = parseGroups(halves[0] ?? '');
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const rest = parseGroups(halves[1] ?? '');
  if (!rest) return null;
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

function classifyIPv4(octets: number[]): AddressKind {
  const [a = 0, b = 0, c = 0, d = 0] = octets;
  if (a === 127) return 'loopback';
  if (a === 169 && b === 254) {
    // 169.254.169.254: instance metadata on AWS, Azure, Google Cloud, Oracle Cloud and others.
    // 169.254.170.2: AWS container credentials. The rest of the range is link-local, and refused too.
    if ((c === 169 && d === 254) || (c === 170 && d === 2)) return 'metadata';
    return 'link-local';
  }
  if (a === 100 && b === 100 && c === 100 && d === 200) return 'metadata'; // Alibaba Cloud
  // Azure's platform address (wire server, health probes, DNS). It sits in public address space,
  // but it only answers from inside Azure, and what it answers is the host's own configuration.
  if (a === 168 && b === 63 && c === 129 && d === 16) return 'metadata';
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'private'; // carrier-grade NAT
  if (a === 0) return 'reserved'; // "this network"; 0.0.0.0 reaches the local machine on some systems
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return 'reserved';
  if (a === 192 && b === 88 && c === 99) return 'reserved';
  if (a === 198 && (b === 18 || b === 19)) return 'reserved';
  if (a === 198 && b === 51 && c === 100) return 'reserved';
  if (a === 203 && b === 0 && c === 113) return 'reserved';
  if (a >= 224) return 'reserved'; // multicast, future use and broadcast
  return 'public';
}

function embeddedIPv4(high: number, low: number): AddressKind {
  return classifyIPv4([high >> 8, high & 0xff, low >> 8, low & 0xff]);
}

/**
 * An IPv6 address is public only if it is in the space public addresses are given out from
 * (global unicast, 2000::/3) and not in a part of it set aside for something else. An address the
 * table does not know is never public. An address that is a way of writing an IPv4 address is
 * judged by that IPv4 address, whichever of the several ways it is written in.
 */
function classifyIPv6(groups: number[]): AddressKind {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  const inner = (): AddressKind => embeddedIPv4(g6, g7);

  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0) {
    if (g4 === 0 && g5 === 0) {
      if (g6 === 0 && g7 === 0) return 'reserved'; // :: unspecified
      if (g6 === 0 && g7 === 1) return 'loopback';
      // IPv4-compatible (::a.b.c.d), long deprecated: named for what it points at, and never public.
      const kind = inner();
      return kind === 'public' ? 'reserved' : kind;
    }
    if (g4 === 0 && g5 === 0xffff) return inner(); // IPv4-mapped, ::ffff:a.b.c.d
    if (g4 === 0xffff && g5 === 0) return inner(); // IPv4-translated, ::ffff:0:a.b.c.d
    return 'reserved';
  }
  if (g0 === 0x64 && g1 === 0xff9b) {
    // NAT64: the well-known prefix carries an IPv4 address; the local-use prefix is never public.
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return inner();
    return 'reserved';
  }
  if ((g0 & 0xfe00) === 0xfc00) {
    // fd00:ec2::254 is AWS's metadata service; fd20:ce::254 is Google Cloud's.
    const metadataTail = g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 0x254;
    if (metadataTail && ((g0 === 0xfd00 && g1 === 0x0ec2) || (g0 === 0xfd20 && g1 === 0x00ce)))
      return 'metadata';
    return 'unique-local';
  }
  if ((g0 & 0xffc0) === 0xfe80) return 'link-local';
  if ((g0 & 0xffc0) === 0xfec0) return 'private'; // deprecated site-local

  // Everything else outside global unicast is multicast, set aside or not given out at all.
  if ((g0 & 0xe000) !== 0x2000) return 'reserved';

  if (g0 === 0x2002) return embeddedIPv4(g1, g2); // 6to4
  if (g0 === 0x2001 && g1 < 0x0200) return 'reserved'; // 2001::/23, protocol assignments: Teredo, ORCHID, benchmarking
  if (g0 === 0x2001 && g1 === 0x0db8) return 'reserved'; // documentation
  if (g0 === 0x3fff && g1 < 0x1000) return 'reserved'; // 3fff::/20, documentation
  // ISATAP: an IPv4 address in the last 32 bits of any prefix, marked by 0:5efe or 200:5efe.
  if ((g4 === 0 || g4 === 0x0200) && g5 === 0x5efe) {
    const kind = inner();
    if (kind !== 'public') return kind;
  }
  return 'public';
}

/** Classify a literal IPv4 or IPv6 address. Text that is not an address is `reserved`, never `public`. */
export function classifyAddress(address: string): AddressKind {
  const text = normaliseHost(address);
  if (text.includes(':')) {
    const groups = parseIPv6(text);
    return groups ? classifyIPv6(groups) : 'reserved';
  }
  const octets = parseIPv4(text);
  return octets ? classifyIPv4(octets) : 'reserved';
}

const METADATA_NAMES = new Set(['metadata', 'metadata.google.internal', 'metadata.goog', 'instance-data']);
const INTERNAL_SUFFIXES = [
  '.internal',
  '.local',
  '.lan',
  '.home',
  '.home.arpa',
  '.intranet',
  '.corp',
  '.private',
];

/**
 * Classify the host of a request. A literal address is classified directly. A name that can only
 * exist inside a network is refused without a lookup. Any other name returns `name`: it must be
 * resolved, and every address it resolves to classified, before the request is allowed.
 */
export function classifyHostname(hostname: string): AddressKind | 'name' {
  const host = normaliseHost(hostname);
  if (host === '') return 'reserved';
  if (host.includes(':') || /^[\d.]+$/.test(host)) return classifyAddress(host);
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback';
  if (METADATA_NAMES.has(host)) return 'metadata';
  if (INTERNAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return 'private';
  if (!host.includes('.')) return 'private'; // a single label only resolves on a local network
  return 'name';
}

/** The only hosts `allowLocalhost` lets through: `localhost`, `127.0.0.1` and `::1`. */
export function isLocalhostName(hostname: string): boolean {
  const host = normaliseHost(hostname);
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}
